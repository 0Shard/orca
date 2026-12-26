import type { CodexVoiceFailure } from './codex-voice-call'

// Without trickle ICE the offer must already hold candidates; a slow gather still sends what it has.
const ICE_GATHER_WAIT_MS = 2_000
/** Only activity markers are read; transcripts come from Codex's own items. */
export function readVoiceActivity(data: unknown): 'user' | 'assistant' | null | undefined {
  if (typeof data !== 'string') {
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return
  }
  const type =
    typeof parsed === 'object' && parsed !== null && 'type' in parsed ? parsed.type : undefined
  if (type === 'input_audio_buffer.speech_started') {
    return 'user'
  } else if (type === 'output_audio_buffer.started') {
    return 'assistant'
  } else if (
    type === 'input_audio_buffer.speech_stopped' ||
    type === 'output_audio_buffer.stopped' ||
    type === 'output_audio_buffer.cleared'
  ) {
    return null
  }
  return undefined
}

export function microphoneFailure(error: unknown): CodexVoiceFailure {
  const name = error instanceof Error ? error.name : ''
  return name === 'NotAllowedError' || name === 'SecurityError'
    ? 'microphone-denied'
    : 'microphone-unavailable'
}

export function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      peer.removeEventListener('icegatheringstatechange', check)
      resolve()
    }
    const check = (): void => {
      if (peer.iceGatheringState === 'complete') {
        done()
      }
    }
    const timer = setTimeout(done, ICE_GATHER_WAIT_MS)
    peer.addEventListener('icegatheringstatechange', check)
  })
}
