// Prompt card posting (with text fallback on send error) and resolved-card patching for LarkBridge.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { buildNoteCard, buildPromptCard, buildResolvedPromptCard } from './lark-cards'
import { deliverLarkMessage, type LarkDeliveryTarget } from './lark-bridge-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt } from './lark-router'

export function larkPromptTitle(prompt: Exclude<ConnectorPrompt, { kind: 'unsupported' }>): string {
  return prompt.kind === 'approval' ? `Approve ${prompt.tool}` : (prompt.header ?? 'Question')
}

export async function postLarkPromptCard(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  externalId: string,
  prompt: ConnectorPrompt,
  replyInThreadDisabled: Set<string>
): Promise<LarkPendingPrompt | null> {
  if (prompt.kind === 'unsupported') {
    return null
  }
  // Outside a DM an Orca-raised prompt shows neither its text nor its option labels.
  if (prompt.raisedBy === 'orca' && target.isGroup) {
    await deliverLarkMessage(
      client,
      target,
      'interactive',
      buildNoteCard('Needs attention in Orca.'),
      {
        replyInThreadDisabled
      }
    ).catch(() => undefined)
    return null
  }
  const rawTitle = larkPromptTitle(prompt)
  const body = prompt.kind === 'approval' ? (prompt.summary ?? '') : prompt.question
  const card = buildPromptCard({
    promptId: prompt.promptId,
    externalId,
    kind: prompt.kind,
    title: rawTitle,
    body,
    options: prompt.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      style:
        opt.id === 'allow' || opt.id === 'approve' ? ('primary' as const) : ('default' as const)
    })),
    footerText: target.botName
  })
  const title = card.header?.title.content ?? rawTitle
  let sent: { messageId: string }
  try {
    sent = await deliverLarkMessage(client, target, 'interactive', card, {
      replyInThreadDisabled
    })
  } catch (error: unknown) {
    console.warn('[lark-bridge] failed to post prompt card; falling back to text prompt', {
      appId: target.appId,
      promptId: prompt.promptId,
      error
    })
    const fallbackText =
      prompt.kind === 'approval'
        ? `${title}: please approve or deny in Orca.`
        : `${title}: please answer in Orca.`
    await deliverLarkMessage(
      client,
      target,
      'text',
      { text: fallbackText },
      { replyInThreadDisabled }
    ).catch(() => undefined)
    return null
  }
  return sent.messageId
    ? {
        appId: target.appId,
        externalId,
        promptId: prompt.promptId,
        kind: prompt.kind,
        title,
        openMessageId: sent.messageId,
        ownerOnly: prompt.kind === 'approval' || prompt.raisedBy === 'orca',
        options: prompt.options.map((opt) => ({ id: opt.id, label: opt.label }))
      }
    : null
}

function escapeLarkMarkdownInline(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#~|]/g, '\\$&')
}

export async function patchResolvedLarkPromptCard(
  client: LarkRestClient | null | undefined,
  prompt: LarkPendingPrompt,
  optionId: string,
  actorOpenId: string,
  resolveActorName?: (appId: string, openId: string) => string
): Promise<void> {
  const optionLabel = prompt.options?.find((opt) => opt.id === optionId)?.label ?? optionId
  const fallbackActor = prompt.ownerOnly ? 'the owner' : 'a member'
  const actorName = resolveActorName?.(prompt.appId, actorOpenId) || fallbackActor
  const resolved = buildResolvedPromptCard({
    title: prompt.title,
    resolutionText: `Answered by ${escapeLarkMarkdownInline(actorName)}: **${escapeLarkMarkdownInline(optionLabel)}**`
  })
  await client?.patchCardMessage(prompt.openMessageId, resolved).catch((error: unknown) => {
    console.warn('[lark-bridge] failed to patch resolved prompt card', {
      appId: prompt.appId,
      promptId: prompt.promptId,
      error
    })
  })
}

/** A prompt answered in Orca: its Lark card loses its buttons and says so. */
export async function patchRetiredLarkPromptCard(
  client: LarkRestClient | null | undefined,
  prompt: LarkPendingPrompt,
  answeredWith?: string
): Promise<void> {
  const how = answeredWith
    ? `${prompt.kind === 'approval' ? '' : 'Selected: '}${escapeLarkMarkdownInline(answeredWith)} in Orca`
    : 'Answered in Orca'
  const resolved = buildResolvedPromptCard({
    title: prompt.title,
    resolutionText: `✓ ${how}`
  })
  await client?.patchCardMessage(prompt.openMessageId, resolved).catch((error: unknown) => {
    console.warn('[lark-bridge] failed to patch retired prompt card', {
      appId: prompt.appId,
      promptId: prompt.promptId,
      error
    })
  })
}
