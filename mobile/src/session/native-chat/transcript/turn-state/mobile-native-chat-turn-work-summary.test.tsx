import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatSettledTurns } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { MobileNativeChatTurnStatus } from '../messages/MobileNativeChatTurnStatus'
import { equalMobileNativeChatRowContent } from '../projection/mobile-native-chat-row-projection'
import {
  formatMobileNativeChatTurnWorkSummary,
  sameMobileNativeChatTurnWorkSummary
} from './mobile-native-chat-turn-work-summary'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import type { MobileNativeChatTurnDisclosureInput } from './mobile-native-chat-turn-disclosure-types'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios ?? o.default },
  useColorScheme: () => 'dark',
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../../../components/feedback/LoadingSpinner', () => ({
  LoadingSpinner: 'LoadingSpinner'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>

const t: Translate = (_key, fallback, values) =>
  Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
    fallback
  )

const text = (value: string): NativeChatBlock => ({ type: 'text', text: value })

function bashCall(
  id: string,
  command = 'pnpm test',
  state: 'completed' | 'running' | 'failed' = 'completed'
): NativeChatBlock {
  return { type: 'tool-call', callId: id, name: 'Bash', input: { command }, state }
}

const replyBoundary: NativeChatBlock = {
  type: 'text',
  text: 'orca · reply-boundary',
  providerFrame: {
    provider: 'orca',
    kind: 'reply-boundary',
    payload: { head: '', byteLength: 0, digest: '', truncated: false }
  }
}

function readCall(id: string, filePath = 'src/app.ts'): NativeChatBlock {
  return { type: 'tool-call', callId: id, name: 'Read', input: { file_path: filePath } }
}

function editCall(id: string, filePath = 'src/app.ts'): NativeChatBlock {
  return { type: 'tool-call', callId: id, name: 'Edit', input: { file_path: filePath } }
}

function msg(
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatBlock[],
  timestamp = 1_000
): NativeChatMessage {
  return { id, role, blocks, timestamp, source: 'transcript' }
}

function settledMap(turnKey: string, workedSeconds: number): NativeChatSettledTurns {
  return new Map([[turnKey, { startedAt: 1_000, workedSeconds }]])
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function mountDisclosure(
  messages: NativeChatMessage[],
  input: Partial<MobileNativeChatTurnDisclosureInput> = {}
): { current: () => Disclosure } {
  let latest: Disclosure | null = null
  function Probe(): null {
    latest = useMobileNativeChatTurnDisclosure({
      messages,
      enabled: true,
      isWorking: false,
      workingStartedAt: null,
      settledTurns: settledMap(messages[0]!.id, 401),
      scopeKey: 'chat',
      ...input
    })
    return null
  }
  act(() => {
    tree = create(createElement(Probe))
  })
  return { current: () => latest! }
}

function rowFor(turns: Disclosure, message: NativeChatMessage) {
  const index = turns.listMessages.findIndex((row) => row.id === message.id)
  return turns.resolveRow(index, message)
}

function collectText(node: ReactTestInstance): string[] {
  return node
    .findAll((item) => String(item.type) === 'Text')
    .map((item) => item.children.map(String).join(''))
}

describe('mobile turn-level command folding', () => {
  it('folds settled intermediate command runs into the turn summary and restores the full timeline on expand', () => {
    const user = msg('u1', 'user', [text('Did we land the retry banner fixes?')])
    const step1 = msg('a1', 'assistant', [
      text('Checking the branch.'),
      ...Array.from({ length: 12 }, (_, i) => bashCall(`c1-${i}`))
    ])
    const step2 = msg('a2', 'assistant', [
      text('Publishing the PR.'),
      ...Array.from({ length: 4 }, (_, i) => bashCall(`c2-${i}`))
    ])
    const step3 = msg('a3', 'assistant', [
      text('Checking CI.'),
      ...Array.from({ length: 5 }, (_, i) => bashCall(`c3-${i}`))
    ])
    const answer = msg('a4', 'assistant', [text('All 12 tests passed.')])

    const { current } = mountDisclosure([user, step1, step2, step3, answer])

    const bar = rowFor(current(), user)
    expect(bar.turnKey).toBe('u1')
    expect(bar.turnExpanded).toBe(false)
    expect(bar.turnWorkSummary).toEqual({
      clauses: [{ category: 'unknown', count: 21 }],
      failedCallCount: 0,
      interruptedCallCount: 0
    })
    expect(formatMobileNativeChatTurnWorkSummary(bar.turnWorkSummary, t, 'en-US')).toEqual({
      sentence: 'ran 21 commands',
      marks: null
    })
    // Intermediate runs fold away; final assistant prose stays visible with reply actions.
    expect(rowFor(current(), step1).foldedAway).toBe(true)
    expect(rowFor(current(), step2).foldedAway).toBe(true)
    expect(rowFor(current(), step3).foldedAway).toBe(true)
    expect(rowFor(current(), answer).foldedAway).toBeUndefined()
    expect(rowFor(current(), answer).withoutMeta).toBe(false)

    // Expanding restores every intermediate step while keeping the summary label stable.
    act(() => {
      current().onToggleTurn('u1')
    })
    expect(rowFor(current(), user).turnExpanded).toBe(true)
    expect(rowFor(current(), user).turnWorkSummary).toEqual(bar.turnWorkSummary)
    expect(rowFor(current(), step1).foldedAway).toBeUndefined()
    expect(rowFor(current(), step2).foldedAway).toBeUndefined()
    expect(rowFor(current(), step3).foldedAway).toBeUndefined()
  })

  it('handles 0 commands cleanly for prose-only and reasoning-only settled turns', () => {
    const user = msg('u1', 'user', [text('Is the fix in?')])
    const answer = msg('a1', 'assistant', [text('Yes, CI is green.')])
    const proseOnly = mountDisclosure([user, answer], { settledTurns: settledMap('u1', 18) })
    expect(rowFor(proseOnly.current(), user).turnWorkSummary).toBeUndefined()
    expect(rowFor(proseOnly.current(), user).turnKey).toBeUndefined()

    act(() => tree?.unmount())
    tree = null

    const thought = msg('r1', 'reasoning', [text('Double-checking the merge SHA.')])
    const withThought = mountDisclosure([user, thought, answer], {
      settledTurns: settledMap('u1', 18)
    })
    // Reasoning still folds behind the chevron, with no command suffix.
    expect(rowFor(withThought.current(), user).turnWorkSummary).toBeUndefined()
    expect(rowFor(withThought.current(), user).turnKey).toBe('u1')
    expect(rowFor(withThought.current(), thought).foldedAway).toBe(true)
  })

  it('formats 1 command as "ran 1 command", mixed categories, and failed/interrupted counts', () => {
    expect(
      formatMobileNativeChatTurnWorkSummary(
        {
          clauses: [{ category: 'unknown', count: 1 }],
          failedCallCount: 0,
          interruptedCallCount: 0
        },
        t,
        'en-US'
      )
    ).toEqual({ sentence: 'ran 1 command', marks: null })

    expect(
      formatMobileNativeChatTurnWorkSummary(
        {
          clauses: [
            { category: 'unknown', count: 3 },
            { category: 'read', count: 4 },
            { category: 'fileChange', count: 2 }
          ],
          failedCallCount: 2,
          interruptedCallCount: 1
        },
        t,
        'en-US'
      )
    ).toEqual({
      sentence: 'ran 3 commands, read 4 files, and edited 2 files',
      marks: '2 failed, 1 interrupted'
    })
  })

  it('folds tools on kept replies in multi-reply and reply-boundary turns while keeping prose visible', () => {
    const user = msg('u1', 'user', [text('Check retry banner')])
    const firstReply = msg('a1', 'assistant', [
      text('Checked the branch.'),
      bashCall('c1', 'git status --short'),
      bashCall('c2', 'pnpm test', 'failed'),
      readCall('r1')
    ])
    const boundary = msg('b1', 'system', [replyBoundary])
    const midWork = msg('a2', 'assistant', [editCall('e1'), bashCall('c3', 'gh pr checks')])
    const finalReply = msg('a3', 'assistant', [text('CI is green.')])

    const { current } = mountDisclosure([user, firstReply, boundary, midWork, finalReply])

    const bar = rowFor(current(), user)
    expect(bar.turnKey).toBe('u1')
    expect(bar.turnWorkSummary).toEqual({
      clauses: [
        { category: 'unknown', count: 3 },
        { category: 'read', count: 1 },
        { category: 'fileChange', count: 1 }
      ],
      failedCallCount: 1,
      interruptedCallCount: 0
    })
    // Pre-boundary prose stays visible, its attached ToolRun hides; mid-turn work folds away.
    expect(rowFor(current(), firstReply).foldedAway).toBeUndefined()
    expect(rowFor(current(), firstReply).toolsFolded).toBe(true)
    expect(rowFor(current(), midWork).foldedAway).toBe(true)
    expect(rowFor(current(), finalReply).foldedAway).toBeUndefined()
    expect(rowFor(current(), finalReply).toolsFolded).toBeUndefined()

    act(() => {
      current().onToggleTurn('u1')
    })
    expect(rowFor(current(), firstReply).toolsFolded).toBeUndefined()
    expect(rowFor(current(), midWork).foldedAway).toBeUndefined()
  })

  it('folds a settled single-reply turn whose only assistant row carries commands', () => {
    const user = msg('u1', 'user', [text('Run the focused test')])
    const reply = msg('a1', 'assistant', [
      text('Tests passed.'),
      bashCall('c1', 'pnpm test retry-banner')
    ])
    const { current } = mountDisclosure([user, reply], { settledTurns: settledMap('u1', 12) })

    expect(rowFor(current(), user).turnKey).toBe('u1')
    expect(
      formatMobileNativeChatTurnWorkSummary(rowFor(current(), user).turnWorkSummary, t, 'en-US')
    ).toEqual({ sentence: 'ran 1 command', marks: null })
    expect(rowFor(current(), reply).foldedAway).toBeUndefined()
    expect(rowFor(current(), reply).toolsFolded).toBe(true)

    act(() => {
      current().onToggleTurn('u1')
    })
    expect(rowFor(current(), reply).toolsFolded).toBeUndefined()
  })

  it('aggregates 20+ command runs cleanly and keeps live turns unfolded', () => {
    const user1 = msg('u1', 'user', [text('Fix end to end')])
    const runs = Array.from({ length: 24 }, (_, i) =>
      msg(`run-${i}`, 'assistant', [text(`Step ${i}`), bashCall(`b-${i}-1`), bashCall(`b-${i}-2`)])
    )
    const answer1 = msg('a1', 'assistant', [text('Done in 24 steps.')])
    const user2 = msg('u2', 'user', [text('Watch CI')])
    const liveRun = msg('a2', 'assistant', [bashCall('live-1', 'gh pr checks --watch', 'running')])

    const { current } = mountDisclosure([user1, ...runs, answer1, user2, liveRun], {
      isWorking: true,
      workingStartedAt: 5_000,
      settledTurns: settledMap('u1', 842)
    })

    expect(rowFor(current(), user1).turnWorkSummary).toEqual({
      clauses: [{ category: 'unknown', count: 48 }],
      failedCallCount: 0,
      interruptedCallCount: 0
    })
    expect(runs.every((step) => rowFor(current(), step).foldedAway === true)).toBe(true)
    expect(rowFor(current(), answer1).foldedAway).toBeUndefined()

    // Live turn stays completely unfolded with no command summary.
    expect(rowFor(current(), user2).turnWorkSummary).toBeUndefined()
    expect(rowFor(current(), user2).turnKey).toBeUndefined()
    expect(rowFor(current(), liveRun).foldedAway).toBeUndefined()
    expect(rowFor(current(), liveRun).toolsFolded).toBeUndefined()
  })

  it('leaves MCP App tool calls unfolded and excludes Ask calls from the work summary', () => {
    const user = msg('u1', 'user', [text('Open preview')])
    const mcpRow = msg('a1', 'assistant', [
      {
        type: 'tool-call',
        callId: 'm1',
        name: 'mcp_view',
        input: {},
        mcpApp: { itemId: 'a1', server: 'demo', tool: 'mcp_view', resourceUri: 'ui://demo' }
      }
    ])
    const askRow = msg('a2', 'assistant', [
      { type: 'tool-call', callId: 'q1', name: 'AskUserQuestion', input: { question: 'Proceed?' } }
    ])
    const answer = msg('a3', 'assistant', [text('Ready.')])
    const { current } = mountDisclosure([user, mcpRow, askRow, answer], {
      settledTurns: settledMap('u1', 9)
    })

    expect(rowFor(current(), user).turnWorkSummary).toBeUndefined()
    expect(rowFor(current(), mcpRow).toolsFolded).toBeUndefined()
    expect(rowFor(current(), mcpRow).foldedAway).toBeUndefined()
  })

  it('compares summaries structurally so memoized settled rows skip re-renders', () => {
    const a = {
      clauses: [{ category: 'unknown' as const, count: 21 }],
      failedCallCount: 2,
      interruptedCallCount: 0
    }
    const b = {
      clauses: [{ category: 'unknown' as const, count: 21 }],
      failedCallCount: 2,
      interruptedCallCount: 0
    }
    const c = {
      clauses: [{ category: 'unknown' as const, count: 22 }],
      failedCallCount: 2,
      interruptedCallCount: 0
    }
    expect(sameMobileNativeChatTurnWorkSummary(a, b)).toBe(true)
    expect(sameMobileNativeChatTurnWorkSummary(a, c)).toBe(false)

    const baseRow = {
      scope: 'chat',
      message: msg('u1', 'user', [text('Hi')]),
      rowKey: 'u1',
      previousTodoWrite: undefined,
      previousUpdatePlan: undefined,
      unsentNotice: undefined,
      unsentHostUpdate: false,
      receipt: undefined,
      awaiting: false,
      runOwner: undefined,
      turnStatus: { startedAt: 1_000, workedSeconds: 401, thinking: false },
      turnWorkSummary: a,
      turnExpanded: false,
      activeTurnIsWorking: false,
      withoutMeta: false,
      trailingRun: false,
      mayStillGrow: false,
      reasoningIsLive: false,
      reasoningExpanded: false,
      onToggleReasoning: () => {},
      userMessageOpen: false,
      onToggleUserMessage: () => {},
      source: null
    }
    expect(equalMobileNativeChatRowContent(baseRow, { ...baseRow, turnWorkSummary: b })).toBe(true)
    expect(equalMobileNativeChatRowContent(baseRow, { ...baseRow, turnWorkSummary: c })).toBe(false)
  })

  it('renders the folded command summary and failure marks on MobileNativeChatTurnStatus', () => {
    const onToggle = vi.fn()
    act(() => {
      tree = create(
        createElement(MobileNativeChatTurnStatus, {
          startedAt: 1_000,
          workedSeconds: 401,
          workSummary: {
            clauses: [{ category: 'unknown', count: 21 }],
            failedCallCount: 2,
            interruptedCallCount: 0
          },
          expanded: false,
          onToggleExpanded: onToggle
        })
      )
    })

    const button = tree!.root.find((node) => String(node.type) === 'Pressable')
    expect(button.props.accessibilityState).toEqual({ expanded: false })
    expect(collectText(tree!.root)).toEqual(['Worked for 6m 41s · ran 21 commands', '· 2 failed'])
    act(() => {
      button.props.onPress()
    })
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
