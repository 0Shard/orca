import { describe, expect, it } from 'vitest'
import { createOrcaSessionId } from '../../identity/orca-session-address'
import type { AgentMessageSender } from '../../journal/agent-session-message-source'
import { folderWorkspaceKey } from '../../../workspace/identity/workspace-scope'
import {
  agentMessageSenderMarkChoice,
  createSameHostBotIndexCache,
  resolveSameHostSenderBot,
  type SameHostBotRecord
} from './agent-message-sender-bot'

type MockBot = SameHostBotRecord & { id: string }

const SESSION_HOME = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_SIDE = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')

const sender = (name: string | null, extra?: Partial<AgentMessageSender>): AgentMessageSender => ({
  party: {
    address: `orca_session_id:${SESSION_SIDE}`,
    terminalHandle: null,
    orcaSessionId: SESSION_SIDE
  },
  name,
  agent: 'claude',
  ...extra
})

describe('agent-message-sender-bot', () => {
  const ux: MockBot = {
    id: 'ux',
    name: 'Design Helper',
    folderWorkspaceId: 'ws-ux',
    chatSessionId: SESSION_HOME
  }
  const dupA: MockBot = { id: 'a', name: 'Helper', folderWorkspaceId: 'ws-a', chatSessionId: null }
  const dupB: MockBot = { id: 'b', name: 'helper ', folderWorkspaceId: 'ws-b', chatSessionId: null }

  it('caches O(1) indexes per snapshot and resolves located home, Home Chat, and unique name', () => {
    const getIndex = createSameHostBotIndexCache<MockBot>()
    const bots = [ux, dupA, dupB]
    const index = getIndex(bots)
    expect(getIndex(bots)).toBe(index)

    expect(resolveSameHostSenderBot(sender('Unknown'), index, folderWorkspaceKey('ws-ux'))).toBe(ux)
    expect(
      resolveSameHostSenderBot(
        sender('Renamed', {
          bot: true,
          party: {
            address: `orca_session_id:${SESSION_HOME}`,
            terminalHandle: null,
            orcaSessionId: SESSION_HOME
          }
        }),
        index
      )
    ).toBe(ux)
    expect(resolveSameHostSenderBot(sender('  design helper ', { bot: true }), index)).toBe(ux)
    expect(resolveSameHostSenderBot(sender('Helper', { bot: true }), index)).toBeNull()
    expect(resolveSameHostSenderBot(sender('Design Helper'), index, 'repo::/tmp/wt')).toBeNull()
  })

  it('blocks cross-host and teammate senders from matching same-host bots', () => {
    const index = createSameHostBotIndexCache<MockBot>()([ux])
    expect(
      resolveSameHostSenderBot(
        sender('Design Helper', { bot: true, host: 'Build Mac' }),
        index,
        folderWorkspaceKey('ws-ux')
      )
    ).toBeNull()
    expect(
      resolveSameHostSenderBot(
        sender('Design Helper', { bot: true, botHostId: 'install-2' }),
        index
      )
    ).toBeNull()
    expect(
      resolveSameHostSenderBot(sender('Design Helper', { bot: true, botId: 'bot-remote' }), index)
    ).toBeNull()
    expect(
      resolveSameHostSenderBot(sender('Design Helper', { bot: true, teammate: true }), index)
    ).toBeNull()
    // Peer mail with omitted host/bot identifiers has no local orcaSessionId and must not match by name.
    expect(
      resolveSameHostSenderBot(
        {
          party: { address: 'peer-bot', terminalHandle: null, orcaSessionId: null },
          name: 'Design Helper',
          agent: 'claude',
          bot: true
        },
        index
      )
    ).toBeNull()
    // A legitimate closed local side chat retains its orcaSessionId and still resolves.
    expect(resolveSameHostSenderBot(sender('Design Helper', { bot: true }), index)).toBe(ux)
  })

  it('selects bot, carried-bot, script, and agent marks consistently', () => {
    const selfNamed = (value: AgentMessageSender | undefined) =>
      value?.party.address === 'qa-script'
    expect(
      agentMessageSenderMarkChoice(sender('Design Helper', { bot: true }), ux, 'claude', selfNamed)
    ).toEqual({
      kind: 'bot',
      bot: ux
    })
    expect(
      agentMessageSenderMarkChoice(
        sender('Design Helper', { bot: true, botAvatar: 'mascot:A1' }),
        null,
        'claude',
        selfNamed
      )
    ).toEqual({ kind: 'carried-bot', name: 'Design Helper', avatar: 'mascot:A1' })
    expect(
      agentMessageSenderMarkChoice(
        {
          party: { address: 'qa-script', terminalHandle: null, orcaSessionId: null },
          name: 'qa-script'
        },
        null,
        undefined,
        selfNamed
      )
    ).toEqual({ kind: 'script' })
    expect(agentMessageSenderMarkChoice(sender('Worker'), null, 'codex', selfNamed)).toEqual({
      kind: 'agent',
      agentType: 'codex'
    })
  })
})
