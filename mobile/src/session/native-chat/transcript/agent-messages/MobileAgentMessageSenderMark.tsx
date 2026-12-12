import { Bot, SquareTerminal, Terminal } from 'lucide-react-native'
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageSenderIsSelfNamed } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { isSelfNamedScriptSender } from '../../../../../../src/shared/agent-session/view/messages/folded-mail-card'
import {
  agentMessageSenderMarkChoice,
  type AgentMessageSenderMarkChoice
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-sender-bot'
import {
  mobileBotAvatarSource,
  type MobileBotAvatarSource
} from '../../../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileAgentMessageBotAvatar } from './mobile-agent-message-bot-avatar'
import { useMobileAgentMessageView } from './mobile-agent-message-context'
import { EVENT_GLYPH_SIZE } from '../messages/MobileNativeChatEventRow'
import { TRANSCRIPT_GLYPH_SLOT } from '../messages/mobile-native-chat-message-styles'

type Sender = AgentMessageSource['senders'][number]

function renderBotChoice(
  choice: Extract<
    AgentMessageSenderMarkChoice<MobileBotAvatarSource>,
    { kind: 'bot' | 'carried-bot' }
  >,
  size: number
) {
  const avatar =
    choice.kind === 'bot'
      ? choice.bot
      : mobileBotAvatarSource({ name: choice.name, avatar: choice.avatar })
  return <MobileBotAvatar avatar={avatar} size={size} />
}

/** The sender's bot avatar or agent mark; a script that named itself gets a command mark. */
export function MobileAgentMessageSenderMark({
  agentType,
  sender,
  dispatchId
}: {
  agentType: ReturnType<typeof useMobileAgentMessageView>['agentType']
  sender: Sender | undefined
  dispatchId?: string | null
}) {
  const colors = useMobileColors()
  const botAvatar = useMobileAgentMessageBotAvatar(sender, dispatchId)
  const choice = agentMessageSenderMarkChoice(
    sender,
    botAvatar,
    agentType,
    agentMessageSenderIsSelfNamed
  )
  switch (choice.kind) {
    case 'bot':
    case 'carried-bot':
      return renderBotChoice(choice, TRANSCRIPT_GLYPH_SLOT)
    case 'script':
      return <SquareTerminal size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />
    case 'agent':
      return choice.agentType ? (
        <MobileAgentIcon agentId={choice.agentType} size={EVENT_GLYPH_SIZE} />
      ) : (
        <Bot size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />
      )
  }
}

export function MobileFoldedSenderGlyph({
  sender,
  size
}: {
  sender: AgentMessageSender
  size: number
}) {
  const colors = useMobileColors()
  const botAvatar = useMobileAgentMessageBotAvatar(sender)
  const view = useMobileAgentMessageView(botAvatar || sender.bot ? undefined : sender)
  const choice = agentMessageSenderMarkChoice(
    sender,
    botAvatar,
    view.agentType,
    isSelfNamedScriptSender
  )
  switch (choice.kind) {
    case 'bot':
    case 'carried-bot':
      return renderBotChoice(choice, size)
    case 'script':
      return <Terminal size={Math.max(10, size - 2)} color={colors.textMuted} strokeWidth={2} />
    case 'agent':
      return choice.agentType ? (
        <MobileAgentIcon agentId={choice.agentType} size={size} />
      ) : (
        <Bot size={size} color={colors.textMuted} strokeWidth={2} />
      )
  }
}
