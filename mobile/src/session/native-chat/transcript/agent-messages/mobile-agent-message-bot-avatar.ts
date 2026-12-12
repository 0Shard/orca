import { useCallback, useContext, useRef, useSyncExternalStore } from 'react'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { parseWorkspaceKey } from '../../../../../../src/shared/workspace/identity/workspace-scope'
import {
  mobileBotAvatarSource,
  type MobileBotAvatarSource
} from '../../../../bots/host-bot-row-facts'
import { readHostBotIndex, subscribeHostBots } from '../../../../bots/host-bot-store'
import {
  MobileAgentMessageContext,
  type createMobileAgentMessageSource
} from './mobile-agent-message-context'

type Sender = AgentMessageSource['senders'][number]
type MessageSource = ReturnType<typeof createMobileAgentMessageSource>
const noopSubscribe = () => () => {}

function sameAvatarSource(
  a: MobileBotAvatarSource | null,
  b: MobileBotAvatarSource | null
): boolean {
  if (a === b || !a || !b || a.kind !== b.kind) {
    return a === b
  }
  switch (a.kind) {
    case 'mascot':
      return b.kind === 'mascot' && a.id === b.id && a.color === b.color && a.outfit === b.outfit
    case 'image':
      return b.kind === 'image' && a.uri === b.uri
    case 'upload':
      return (
        b.kind === 'upload' && a.botId === b.botId && a.avatar === b.avatar && a.text === b.text
      )
    case 'text':
      return b.kind === 'text' && a.text === b.text
  }
}

function locatedFolderWorkspace(
  source: MessageSource | null,
  sender: Sender | undefined,
  dispatchId: string | undefined,
  sameHost: boolean
) {
  if (!sameHost || !sender || !source) {
    return null
  }
  const located = source.locatedWorktree(sender, dispatchId)
  return located && parseWorkspaceKey(located.worktreeId)?.type === 'folder' ? located : null
}

function resolveMobileSenderBotAvatar(
  source: MessageSource | null,
  sender: Sender | undefined,
  dispatchId: string | undefined,
  sameHost: boolean
): MobileBotAvatarSource | null {
  if (!sender) {
    return null
  }
  const located = locatedFolderWorkspace(source, sender, dispatchId, sameHost)
  const locatedBot = located
    ? readHostBotIndex(located.host)?.byHomeWorktreeId.get(located.worktreeId)
    : undefined
  if (locatedBot) {
    return mobileBotAvatarSource(locatedBot)
  }
  if (!sender.bot) {
    return null
  }
  const index = sameHost && source?.hostKey ? readHostBotIndex(source.hostKey) : null
  if (index) {
    const bySession = sender.party.orcaSessionId
      ? index.byChatSessionId.get(sender.party.orcaSessionId)
      : undefined
    const lowerName = sender.name?.trim().toLowerCase()
    const bot = bySession ?? (lowerName ? (index.byLowerName.get(lowerName) ?? null) : null)
    if (bot) {
      return mobileBotAvatarSource(bot)
    }
  }
  return mobileBotAvatarSource({ name: sender.name ?? '', avatar: sender.botAvatar ?? null })
}

export function useMobileAgentMessageBotAvatar(
  sender: Sender | undefined,
  dispatchId?: string | null
): MobileBotAvatarSource | null {
  const source = useContext(MobileAgentMessageContext)
  const normalizedDispatchId = dispatchId ?? undefined
  const sameHost = Boolean(sender && !sender.host && !sender.botHostId && !sender.teammate)
  const located = locatedFolderWorkspace(source, sender, normalizedDispatchId, sameHost)
  const subscribesHostBots = Boolean(located || (sameHost && sender?.bot && source?.hostKey))
  const cached = useRef<MobileBotAvatarSource | null>(null)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!sameHost || !sender || !source) {
        return noopSubscribe()
      }
      const stopBots = subscribesHostBots ? subscribeHostBots(notify) : undefined
      const stopSender = source.subscribeFor(sender, normalizedDispatchId, notify)
      return () => {
        stopBots?.()
        stopSender()
      }
    },
    [subscribesHostBots, sameHost, sender, source, normalizedDispatchId]
  )
  const read = useCallback(() => {
    const next = resolveMobileSenderBotAvatar(source, sender, normalizedDispatchId, sameHost)
    if (!sameAvatarSource(cached.current, next)) {
      cached.current = next
    }
    return cached.current
  }, [source, sender, normalizedDispatchId, sameHost])
  return useSyncExternalStore(subscribe, read, read)
}
