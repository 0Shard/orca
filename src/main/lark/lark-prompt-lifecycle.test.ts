import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makePromptSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const answers: { externalId: string; promptId: string; answer: unknown }[] = []
  const livePrompts = new Map<string, ConnectorPrompt>()
  let nextAnswerOutcome: Delivery | null = null

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods exercised by prompt lifecycle tests.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: () => null,
    pendingPrompt: (key: { externalId: string }) => livePrompts.get(key.externalId) ?? null,
    answer: async (
      _host: unknown,
      key: { externalId: string },
      promptId: string,
      answer: unknown
    ) => {
      const outcome = nextAnswerOutcome ?? ({ outcome: 'accepted' } as const)
      nextAnswerOutcome = null
      answers.push({ externalId: key.externalId, promptId, answer })
      return outcome
    },
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    answers,
    emit: (event: ConversationEvent) => listeners.forEach((listener) => listener(event)),
    setNextAnswerOutcome: (delivery: Delivery | null) => {
      nextAnswerOutcome = delivery
    },
    setPendingPrompt: (externalId: string, prompt: ConnectorPrompt | null) => {
      if (prompt) {
        livePrompts.set(externalId, prompt)
      } else {
        livePrompts.delete(externalId)
      }
    }
  }
}

const emptyJournal: ConnectorReplyJournal = {
  read: async () => [],
  readOwed: async () => [],
  fillOutcomes: async () => true,
  sent: async () => undefined
}

describe('Lark prompt lifecycle', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createHarness() {
    const dir = mkdtempSync(join(tmpdir(), 'lark-prompt-lifecycle-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [{ id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_SCOUT }]
      }),
      makeTestBot({ id: 'bot-pip', name: 'Pip', members: [] })
    ]

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makePromptSeam()

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      region: 'feishu',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => emptyJournal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    return { dir, server, service, credStore, stateStore, fake, bots }
  }

  it('posts prompts without an in-memory turn, retires cards answered elsewhere, survives restart clicks, keeps old-format cards working, and handles stale clicks', async () => {
    const { dir, server, service, credStore, stateStore, fake, bots } = await createHarness()
    const dmExternalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_no_turn')

    // 1) Prompt posted with NO in-memory turn in DM and in a persisted group thread.
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_group_saved',
      rootMessageId: 'om_group_root_saved',
      chatId: 'oc_group_saved',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    const groupExternalId = larkConversationExternalId(APP_SCOUT, 'omt_group_saved')

    const dmPrompt: ConnectorPrompt = {
      promptId: 'prompt_no_turn_dm',
      kind: 'approval',
      tool: 'Bash',
      summary: '`pnpm lint`',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      raisedBy: 'conversation'
    }
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: dmPrompt
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.targetId === 'oc_dm_no_turn' &&
            op.content?.includes('Approve Bash')
        )
      ).toBe(true)
    )
    const dmCardOp = server.ops.find(
      (op) =>
        op.kind === 'send' &&
        op.targetId === 'oc_dm_no_turn' &&
        op.content?.includes('Approve Bash')
    )!
    expect(dmCardOp.content).toContain(dmExternalId)

    // Group prompt raised in Orca is masked without leaking tool/summary/options.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: groupExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:grp',
      prompt: {
        promptId: 'prompt_orca_group',
        kind: 'approval',
        tool: 'Bash',
        summary: 'SECRET_CMD_VALUE',
        options: [{ id: 'allow', label: 'PRIVATE_OPT' }],
        raisedBy: 'orca'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_group_root_saved' &&
            op.content?.includes('Needs attention in Orca.')
        )
      ).toBe(true)
    )
    expect(JSON.stringify(server.ops)).not.toMatch(/SECRET_CMD_VALUE|PRIVATE_OPT/)

    // 2) Answered elsewhere (in Orca) greys out the card with no buttons and removes it from pendingPrompts.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: dmPrompt,
      answered: true,
      answeredWith: 'Allow'
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === dmCardOp.messageId)
      ).toBe(true)
    )
    const retiredPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === dmCardOp.messageId
    )!
    const retiredCard = JSON.parse(retiredPatch.content ?? '{}')
    expect(retiredCard.header?.template).toBe('grey')
    expect(retiredCard.body?.elements?.some((el: { tag?: string }) => el.tag === 'button')).toBe(
      false
    )
    expect(retiredPatch.content).toContain('✓ Allow in Orca')
    expect(service.router.hasPendingPrompt(dmExternalId, 'prompt_no_turn_dm')).toBe(false)

    // 3) Old-format card value (no externalId) still answers via the in-memory map.
    const oldFormatPrompt: ConnectorPrompt = {
      promptId: 'prompt_old_fmt',
      kind: 'approval',
      tool: 'Edit',
      summary: 'edit file',
      options: [{ id: 'allow', label: 'Allow' }],
      raisedBy: 'conversation'
    }
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: oldFormatPrompt
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Edit'))).toBe(true)
    )
    const oldFmtOp = server.ops.find((op) => op.content?.includes('Approve Edit'))!
    const oldFmtAck = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: { action: 'answer', promptId: 'prompt_old_fmt', optionId: 'allow' }
      },
      context: { open_message_id: oldFmtOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(oldFmtAck.ackData).toEqual({ toast: { type: 'success', content: 'Response sent.' } })
    expect(fake.answers).toContainEqual({
      externalId: dmExternalId,
      promptId: 'prompt_old_fmt',
      answer: 'allow'
    })

    // 4) Simulated restart: new service with empty in-memory pendingPrompts answers straight from callback value.
    const restartPrompt: ConnectorPrompt = {
      promptId: 'prompt_survives_restart',
      kind: 'approval',
      tool: 'Bash',
      summary: '`pnpm build`',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      raisedBy: 'conversation'
    }
    fake.setPendingPrompt(dmExternalId, restartPrompt)
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: restartPrompt
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('`pnpm build`'))).toBe(true)
    )
    const restartCardOp = server.ops.find((op) => op.content?.includes('`pnpm build`'))!

    service.stop()
    const restarted = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => emptyJournal,
      credentialStore: credStore,
      stateStore: new LarkStateStore(':memory:'),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(restarted)
    await restarted.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    // Non-owner cannot approve an approval card after restart.
    const memberAfterRestart = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_member_sam' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(memberAfterRestart.ackData).toEqual({
      toast: { type: 'warning', content: 'Only the owner can approve this.' }
    })

    // Cross-app externalId on a prompt click is ignored without calling seam.answer.
    const answersBeforeCrossApp = fake.answers.length
    await server.pushEvent(APP_PIP, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(fake.answers).toHaveLength(answersBeforeCrossApp)

    // Forwarded card clicked from a different chat is ignored without calling seam.answer.
    const forwardedAck = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_other_chat' }
    })
    expect(forwardedAck.ackData).toEqual({
      toast: { type: 'info', content: 'This prompt has already been resolved.' }
    })
    expect(fake.answers).toHaveLength(answersBeforeCrossApp)

    // Owner click after restart answers straight from callback value and patches card with real title & option label.
    const ownerAfterRestart = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(ownerAfterRestart.ackData).toEqual({
      toast: { type: 'success', content: 'Response sent.' }
    })
    expect(fake.answers).toContainEqual({
      externalId: dmExternalId,
      promptId: 'prompt_survives_restart',
      answer: 'allow'
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === restartCardOp.messageId)
      ).toBe(true)
    )
    const restartPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === restartCardOp.messageId
    )!
    expect(restartPatch.content).toContain('Approve Bash')
    expect(restartPatch.content).toContain('**Allow**')

    // 5) Stale click with NO other pending prompt: greys out card with no buttons + keeps existing toast.
    fake.setPendingPrompt(dmExternalId, null)
    fake.setNextAnswerOutcome({ outcome: 'refused', reason: 'prompt_not_pending' })
    const staleEmpty = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(staleEmpty.ackData).toMatchObject({
      toast: { type: 'info', content: 'This prompt has already been resolved.' },
      card: {
        type: 'raw',
        data: {
          header: { template: 'grey' },
          body: {
            elements: [{ tag: 'markdown', content: 'This prompt has already been resolved.' }]
          }
        }
      }
    })

    // 6) Stale click when ANOTHER approval is pending in the same chat: greys out old card + posts current approval below.
    const nextPending: ConnectorPrompt = {
      promptId: 'prompt_current_live',
      kind: 'approval',
      tool: 'Write',
      summary: 'write config.json',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      raisedBy: 'conversation'
    }
    fake.setPendingPrompt(dmExternalId, nextPending)
    fake.setNextAnswerOutcome({ outcome: 'refused', reason: 'prompt_not_pending' })
    const staleWithCurrent = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(staleWithCurrent.ackData).toMatchObject({
      toast: {
        type: 'info',
        content: 'This prompt is no longer pending. Sent the current approval below.'
      },
      card: {
        type: 'raw',
        data: {
          header: { template: 'grey' },
          body: {
            elements: [
              {
                tag: 'markdown',
                content: 'This prompt is no longer pending. Sent the current approval below.'
              }
            ]
          }
        }
      }
    })
    expect(
      server.ops.filter(
        (op) =>
          op.kind === 'send' &&
          op.targetId === 'oc_dm_no_turn' &&
          op.content?.includes('Approve Write') &&
          op.content?.includes('write config.json')
      )
    ).toHaveLength(1)
    expect(restarted.router.hasPendingPrompt(dmExternalId, 'prompt_current_live')).toBe(true)

    // A second stale click while prompt_current_live is already open skips double-posting but keeps the notice.
    fake.setNextAnswerOutcome({ outcome: 'refused', reason: 'prompt_not_pending' })
    const secondStale = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_ada' },
      action: {
        tag: 'button',
        value: {
          action: 'answer',
          promptId: 'prompt_survives_restart',
          optionId: 'allow',
          externalId: dmExternalId
        }
      },
      context: { open_message_id: restartCardOp.messageId, open_chat_id: 'oc_dm_no_turn' }
    })
    expect(secondStale.ackData).toMatchObject({
      toast: {
        type: 'info',
        content: 'This prompt is no longer pending. Sent the current approval below.'
      }
    })
    expect(
      server.ops.filter(
        (op) =>
          op.kind === 'send' &&
          op.targetId === 'oc_dm_no_turn' &&
          op.content?.includes('Approve Write') &&
          op.content?.includes('write config.json')
      )
    ).toHaveLength(1)
  })
})
