import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'
import { AGENT_SESSION_VOICE_OFFER_MAX_LENGTH } from '../../agent-session/agent-session-voice-conversation'

export const VoiceConversationParams = lazyZodSchema(() =>
  z.strictObject({
    sessionId: SessionId,
    offerSdp: z.string().min(1).max(AGENT_SESSION_VOICE_OFFER_MAX_LENGTH)
  })
)
