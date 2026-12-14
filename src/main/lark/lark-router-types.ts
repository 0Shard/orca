// Public types for the Feishu/Lark router.
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export type LarkBufferedLine = { userId: string; name?: string; text: string }

export type LarkRoutedMessage = {
  app: LarkAppCredential
  bot: Bot
  event: LarkInboundMessageEvent
  text: string
  role: 'owner' | 'member'
  senderName?: string
  isGroup: boolean
  existingThreadId?: string
  existingRootMessageId?: string
  teammateContext: LarkBufferedLine[]
}

export type LarkPendingPrompt = {
  appId: string
  externalId: string
  promptId: string
  kind: 'approval' | 'question'
  title: string
  openMessageId: string
  ownerOnly: boolean
  options?: readonly { id: string; label: string }[]
}

export type LarkPromptClick = {
  appId: string
  externalId: string
  promptId: string
  openMessageId: string
  mapped?: LarkPendingPrompt
}

export type LarkPromptAnswerResult =
  | { status: 'answered' }
  | { status: 'owner_only' }
  | { status: 'stale'; repostedKind?: 'approval' | 'question' }
  | { status: 'unavailable' }

export type LarkRouterDeps = {
  stateStore: LarkStateStore
  getApp: (appId: string) => LarkAppCredential | null
  getBot: (botId: string) => Bot | null
  onAuthorizedMessage: (routed: LarkRoutedMessage) => Promise<void>
  sendNotice: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string,
    kind?: 'unauthorized' | 'unsupported'
  ) => Promise<void>
  onOwnerPaired?: (app: LarkAppCredential, ownerOpenId: string, chatId: string) => Promise<void>
  onPromptAnswer?: (
    click: LarkPromptClick,
    optionId: string,
    actorOpenId: string,
    role: 'owner' | 'member'
  ) => Promise<LarkPromptAnswerResult>
  onStopRequested?: (appId: string, externalId: string) => Promise<boolean>
  now?: () => number
}
