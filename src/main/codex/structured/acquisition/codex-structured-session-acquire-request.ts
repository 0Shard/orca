import type { CodexRealtimeVoice } from '../realtime/codex-realtime-voice'
import type * as Adapter from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type * as sessionState from '../session-lifecycle/codex-structured-session-state'
import type { CodexStructuredSessionTeardown } from '../session-lifecycle/codex-structured-session-teardown'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import type { deliverCodexServerRequest } from '../session-lifecycle/codex-structured-provider-events'

export type CodexStructuredSessionAcquireRequest = {
  input: Adapter.StructuredAgentSessionAcquireInput
  deps: sessionState.CodexStructuredSessionAdapterDeps
  sessions: Map<string, sessionState.CodexSession>
  acquisitions: sessionState.CodexAcquisitionRegistry
  voice?: CodexRealtimeVoice | undefined
  notificationRetries: CodexStructuredNotificationRetry
  deliver: (
    acquisition: sessionState.CodexAcquisitionAttempt['window'],
    sessionId: string,
    event: () => unknown,
    retainedBytes?: number
  ) => void
  handleServerRequest: (
    sessionId: string,
    request: Parameters<typeof deliverCodexServerRequest>[2]
  ) => void
  handleUnhandledFrame: (sessionId: string, kind: string, payload: unknown) => void
  forceCloseUnexpected: CodexStructuredSessionTeardown['forceCloseUnexpected']
}
