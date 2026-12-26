// One stream per voice attempt: closing it from either end stops the provider's voice session.

import { defineStreamingMethod } from '../../../core'
import { requireStructuredSessionHost } from '../creation/structured-agent-session-gate'
import { VoiceConversationParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-voice-params'
import { waitForStructuredAgentSessionStart } from '../../../../../native-chat/agent-session-wire/startup/structured-agent-session-start-readiness'
import { structuredAgentSessionSubscriptionId } from '../subscriptions/structured-agent-session-subscription-id'
import { bindStructuredAgentSessionStream } from '../subscriptions/structured-agent-session-status-stream'
import type { AgentSessionVoiceEvent } from '#shared/agent-session/agent-session-voice-conversation'

export const STRUCTURED_AGENT_SESSION_VOICE_METHODS = [
  defineStreamingMethod({
    name: 'agentSession.voiceConversation',
    permission: 'workspace',
    share: 'not-shared',
    params: VoiceConversationParams,
    handler: async (params, ctx, emit) => {
      const host = requireStructuredSessionHost(ctx, params.sessionId)
      if (host.sessionAgent(params.sessionId) !== 'codex') {
        emit({ type: 'refused', reason: 'unsupported' })
        return
      }
      let handle: { stop: () => void } | undefined
      let ended = false
      const stream = bindStructuredAgentSessionStream(
        ctx,
        `${structuredAgentSessionSubscriptionId(ctx, params.sessionId)}:voice`,
        () => handle?.stop()
      )
      if (stream.isClosed()) {
        return
      }
      const deliver = (event: AgentSessionVoiceEvent): void => {
        if (ended) {
          return
        }
        let delivered = true
        try {
          emit(event)
        } catch {
          // The caller is gone; its stream close still stops the provider's session.
          delivered = false
        }
        if (!delivered || event.type === 'ended' || event.type === 'refused') {
          ended = true
          stream.close()
        }
      }
      const ready = await waitForStructuredAgentSessionStart(
        host.entry
          .startForVoice(params.sessionId)
          .then((result) => (result.ok ? ('ready' as const) : ('ended' as const))),
        30_000
      ).catch(() => 'ended')
      if (stream.isClosed()) {
        return
      }
      if (ready !== 'ready' || host.sessionAgent(params.sessionId) !== 'codex') {
        deliver({ type: 'refused', reason: 'not-running' })
        return
      }
      handle = host.deps.adapter.startVoiceConversation?.({
        sessionId: params.sessionId,
        offerSdp: params.offerSdp,
        emit: deliver
      })
      if (!handle) {
        deliver({ type: 'refused', reason: 'unsupported' })
      } else if (stream.isClosed()) {
        handle.stop()
      }
    }
  })
]
