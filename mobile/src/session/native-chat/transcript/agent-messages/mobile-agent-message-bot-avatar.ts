import { useCallback, useContext, useRef, useSyncExternalStore } from 'react'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  isFolderSenderWorkspace,
  isSameHostBotSession,
  isSameHostSender,
  resolveSameHostSenderBot
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-sender-bot'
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
        b.kind === 'upload' &&
        a.hostKey === b.hostKey &&
        a.botId === b.botId &&
        a.avatar === b.avatar &&
        a.text === b.text
      )
    case 'text':
      return b.kind === 'text' && a.text === b.text
  }
}

function locatedFolderWorkspace(
  source: MessageSource | null,
  sender: Sender | undefined,
  dispatchId: string | undefined
) {
  if (!isSameHostSender(sender) || !sender || !source) {
    return null
  }
  const located = source.locatedWorktree(sender, dispatchId)
  return located && isFolderSenderWorkspace(located.worktreeId) ? located : null
}

function resolveMobileCatalogBotAvatar(
  source: MessageSource | null,
  sender: Sender | undefined,
  dispatchId: string | undefined
): MobileBotAvatarSource | null {
  if (!isSameHostSender(sender) || !sender) {
    return null
  }
  const located = locatedFolderWorkspace(source, sender, dispatchId)
  const locatedOnOtherHost =
    located && located.host !== source?.hostKey
      ? readHostBotIndex(located.host)?.byHomeWorktreeId.get(located.worktreeId)
      : undefined
  if (locatedOnOtherHost && located) {
    return mobileBotAvatarSource(locatedOnOtherHost, located.host)
  }
  const hostIndex = source?.hostKey ? readHostBotIndex(source.hostKey) : null
  const bot = resolveSameHostSenderBot(
    sender,
    hostIndex,
    located && located.host === source?.hostKey ? located.worktreeId : null
  )
  return bot ? mobileBotAvatarSource(bot, source?.hostKey || undefined) : null
}

/** Resolves a same-host catalog bot's avatar with O(0) status-tick cost and value-stable snapshots. */
export function useMobileAgentMessageBotAvatar(
  sender: Sender | undefined,
  dispatchId?: string | null
): MobileBotAvatarSource | null {
  const source = useContext(MobileAgentMessageContext)
  const normalizedDispatchId = dispatchId ?? undefined
  const sameHost = isSameHostSender(sender)
  const cached = useRef<MobileBotAvatarSource | null>(null)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!sameHost || !sender || !source) {
        return noopSubscribe()
      }
      let stopBots: (() => void) | undefined
      const syncBotsSubscription = () => {
        const needs = Boolean(
          locatedFolderWorkspace(source, sender, normalizedDispatchId) ||
          (isSameHostBotSession(sender) && source.hostKey)
        )
        if (needs && !stopBots) {
          stopBots = subscribeHostBots(notify)
        } else if (!needs && stopBots) {
          stopBots()
          stopBots = undefined
        }
      }
      syncBotsSubscription()
      const stopSender = source.subscribeFor(sender, normalizedDispatchId, () => {
        syncBotsSubscription()
        notify()
      })
      return () => {
        stopBots?.()
        stopSender()
      }
    },
    [sameHost, sender, source, normalizedDispatchId]
  )
  const read = useCallback(() => {
    const next = resolveMobileCatalogBotAvatar(source, sender, normalizedDispatchId)
    if (!sameAvatarSource(cached.current, next)) {
      cached.current = next
    }
    return cached.current
  }, [source, sender, normalizedDispatchId])
  return useSyncExternalStore(subscribe, read, read)
}
