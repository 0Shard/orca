import { agentJournalToolCallLifecycle } from '../../../../../../src/shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import { nativeChatAskRunBlocks } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-row'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import {
  isToolCallBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { splitNativeChatBlocks } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import type { NativeChatToolCategory } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'
import {
  continueNativeChatToolRunClause,
  joinNativeChatToolRunClauses,
  nativeChatToolRunClauses,
  type NativeChatToolRunClause
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-sentence'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { nativeChatToolActivityCopy } from '../tool-results/native-chat-tool-activity-copy'
import { nativeChatToolRunWords } from '../tool-results/native-chat-tool-run-words'

export type MobileNativeChatTurnWorkSummary = {
  clauses: readonly NativeChatToolRunClause[]
  failedCallCount: number
  interruptedCallCount: number
}

export type MobileNativeChatTurnWorkFold = {
  summaries: ReadonlyMap<string, MobileNativeChatTurnWorkSummary>
  /** Settled turns that fold at least one tool run, including runs on kept answer rows. */
  foldableTurnKeys: ReadonlySet<string>
  /** Kept rows whose ToolRun hides while their settled turn stays collapsed. */
  foldedToolRows: ReadonlySet<number>
}

export const MOBILE_NATIVE_CHAT_EMPTY_TURN_WORK_FOLD: MobileNativeChatTurnWorkFold = {
  summaries: new Map(),
  foldableTurnKeys: new Set(),
  foldedToolRows: new Set()
}

type RowToolFacts = {
  hasWork: boolean
  hasMcpApp: boolean
  clauses: readonly NativeChatToolRunClause[]
  failedStateCount: number
  errorResultCount: number
  interruptedCallCount: number
}

const EMPTY_CLAUSES: readonly NativeChatToolRunClause[] = []
const EMPTY_ROW_TOOL_FACTS: RowToolFacts = {
  hasWork: false,
  hasMcpApp: false,
  clauses: EMPTY_CLAUSES,
  failedStateCount: 0,
  errorResultCount: 0,
  interruptedCallCount: 0
}

const rowToolFactsCache = new WeakMap<NativeChatMessage, RowToolFacts>()

function deriveRowToolFacts(message: NativeChatMessage): RowToolFacts {
  if (
    message.role === 'user' ||
    message.role === 'reasoning' ||
    message.role === 'system' ||
    isNativeChatOrcaCard(message)
  ) {
    return EMPTY_ROW_TOOL_FACTS
  }
  const { tools } = splitNativeChatBlocks(message.blocks)
  if (tools.length === 0) {
    return EMPTY_ROW_TOOL_FACTS
  }
  const { work } = nativeChatAskRunBlocks(tools)
  if (work.length === 0) {
    return EMPTY_ROW_TOOL_FACTS
  }
  let hasMcpApp = false
  let failedStateCount = 0
  let errorResultCount = 0
  let interruptedCallCount = 0
  const calls = []
  for (const block of work) {
    if (isToolCallBlock(block)) {
      calls.push(block)
      if (block.mcpApp !== undefined) {
        hasMcpApp = true
      }
      const lifecycle = agentJournalToolCallLifecycle(block)
      failedStateCount += lifecycle === 'failed' ? 1 : 0
      interruptedCallCount += lifecycle === 'interrupted' ? 1 : 0
    } else if (block.type === 'tool-result' && block.isError === true) {
      errorResultCount += 1
    }
  }
  return {
    hasWork: true,
    hasMcpApp,
    clauses: calls.length > 0 ? nativeChatToolRunClauses(calls) : EMPTY_CLAUSES,
    failedStateCount,
    errorResultCount,
    interruptedCallCount
  }
}

function rowToolFacts(message: NativeChatMessage): RowToolFacts {
  let facts = rowToolFactsCache.get(message)
  if (!facts) {
    facts = deriveRowToolFacts(message)
    rowToolFactsCache.set(message, facts)
  }
  return facts
}

export function sameMobileNativeChatTurnWorkSummary(
  a: MobileNativeChatTurnWorkSummary | undefined,
  b: MobileNativeChatTurnWorkSummary | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (
    !a ||
    !b ||
    a.failedCallCount !== b.failedCallCount ||
    a.interruptedCallCount !== b.interruptedCallCount ||
    a.clauses.length !== b.clauses.length
  ) {
    return false
  }
  for (let index = 0; index < a.clauses.length; index += 1) {
    if (
      a.clauses[index]!.category !== b.clauses[index]!.category ||
      a.clauses[index]!.count !== b.clauses[index]!.count
    ) {
      return false
    }
  }
  return true
}

/** Aggregate folded tool runs per settled turn and hide ToolRuns on kept answer rows while collapsed. */
export function mobileNativeChatTurnWorkFold({
  rows,
  turnKeys,
  receipts,
  undrawnRows,
  settledTurnKeys,
  expandedTurnKeys,
  foldedRows,
  workRunHeads
}: {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
  undrawnRows: ReadonlySet<number>
  settledTurnKeys: ReadonlySet<string>
  expandedTurnKeys: ReadonlySet<string>
  foldedRows: ReadonlySet<number>
  workRunHeads: ReadonlyMap<number, readonly NativeChatMessage[]>
}): MobileNativeChatTurnWorkFold {
  if (settledTurnKeys.size === 0) {
    return MOBILE_NATIVE_CHAT_EMPTY_TURN_WORK_FOLD
  }
  // Any work run containing an MCP App stays visible outside the fold.
  let mcpAppRunMessages: Set<NativeChatMessage> | null = null
  for (const members of workRunHeads.values()) {
    if (members.some((member) => rowToolFacts(member).hasMcpApp)) {
      mcpAppRunMessages ??= new Set()
      for (const member of members) {
        mcpAppRunMessages.add(member)
      }
    }
  }

  type TurnAcc = {
    clauses: Map<NativeChatToolCategory, number>
    failedStateCount: number
    errorResultCount: number
    interruptedCallCount: number
  }
  const byTurn = new Map<string, TurnAcc>()
  const foldableTurnKeys = new Set<string>()
  const foldedToolRows = new Set<number>()

  for (let index = 0; index < rows.length; index += 1) {
    const turnKey = turnKeys[index]
    if (turnKey === undefined || !settledTurnKeys.has(turnKey) || undrawnRows.has(index)) {
      continue
    }
    const message = rows[index]!
    if (receipts?.has(message.id) || mcpAppRunMessages?.has(message)) {
      continue
    }
    const facts = rowToolFacts(message)
    if (facts.hasMcpApp) {
      continue
    }
    const workRunMembers = workRunHeads.get(index)
    const headsFoldableRun =
      workRunMembers !== undefined && workRunMembers.some((member) => rowToolFacts(member).hasWork)
    if (!facts.hasWork && !headsFoldableRun) {
      continue
    }
    foldableTurnKeys.add(turnKey)
    if (!expandedTurnKeys.has(turnKey) && !foldedRows.has(index)) {
      foldedToolRows.add(index)
    }
    if (!facts.hasWork) {
      continue
    }
    let acc = byTurn.get(turnKey)
    if (!acc) {
      acc = {
        clauses: new Map(),
        failedStateCount: 0,
        errorResultCount: 0,
        interruptedCallCount: 0
      }
      byTurn.set(turnKey, acc)
    }
    for (const clause of facts.clauses) {
      acc.clauses.set(clause.category, (acc.clauses.get(clause.category) ?? 0) + clause.count)
    }
    acc.failedStateCount += facts.failedStateCount
    acc.errorResultCount += facts.errorResultCount
    acc.interruptedCallCount += facts.interruptedCallCount
  }

  const summaries = new Map<string, MobileNativeChatTurnWorkSummary>()
  for (const [turnKey, acc] of byTurn) {
    if (acc.clauses.size === 0) {
      continue
    }
    summaries.set(turnKey, {
      clauses: [...acc.clauses].map(([category, count]) => ({ category, count })),
      failedCallCount: Math.max(acc.failedStateCount, acc.errorResultCount),
      interruptedCallCount: acc.interruptedCallCount
    })
  }
  return { summaries, foldableTurnKeys, foldedToolRows }
}

export type MobileNativeChatFormattedTurnWorkSummary = {
  sentence: string
  marks: string | null
}

/** Format a settled turn's folded tool work for the turn summary row (e.g. "ran 21 commands"). */
export function formatMobileNativeChatTurnWorkSummary(
  summary: MobileNativeChatTurnWorkSummary | null | undefined,
  t: Translate,
  locale: string
): MobileNativeChatFormattedTurnWorkSummary | null {
  if (!summary || summary.clauses.length === 0) {
    return null
  }
  const words = nativeChatToolRunWords(t, locale)
  const rawSentence = joinNativeChatToolRunClauses(
    summary.clauses.map(({ category, count }) => words.clause(category, count, false)),
    words
  )
  const sentence = continueNativeChatToolRunClause(rawSentence, locale)
  const marks = [
    summary.failedCallCount > 0
      ? nativeChatToolActivityCopy(t, { value0: summary.failedCallCount }).failedCount
      : null,
    summary.interruptedCallCount > 0
      ? nativeChatToolActivityCopy(t, { value0: summary.interruptedCallCount }).interruptedCount
      : null
  ].filter((mark): mark is string => mark !== null)
  return {
    sentence,
    marks: marks.length > 0 ? marks.join(', ') : null
  }
}
