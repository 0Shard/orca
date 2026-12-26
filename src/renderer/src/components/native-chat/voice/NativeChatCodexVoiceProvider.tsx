import { NativeChatUsageLimitActionsProvider } from '../usage/NativeChatUsageLimitActions'
import {
  NativeChatCodexVoiceContext,
  useNativeChatCodexVoice,
  useNativeChatCodexVoiceControl
} from './use-native-chat-codex-voice'
import { NativeChatCodexVoiceStrip } from './NativeChatCodexVoiceStrip'

/** Owns the chat's voice call for both the composer's button and the strip above it. */
export function DockProviders({
  voiceEnabled,
  ...props
}: React.ComponentProps<typeof NativeChatUsageLimitActionsProvider> & {
  voiceEnabled: boolean
}): React.JSX.Element {
  const voice = useNativeChatCodexVoice({
    sessionId: props.pane.sessionId,
    target: props.pane.target,
    agent: props.pane.agent,
    visible: voiceEnabled && props.pane.isVisible && props.dock.shown
  })
  return (
    <NativeChatCodexVoiceContext value={voice}>
      <NativeChatUsageLimitActionsProvider {...props} />
    </NativeChatCodexVoiceContext>
  )
}

/** Stays mounted while a prompt card replaces the composer, and after the chat stops reading, so
 *  a live call keeps its controls. */
export function NativeChatCodexVoiceStripSlot(props: {
  /** The kind of the chat's open prompt, if any. */
  promptKind?: string
}): React.JSX.Element | null {
  const voice = useNativeChatCodexVoiceControl()
  if (!voice?.call) {
    return null
  }
  const awaitingInput =
    props.promptKind === 'approval' || props.promptKind === 'question' ? props.promptKind : null
  return (
    <div className="shrink-0 px-3 sm:px-4">
      <div className="mx-auto max-w-(--chat-content-max-width) rounded-lg border border-border bg-muted/30">
        <NativeChatCodexVoiceStrip
          call={voice.call}
          awaitingInput={awaitingInput}
          onMute={voice.setMuted}
          onEnd={voice.stop}
          onDismiss={voice.dismiss}
        />
      </div>
    </div>
  )
}
