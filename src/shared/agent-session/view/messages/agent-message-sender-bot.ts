import type { AgentMessageSender } from '../../journal/agent-session-message-source'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../../workspace/identity/workspace-scope'

export type SameHostBotRecord = {
  readonly name: string
  readonly folderWorkspaceId: string
  readonly chatSessionId?: string | null
}

export type SameHostBotIndex<T extends SameHostBotRecord> = {
  readonly byHomeWorktreeId: ReadonlyMap<string, T>
  readonly byChatSessionId: ReadonlyMap<string, T>
  readonly byLowerName: ReadonlyMap<string, T | null>
}

export type AgentMessageSenderMarkChoice<T> =
  | { kind: 'bot'; bot: T }
  | { kind: 'carried-bot'; name: string; avatar: string | null }
  | { kind: 'script' }
  | { kind: 'agent'; agentType: AgentType | undefined }

export function normalizeBotLookupName(name: string | null | undefined): string {
  return name?.trim().toLowerCase() ?? ''
}

/** True only for senders on the receiving host (never cross-host peer mail or teammate mail). */
export function isSameHostSender(sender: AgentMessageSender | undefined): boolean {
  return Boolean(sender && !sender.host && !sender.botHostId && !sender.botId && !sender.teammate)
}

/** True only for a same-host bot sender with positive local session provenance (never peer mail with omitted ids). */
export function isSameHostBotSession(sender: AgentMessageSender | undefined): boolean {
  return Boolean(isSameHostSender(sender) && sender?.bot && sender.party.orcaSessionId?.trim())
}

export function isFolderSenderWorkspace(
  worktreeId: string | null | undefined
): worktreeId is string {
  return Boolean(worktreeId && parseWorkspaceKey(worktreeId)?.type === 'folder')
}

export function buildSameHostBotIndex<T extends SameHostBotRecord>(
  bots: readonly T[]
): SameHostBotIndex<T> {
  const byHomeWorktreeId = new Map<string, T>()
  const byChatSessionId = new Map<string, T>()
  const byLowerName = new Map<string, T | null>()
  for (const bot of bots) {
    const homeId = folderWorkspaceKey(bot.folderWorkspaceId)
    if (!byHomeWorktreeId.has(homeId)) {
      byHomeWorktreeId.set(homeId, bot)
    }
    if (bot.chatSessionId && !byChatSessionId.has(bot.chatSessionId)) {
      byChatSessionId.set(bot.chatSessionId, bot)
    }
    const lowerName = normalizeBotLookupName(bot.name)
    if (lowerName) {
      byLowerName.set(lowerName, byLowerName.has(lowerName) ? null : bot)
    }
  }
  return { byHomeWorktreeId, byChatSessionId, byLowerName }
}

/** Per-snapshot WeakMap cache so repeated render lookups stay O(1) without leaking old snapshots. */
export function createSameHostBotIndexCache<T extends SameHostBotRecord>(): (
  bots: readonly T[]
) => SameHostBotIndex<T> {
  const cache = new WeakMap<readonly T[], SameHostBotIndex<T>>()
  return (bots) => {
    const cached = cache.get(bots)
    if (cached) {
      return cached
    }
    const index = buildSameHostBotIndex(bots)
    cache.set(bots, index)
    return index
  }
}

/** Resolves a same-host sender against one host's bot index: located home folder, Home Chat session,
 *  then unique bot name (failing closed on duplicate names). Never matches cross-host or teammate mail. */
export function resolveSameHostSenderBot<T extends SameHostBotRecord>(
  sender: AgentMessageSender | undefined,
  index: SameHostBotIndex<T> | null,
  locatedWorktreeId?: string | null
): T | null {
  if (!isSameHostSender(sender) || !sender || !index) {
    return null
  }
  if (isFolderSenderWorkspace(locatedWorktreeId)) {
    const located = index.byHomeWorktreeId.get(locatedWorktreeId)
    if (located) {
      return located
    }
  }
  if (!isSameHostBotSession(sender) || !sender.party.orcaSessionId) {
    return null
  }
  const bySession = index.byChatSessionId.get(sender.party.orcaSessionId)
  if (bySession) {
    return bySession
  }
  const lowerName = normalizeBotLookupName(sender.name)
  return lowerName ? (index.byLowerName.get(lowerName) ?? null) : null
}

/** Shared mark decision for Desktop and Mobile agent-message rows: catalog bot, carried bot fallback,
 *  self-named script terminal, or provider agent mark. */
export function agentMessageSenderMarkChoice<T>(
  sender: AgentMessageSender | undefined,
  bot: T | null,
  agentType: AgentType | undefined,
  isSelfNamed: (sender: AgentMessageSender | undefined) => boolean
): AgentMessageSenderMarkChoice<T> {
  if (bot) {
    return { kind: 'bot', bot }
  }
  if (sender?.bot) {
    return { kind: 'carried-bot', name: sender.name ?? '', avatar: sender.botAvatar ?? null }
  }
  if (!agentType && isSelfNamed(sender)) {
    return { kind: 'script' }
  }
  return { kind: 'agent', agentType }
}
