import { expect, it } from 'vitest'
import type { AgentSessionVoiceEvent } from '#shared/agent-session/agent-session-voice-conversation'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexRealtimeVoice } from './codex-realtime-voice'

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    await Promise.resolve()
  }
}

function fakeConnection(
  timeline: () => Promise<unknown> = async () => ({ data: [] }),
  overrides: { turns?: unknown[]; stop?: () => Promise<unknown> } = {}
) {
  const requests: { method: string; params: Record<string, unknown> | undefined }[] = []
  let closed = false
  const connection = {
    pid: 1,
    get closed() {
      return closed
    },
    request: async (method: string, params?: Record<string, unknown>) => {
      requests.push({ method, params })
      if (method === 'thread/realtime/stop' && overrides.stop) {
        return overrides.stop()
      }
      if (method === 'thread/turns/list') {
        return { data: overrides.turns ?? [] }
      }
      return method === 'thread/timeline/list' ? timeline() : {}
    },
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  } satisfies CodexAppServerConnection
  const methods = () => requests.map((request) => request.method)
  const exit = () => {
    closed = true
  }
  return { connection, requests, methods, exit }
}

function attempt(voice: CodexRealtimeVoice, connection: CodexAppServerConnection) {
  const events: AgentSessionVoiceEvent[] = []
  const handle = voice.start(
    { threadId: 'thread-1', connection, ended: false },
    {
      sessionId: 'session-1',
      offerSdp: 'v=0 offer',
      emit: (event) => events.push(event)
    }
  )
  return { events, handle }
}

it('fences a stopped attempt until its own requested close, then serves the next attempt', async () => {
  const voice = new CodexRealtimeVoice()
  const { connection, requests, methods } = fakeConnection()
  const notify = (method: string, params: Record<string, unknown>) =>
    voice.observe('session-1', connection, method, { threadId: 'thread-1', ...params })

  const first = attempt(voice, connection)
  await settle()
  expect(requests.find((request) => request.method === 'thread/realtime/start')?.params).toEqual({
    threadId: 'thread-1',
    outputModality: 'audio',
    transport: { type: 'webrtc', sdp: 'v=0 offer' },
    version: 'v3',
    clientManagedHandoffs: false,
    includeStartupContext: false,
    flushTranscriptTailOnSessionEnd: false,
    backendReasoningStatus: false
  })
  first.handle.stop()
  expect(first.events).toEqual([{ type: 'ended', reason: 'requested' }])
  expect(methods().at(-1)).toBe('thread/realtime/stop')

  // Frames the core emitted for the first attempt before its stop reach nobody.
  notify('thread/realtime/sdp', { sdp: 'v=0 late answer' })
  notify('thread/realtime/error', { message: 'late failure' })
  notify('thread/realtime/closed', { reason: 'transport_closed' })
  const blocked = attempt(voice, connection)
  expect(blocked.events).toEqual([{ type: 'refused', reason: 'busy' }])
  expect(first.events).toHaveLength(1)

  notify('thread/realtime/closed', { reason: 'requested' })
  const second = attempt(voice, connection)
  await settle()
  notify('thread/realtime/sdp', { sdp: 'v=0 answer' })
  expect(second.events).toEqual([{ type: 'answer', sdp: 'v=0 answer' }])
  expect(first.events).toHaveLength(1)
})

it('never starts Codex voice when the user stops while the chat history is read', async () => {
  let readHistory: (page: unknown) => void = () => {}
  const voice = new CodexRealtimeVoice()
  const { connection, methods } = fakeConnection(
    () => new Promise((resolve) => (readHistory = resolve))
  )
  const call = attempt(voice, connection)
  await settle()
  call.handle.stop()
  readHistory({ data: [] })
  await settle()
  expect(methods()).toEqual(['thread/timeline/list', 'thread/realtime/stop'])
  expect(call.events).toEqual([{ type: 'ended', reason: 'requested' }])
})

it('ends the call when its own app-server child ends, not when an older child does', () => {
  const voice = new CodexRealtimeVoice()
  const { connection, exit } = fakeConnection()
  const call = attempt(voice, connection)

  voice.disconnected('session-1', fakeConnection().connection)
  expect(call.events).toEqual([])

  exit()
  voice.disconnected('session-1', connection)
  expect(call.events).toEqual([{ type: 'ended', reason: 'provider-exited' }])
})

it('asks again when Codex refuses a stop, and lets the idle sweep retire that child', async () => {
  let refuseStop = true
  const voice = new CodexRealtimeVoice()
  const { connection, methods } = fakeConnection(undefined, {
    stop: async () => {
      if (refuseStop) {
        throw new Error('stop failed')
      }
      return {}
    }
  })
  const notify = (method: string, params: Record<string, unknown>) =>
    voice.observe('session-1', connection, method, { threadId: 'thread-1', ...params })

  const first = attempt(voice, connection)
  await settle()
  expect(voice.confirmIdle('session-1')).toBeDefined()
  first.handle.stop()
  await settle()
  expect(voice.confirmIdle('session-1')).toBeUndefined()

  refuseStop = false
  const blocked = attempt(voice, connection)
  expect(blocked.events).toEqual([{ type: 'refused', reason: 'busy' }])
  expect(methods().filter((method) => method === 'thread/realtime/stop')).toHaveLength(2)
  notify('thread/realtime/closed', { reason: 'requested' })

  const next = attempt(voice, connection)
  await settle()
  notify('thread/realtime/sdp', { sdp: 'v=0 answer' })
  expect(next.events).toEqual([{ type: 'answer', sdp: 'v=0 answer' }])
})

it('seeds the next call with what this one heard when Codex cannot list voice history', async () => {
  const voice = new CodexRealtimeVoice()
  const turn = (id: string, startedAt: number, asked: string, answered: string) => ({
    id,
    startedAt,
    items: [
      { type: 'userMessage', id: `${id}-u`, content: [{ type: 'text', text: asked }] },
      { type: 'agentMessage', id: `${id}-a`, text: answered, phase: 'final_answer' }
    ]
  })
  const { connection, requests } = fakeConnection(
    async () => {
      throw new Error('thread/timeline/list is not supported yet')
    },
    {
      // Newest first, stamped in Unix seconds: one turn long before this test, one long after.
      turns: [
        turn('t2', 4_000_000_000, 'Ship it?', 'Shipped.'),
        turn('t1', 1, 'Plan the cache', 'Use LRU.')
      ]
    }
  )
  const notify = (method: string, params: Record<string, unknown>) =>
    voice.observe('session-1', connection, method, { threadId: 'thread-1', ...params })
  const segment = (id: string, role: string, text: string) =>
    notify('thread/realtime/item/completed', {
      item: { type: 'transcriptSegment', id, role, text }
    })

  const first = attempt(voice, connection)
  await settle()
  notify('thread/realtime/sdp', { sdp: 'v=0 answer' })
  segment('s1', 'user', 'Does LRU fit?')
  segment('s2', 'assistant', 'Yes, at this size.')
  first.handle.stop()
  notify('thread/realtime/closed', { reason: 'requested' })

  attempt(voice, connection)
  await settle()
  expect(
    requests.findLast((request) => request.method === 'thread/realtime/start')?.params?.initialItems
  ).toEqual([
    { role: 'user', text: 'Plan the cache' },
    { role: 'assistant', text: 'Use LRU.' },
    { role: 'user', text: 'Does LRU fit?' },
    { role: 'assistant', text: 'Yes, at this size.' },
    { role: 'user', text: 'Ship it?' },
    { role: 'assistant', text: 'Shipped.' }
  ])
})
