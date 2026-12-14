import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { StructuredAgentSessionTurnCompletionFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import type { StructuredAgentSessionStatusState } from '../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'

const SESSION_ID = 'sess-queued-prompts'
const PANE_KEY = chatPaneKey(SESSION_ID)
const WORKTREE_ID = folderWorkspaceKey('folder-1')
const CONVERSATION = { source: 'telegram' as const, externalId: 'telegram:100001:500001:dm' }
const SCOPE = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: WORKTREE_ID,
  workspaceKind: 'folder' as const
}

function approvalItem(itemId: string, tool: string, seq: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: seq,
    observedAt: seq,
    body: {
      kind: 'approval',
      toolName: tool,
      displayName: tool,
      title: `Run ${tool}`,
      detail: null,
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function resolvedApprovalItem(
  item: AgentJournalRenderItem,
  optionId: string
): AgentJournalRenderItem {
  if (item.body.kind !== 'approval') {
    throw new Error('expected approval item')
  }
  return {
    ...item,
    body: {
      ...item.body,
      resolution: {
        state: 'resolved',
        selectedOptionId: optionId,
        resolvedBy: 'user',
        resolvedAt: 200
      }
    }
  }
}

function statusState(pendingPromptIds: string[]): StructuredAgentSessionStatusState {
  const state = {
    latestRequest: { kind: 'turn', id: 'turn-1', turnState: 'running', outcome: null },
    owesWork: false,
    pendingPromptIds,
    summary: { status: pendingPromptIds.length > 0 ? 'attention' : 'working' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture provides the exact fields read by TurnCompletionFeed.
  return state as unknown as StructuredAgentSessionStatusState
}

describe('ExternalConversationSeam queued prompts', () => {
  const dbs: OrchestrationDb[] = []

  afterEach(() => {
    vi.useRealTimers()
    for (const db of dbs.splice(0)) {
      db.close()
    }
  })

  function createHarness(
    options: { promptsAudience?: boolean; openerOrigin?: 'connector' | 'orca' } = {}
  ) {
    vi.useFakeTimers()
    let now = 1_000
    let seq = 0
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const link: ExternalConversationLink = {
      ...CONVERSATION,
      sessionId: SESSION_ID,
      agent: 'claude',
      paneKey: PANE_KEY,
      bot: { kind: 'bot-chat', botId: 'bot-1' },
      createdAt: 100
    }
    let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
      id: 'folder-1',
      externalConversations: [link]
    }
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folderRecord],
      getFolderWorkspace: (id) => (id === 'folder-1' ? folderRecord : undefined),
      updateFolderWorkspace: (id, patch) => {
        if (id === 'folder-1') {
          folderRecord = { ...folderRecord, ...patch }
        }
      }
    }

    const feed = new StructuredAgentSessionTurnCompletionFeed({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: feed only reads params.location on session entries.
      sessions: new Map([[SESSION_ID, { params: { location: SCOPE } }]]) as never,
      now: () => now,
      readStatusState: async () => null,
      readChildWork: () => []
    })

    let pendingItems: AgentJournalRenderItem[] = []
    const resolvedItems = new Map<string, AgentJournalRenderItem>()
    const opener: AgentJournalRenderItem = {
      itemId: 'msg-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'user',
        ...(options.openerOrigin === 'orca'
          ? {}
          : { origin: 'connector' as const, connectorConversation: CONVERSATION }),
        blocks: [{ type: 'text', text: 'run checks' }]
      }
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double backed by a real TurnCompletionFeed.
    const chat = {
      subscribeTurnCompletions: (sub: Parameters<typeof feed.subscribe>[0]) => feed.subscribe(sub),
      publishedWork: () => ({
        working: pendingItems.length === 0,
        actionablePrompts: pendingItems,
        activeTurnOpener: opener,
        promptStandings: {
          cursor: { epoch: 'e1', sequence: seq },
          items: Object.fromEntries(pendingItems.map((item) => [item.itemId, 'pending' as const]))
        }
      }),
      currentWork: async () => ({
        working: () => pendingItems.length === 0,
        hasActionablePrompt: () => pendingItems.length > 0,
        actionablePrompts: () => pendingItems
      }),
      journalReads: async () => ({
        item: async (itemId: string) => resolvedItems.get(itemId) ?? null,
        latestTaskList: async () => null
      }),
      respondToPrompt: async (_caller: unknown, input: { itemId: string; optionId?: string }) => {
        const idx = pendingItems.findIndex((item) => item.itemId === input.itemId)
        if (idx === -1) {
          return {
            ok: false as const,
            refusal: { code: 'agent_session_already_resolved' as const }
          }
        }
        const [removed] = pendingItems.splice(idx, 1)
        resolvedItems.set(
          removed!.itemId,
          resolvedApprovalItem(removed!, input.optionId ?? 'allow')
        )
        return { ok: true as const }
      },
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } }
    } as unknown as ConversationChat

    const host: ExternalConversationHost = {
      bots: {
        refusal: () => null,
        open: async () => ({ worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'claude' }),
        workLinks: async () => []
      },
      chat: {
        current: () => chat,
        ensure: async () => chat,
        onChanged: () => () => {}
      }
    }

    const row: AgentStatusIpcPayload = {
      paneKey: PANE_KEY,
      state: 'blocked',
      prompt: '',
      connectionId: null,
      stateStartedAt: 500,
      receivedAt: 500,
      structuredHost: 'owned'
    }

    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      readHookRow: () => row,
      onAgentPaneChange: () => () => {},
      onWorkspaceRemoved: () => () => {},
      promptsAudience: () => options.promptsAudience ?? true
    })

    const events: (ConversationEvent | ConversationSnapshot)[] = []
    const unwatch = seam.watch(host, (event) => events.push(event))

    const publish = (items: AgentJournalRenderItem[]) => {
      pendingItems = items
      seq += 1
      now += 10
      feed.observeProjection(SESSION_ID, {
        epoch: 'e1',
        sequence: seq,
        state: statusState(items.map((item) => item.itemId))
      })
    }

    return {
      seam,
      host,
      events,
      publish,
      resolveInOrca: (item: AgentJournalRenderItem) => {
        resolvedItems.set(item.itemId, resolvedApprovalItem(item, 'allow'))
      },
      unwatch
    }
  }

  it('emits the queued second prompt once after the first resolves via connector answer', async () => {
    const { seam, host, events, publish, unwatch } = createHarness()
    const p1 = approvalItem('p1', 'Bash', 2)
    const p2 = approvalItem('p2', 'Edit', 3)

    publish([])
    publish([p1, p2])
    vi.runOnlyPendingTimers()

    const livePrompts = () =>
      events.filter(
        (e): e is Extract<ConversationEvent, { kind: 'prompt' }> =>
          e.kind === 'prompt' && !e.answered
      )
    expect(livePrompts().map((e) => e.prompt.promptId)).toEqual(['p1'])

    const answer = await seam.answer(host, CONVERSATION, 'p1', 'allow')
    expect(answer).toEqual({ outcome: 'accepted' })
    publish([p2])

    expect(livePrompts().map((e) => e.prompt.promptId)).toEqual(['p1', 'p2'])
    expect(seam.pendingPrompt(CONVERSATION)?.promptId).toBe('p2')

    // Unrelated observation while p2 stays pending does not re-emit p2.
    publish([p2])
    expect(livePrompts().map((e) => e.prompt.promptId)).toEqual(['p1', 'p2'])

    unwatch()
    seam.dispose('connectors_disabled')
  })

  it('retires the first prompt and emits the queued second prompt once when the first is answered in Orca', async () => {
    const { seam, events, publish, resolveInOrca, unwatch } = createHarness()
    const p1 = approvalItem('p1', 'Bash', 2)
    const p2 = approvalItem('p2', 'Write', 3)

    publish([])
    publish([p1, p2])
    vi.runOnlyPendingTimers()

    resolveInOrca(p1)
    publish([p2])
    await vi.waitFor(() =>
      expect(
        events.some((e) => e.kind === 'prompt' && e.answered === true && e.prompt.promptId === 'p1')
      ).toBe(true)
    )

    const promptEvents = events.filter(
      (e): e is Extract<ConversationEvent, { kind: 'prompt' }> => e.kind === 'prompt'
    )
    expect(promptEvents.filter((e) => !e.answered).map((e) => e.prompt.promptId)).toEqual([
      'p1',
      'p2'
    ])
    expect(promptEvents.find((e) => e.answered)).toMatchObject({
      prompt: { promptId: 'p1' },
      answered: true,
      answeredWith: 'Allow'
    })

    unwatch()
    seam.dispose('connectors_disabled')
  })

  it('shows the open prompt to a second conversation that takes over the chat mid-prompt', () => {
    const { seam, events, publish, unwatch } = createHarness()
    const p1 = approvalItem('p1', 'Bash', 2)

    publish([])
    publish([p1])
    vi.runOnlyPendingTimers()

    const larkConversation = { source: 'lark' as const, externalId: 'cli_a1b2c3:oc_dm_takeover' }
    seam.linkChat(larkConversation, {
      worktreeId: WORKTREE_ID,
      sessionId: SESSION_ID,
      agent: 'claude',
      bot: { kind: 'bot-chat', botId: 'bot-1' }
    })

    const larkPrompts = events.filter(
      (e): e is Extract<ConversationEvent, { kind: 'prompt' }> =>
        e.kind === 'prompt' && !e.answered && e.conversation.source === 'lark'
    )
    expect(larkPrompts.map((e) => e.prompt.promptId)).toEqual(['p1'])

    unwatch()
    seam.dispose('connectors_disabled')
  })

  it('withholds Orca-typed turn prompts from pendingPrompt when promptsAudience is off', () => {
    const { seam, publish, unwatch } = createHarness({
      promptsAudience: false,
      openerOrigin: 'orca'
    })
    const p1 = approvalItem('p1', 'Bash', 2)

    publish([])
    publish([p1])
    vi.runOnlyPendingTimers()

    expect(seam.pendingPrompt(CONVERSATION)).toBeNull()

    unwatch()
    seam.dispose('connectors_disabled')
  })
})
