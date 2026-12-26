import type { NativeChatNoticeTone } from '#shared/native-chat/transcript/notices/native-chat-notice'

export function toneClass(tone: NativeChatNoticeTone): string {
  return tone === 'warning'
    ? 'text-chat-warning'
    : tone === 'error'
      ? 'text-destructive'
      : 'text-chat-foreground-faint'
}
