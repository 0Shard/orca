// Prompt card event delivery, restart-safe callback answering, and stale-card handling for Lark.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import { buildResolvedPromptCard } from './lark-cards'
import { asLarkString } from './lark-http-transport'
import { parseLarkConversationExternalId } from './lark-message-text'
import {
  larkPromptTitle,
  patchResolvedLarkPromptCard,
  patchRetiredLarkPromptCard,
  postLarkPromptCard
} from './lark-prompt-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type {
  LarkPendingPrompt,
  LarkPromptAnswerResult,
  LarkPromptClick,
  LarkRouterDeps
} from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import type { LarkCardActionEvent, LarkCardActionResponse } from './lark-ws-events'

export type LarkInFlightPrompt = { answered?: { answeredWith?: string } }

export type LarkPromptBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  getBotNameForApp: (appId: string) => string
  resolveActorName?: (appId: string, openId: string) => string
  getRouter: () => LarkRouter
  replyInThreadDisabled: Set<string>
  postingPrompts: Map<string, LarkInFlightPrompt>
}

const toast = (type: 'info' | 'success' | 'warning', content: string): LarkCardActionResponse => ({
  toast: { type, content }
})

const staleCardResponse = (title: string, content: string): LarkCardActionResponse => ({
  toast: { type: 'info', content },
  card: {
    type: 'raw',
    data: buildResolvedPromptCard({ title, resolutionText: content })
  }
})

function resolvePromptForClick(
  deps: LarkPromptBridgeDeps,
  click: LarkPromptClick,
  livePrompt: ConnectorPrompt | null
): LarkPendingPrompt {
  if (click.mapped) {
    return click.mapped
  }
  if (livePrompt && livePrompt.promptId === click.promptId && livePrompt.kind !== 'unsupported') {
    return {
      appId: click.appId,
      externalId: click.externalId,
      promptId: click.promptId,
      kind: livePrompt.kind,
      title: larkPromptTitle(livePrompt),
      openMessageId: click.openMessageId,
      ownerOnly: livePrompt.kind === 'approval' || livePrompt.raisedBy === 'orca',
      options: livePrompt.options.map((opt) => ({ id: opt.id, label: opt.label }))
    }
  }
  // Fail closed when the prompt is not in memory or live: only the owner can act on it.
  return {
    appId: click.appId,
    externalId: click.externalId,
    promptId: click.promptId,
    kind: 'approval',
    title: deps.getBotNameForApp(click.appId),
    openMessageId: click.openMessageId,
    ownerOnly: true
  }
}

export async function handleLarkPromptSeamEvent(
  deps: LarkPromptBridgeDeps,
  client: LarkRestClient,
  appId: string,
  event: Extract<ConversationEvent, { kind: 'prompt' }>
): Promise<void> {
  const { externalId } = event.conversation
  const promptKey = `${externalId}\0${event.prompt.promptId}`
  if (event.answered) {
    const inFlight = deps.postingPrompts.get(promptKey)
    if (inFlight) {
      inFlight.answered = { answeredWith: event.answeredWith }
    }
    const open = deps.getRouter().takePendingPrompts(externalId, event.prompt.promptId)
    for (const prompt of open) {
      await patchRetiredLarkPromptCard(client, prompt, event.answeredWith)
    }
    return
  }
  const router = deps.getRouter()
  if (
    deps.postingPrompts.has(promptKey) ||
    router.hasPendingPrompt(externalId, event.prompt.promptId)
  ) {
    return
  }
  const target = resolveLarkDeliveryTarget(
    deps.stateStore,
    deps.getBotNameForApp,
    appId,
    externalId
  )
  if (!target) {
    return
  }
  const inFlight: LarkInFlightPrompt = {}
  deps.postingPrompts.set(promptKey, inFlight)
  try {
    const registered = await postLarkPromptCard(
      client,
      target,
      externalId,
      event.prompt,
      deps.replyInThreadDisabled
    )
    if (!registered) {
      return
    }
    if (inFlight.answered) {
      await patchRetiredLarkPromptCard(client, registered, inFlight.answered.answeredWith)
    } else {
      router.registerPendingPrompt(registered)
    }
  } finally {
    if (deps.postingPrompts.get(promptKey) === inFlight) {
      deps.postingPrompts.delete(promptKey)
    }
  }
}

export async function answerLarkPrompt(
  deps: LarkPromptBridgeDeps,
  click: LarkPromptClick,
  optionId: string,
  actorOpenId: string,
  role: 'owner' | 'member'
): Promise<LarkPromptAnswerResult> {
  const seam = deps.seam()
  if (!seam) {
    return { status: 'unavailable' }
  }
  const host = deps.host()
  const key = { source: 'lark' as const, externalId: click.externalId }
  const prompt = resolvePromptForClick(deps, click, seam.pendingPrompt?.(host, key) ?? null)
  if (prompt.ownerOnly && role !== 'owner') {
    return { status: 'owner_only' }
  }
  let delivery: Delivery
  try {
    delivery = await seam.answer(host, key, prompt.promptId, optionId)
  } catch (error: unknown) {
    if (error instanceof Error && error.message === 'external_conversation_not_found') {
      delivery = { outcome: 'refused', reason: 'prompt_not_pending' }
    } else {
      return { status: 'unavailable' }
    }
  }
  if (delivery.outcome === 'accepted') {
    const client = deps.getClient(prompt.appId)
    const others = deps
      .getRouter()
      .takePendingPrompts(prompt.externalId, prompt.promptId)
      .filter((other) => other.openMessageId !== prompt.openMessageId)
    void patchResolvedLarkPromptCard(client, prompt, optionId, actorOpenId, deps.resolveActorName)
    for (const other of others) {
      void patchResolvedLarkPromptCard(client, other, optionId, actorOpenId, deps.resolveActorName)
    }
    return { status: 'answered' }
  }
  if (delivery.outcome === 'refused' && delivery.reason === 'prompt_not_pending') {
    deps.getRouter().deletePendingPrompt(click.appId, click.openMessageId)
    const currentPrompt = seam.pendingPrompt?.(host, key) ?? null
    let repostedKind: 'approval' | 'question' | undefined
    if (
      currentPrompt &&
      currentPrompt.promptId !== prompt.promptId &&
      currentPrompt.kind !== 'unsupported'
    ) {
      const client = deps.getClient(click.appId)
      const target = resolveLarkDeliveryTarget(
        deps.stateStore,
        deps.getBotNameForApp,
        click.appId,
        click.externalId
      )
      if (client && target) {
        const registered = await postLarkPromptCard(
          client,
          target,
          click.externalId,
          currentPrompt,
          deps.replyInThreadDisabled
        )
        if (registered) {
          deps.getRouter().registerPendingPrompt(registered)
          repostedKind = registered.kind
        }
      }
    }
    return { status: 'stale', ...(repostedKind ? { repostedKind } : {}) }
  }
  return { status: 'unavailable' }
}

export async function handleLarkAnswerCardAction(input: {
  event: LarkCardActionEvent
  appId: string
  botName: string
  role: 'owner' | 'member' | null
  pendingPrompts: Map<string, LarkPendingPrompt>
  onPromptAnswer?: LarkRouterDeps['onPromptAnswer']
}): Promise<LarkCardActionResponse> {
  const { event, appId, botName, role, pendingPrompts, onPromptAnswer } = input
  if (!role) {
    return toast('warning', `Only authorized members can answer ${botName}.`)
  }
  const mapKey = `${event.appId}:${event.openMessageId}`
  const mapped = pendingPrompts.get(mapKey)
  const optionId = asLarkString(event.actionValue.optionId)
  const actionExternalId = asLarkString(event.actionValue.externalId)
  const actionPromptId = asLarkString(event.actionValue.promptId)
  if (actionExternalId) {
    const parsed = parseLarkConversationExternalId(actionExternalId)
    if (!parsed || parsed.appId !== appId) {
      return toast('info', 'This prompt has already been resolved.')
    }
  }
  const externalId = actionExternalId ?? mapped?.externalId
  const promptId = actionPromptId ?? mapped?.promptId
  const staleTitle = mapped?.title ?? botName
  if (!optionId || !externalId || !promptId) {
    pendingPrompts.delete(mapKey)
    return staleCardResponse(staleTitle, 'This prompt has already been resolved.')
  }
  if (mapped && mapped.ownerOnly && role !== 'owner') {
    return toast('warning', 'Only the owner can approve this.')
  }
  const result = await onPromptAnswer?.(
    {
      appId: event.appId,
      externalId,
      promptId,
      openMessageId: event.openMessageId,
      ...(mapped ? { mapped } : {})
    },
    optionId,
    event.operatorOpenId,
    role
  )
  if (result?.status === 'answered') {
    pendingPrompts.delete(mapKey)
    return toast('success', 'Response sent.')
  }
  if (result?.status === 'owner_only') {
    return toast('warning', 'Only the owner can approve this.')
  }
  if (result?.status === 'stale') {
    pendingPrompts.delete(mapKey)
    if (result.repostedKind === 'approval') {
      return staleCardResponse(
        staleTitle,
        'This prompt is no longer pending. Sent the current approval below.'
      )
    }
    if (result.repostedKind === 'question') {
      return staleCardResponse(
        staleTitle,
        'This prompt is no longer pending. Sent the current question below.'
      )
    }
    return staleCardResponse(
      staleTitle,
      mapped ? 'This prompt is no longer pending.' : 'This prompt has already been resolved.'
    )
  }
  return toast('info', 'This prompt is no longer pending.')
}
