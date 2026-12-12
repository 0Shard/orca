// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import { folderWorkspaceKey } from '../../../../../../src/shared/workspace/identity/workspace-scope'
import type { MobileBotAvatarSource } from '../../../../bots/host-bot-row-facts'
import { phoneBotSchema, type PhoneBot } from '../../../../bots/host-bots-operations'
import * as hostBotStore from '../../../../bots/host-bot-store'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import { createMobileAgentSenderStore } from './mobile-agent-sender-store'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'

let hostBotSubscribes = 0
let botAvatarRenders = 0
const mounted: ReactTestRenderer[] = []

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null }
}))
vi.mock('../message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: () => null
}))
vi.mock('../../../../components/code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: () => null
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => true
}))
vi.mock('../../../../bots/host-bot-store', async (importOriginal) => {
  const actual = await importOriginal<typeof hostBotStore>()
  return {
    ...actual,
    subscribeHostBots: (listener: () => void) => {
      hostBotSubscribes++
      return actual.subscribeHostBots(listener)
    }
  }
})
vi.mock('../../../../bots/MobileBotAvatar', () => ({
  MobileBotAvatar: (props: {
    avatar: MobileBotAvatarSource
    size?: number
    circular?: boolean
  }) => {
    botAvatarRenders++
    return createElement('mock-bot-avatar', {
      testID: 'mock-bot-avatar',
      circular: false,
      ...props
    })
  }
}))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: (props: { agentId: string; size?: number }) =>
    createElement('mock-agent-icon', { testID: 'mock-agent-icon', ...props })
}))

const SESSION_HOME = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_SIDE = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const SESSION_WORKER = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')

const makeBot = (
  id: string,
  name: string,
  avatar: string | null,
  extra?: Partial<{ avatarColor: string; chatSessionId: string | null }>
): PhoneBot =>
  phoneBotSchema.parse({
    id,
    name,
    folder: id,
    folderWorkspaceId: `ws-${id}`,
    avatar,
    agent: 'claude',
    paused: false,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false,
    ...extra
  })

const sessionSender = (
  sessionId: typeof SESSION_HOME,
  name: string,
  extra?: Partial<AgentMessageSender>
): AgentMessageSender => ({
  party: {
    address: `orca_session_id:${sessionId}`,
    terminalHandle: null,
    orcaSessionId: sessionId
  },
  name,
  agent: 'claude',
  ...extra
})

function renderCard(
  source: ReturnType<typeof createMobileAgentMessageSource>,
  sender: AgentMessageSender,
  folded = false
): ReactTestRenderer {
  const base = workerMailFixture(folded ? 2 : 1, sender.party.address)
  const from = { ...base.from, senders: [sender] }
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(
      <MobileAgentMessageContext.Provider value={source}>
        <MobileNativeChatAgentMessageCard
          message={{ ...base, from }}
          from={from}
          fontScale={1}
          attachments={null}
        />
      </MobileAgentMessageContext.Provider>
    )
  })
  mounted.push(tree)
  return tree
}

const assoc = (
  store: ReturnType<typeof createMobileAgentSenderStore>,
  hostKey: string,
  worktree: string,
  sessionId: typeof SESSION_HOME
) =>
  store.applySessionTabsResult(
    hostKey,
    {
      worktree,
      agentSenderAssociations: {
        revision: { epoch: 'e1', revision: 1 },
        associations: [
          {
            identity: `orca_session_id:${sessionId}`,
            paneKey: `chat:${sessionId}`,
            worktreeId: worktree,
            sessionId
          }
        ],
        principals: [],
        attachments: []
      }
    },
    'list'
  )

const makeSource = (
  hostKey: string,
  wt = 'folder:ws-cos',
  store = createMobileAgentSenderStore()
) => createMobileAgentMessageSource(hostKey, wt, store)
const publishBots = (hostKey: string, bots: PhoneBot[]) =>
  hostBotStore.publishHostBots(hostKey, { bots, hideBotCreated: false })
const avatarProps = (tree: ReactTestRenderer) =>
  tree.root.findByProps({ testID: 'mock-bot-avatar' }).props
const agentIcons = (tree: ReactTestRenderer) =>
  tree.root.findAllByProps({ testID: 'mock-agent-icon' })

beforeEach(() => ((hostBotSubscribes = 0), (botAvatarRenders = 0)))
afterEach(() => {
  act(() => mounted.splice(0).forEach((tree) => tree.unmount()))
})

describe('MobileAgentMessageBotAvatar', () => {
  it('resolves same-host Home Chat, side-chat unique name, and duplicate-name fail-closed', () => {
    const hostKey = 'paired-same\nlocal'
    const uxAvatar = { kind: 'mascot', id: 'B1', color: '#3b82f6' }
    publishBots(hostKey, [
      makeBot('ux', 'Design Helper', 'mascot:B1', {
        avatarColor: '#3b82f6',
        chatSessionId: SESSION_HOME
      }),
      makeBot('dup-a', 'Helper', 'mascot:E1'),
      makeBot('dup-b', 'Helper', 'mascot:F1')
    ])
    const source = makeSource(hostKey)
    const homeSender = sessionSender(SESSION_HOME, 'Design Helper', { bot: true })
    const single = renderCard(source, homeSender, false)
    const folded = renderCard(source, homeSender, true)
    expect(agentIcons(single)).toHaveLength(0)
    expect(avatarProps(single)).toMatchObject({ avatar: uxAvatar, size: 20, circular: false })
    expect(agentIcons(folded)).toHaveLength(0)
    expect(avatarProps(folded)).toMatchObject({ avatar: uxAvatar, size: 16, circular: false })

    const sideTree = renderCard(source, sessionSender(SESSION_SIDE, 'Design Helper', { bot: true }))
    expect(avatarProps(sideTree).avatar).toEqual(uxAvatar)

    const dupTree = renderCard(source, sessionSender(SESSION_SIDE, 'Helper', { bot: true }))
    expect(agentIcons(dupTree)).toHaveLength(0)
    expect(avatarProps(dupTree).avatar).toEqual({ kind: 'text', text: 'H' })
  })

  it('uses carried avatar for cross-host and teammate bots without matching same-host bots', () => {
    const hostKey = 'paired-peer\nlocal'
    publishBots(hostKey, [makeBot('local', 'Reviewer', 'mascot:G1')])
    const source = makeSource(hostKey)
    const peer = (address: string, extra: Partial<AgentMessageSender>): AgentMessageSender => ({
      party: { address, terminalHandle: null, orcaSessionId: null },
      name: 'Reviewer',
      agent: 'claude',
      bot: true,
      ...extra
    })
    const crossHost = renderCard(
      source,
      peer('bot:reviewer on Build Mac', {
        host: 'Build Mac',
        botHostId: 'i1',
        botId: 'r1',
        botAvatar: 'mascot:A1'
      })
    )
    const teammate = renderCard(
      source,
      peer('bot:reviewer on Mate', { teammate: true, host: 'Mate' })
    )
    const omittedIdsPeer = renderCard(source, peer('peer-reviewer', {}))
    expect(avatarProps(crossHost).avatar).toEqual({ kind: 'mascot', id: 'A1' })
    expect(avatarProps(teammate).avatar).toEqual({ kind: 'text', text: 'R' })
    expect(avatarProps(omittedIdsPeer).avatar).toEqual({ kind: 'text', text: 'R' })
    expect(hostBotSubscribes).toBe(0)
  })

  it('keeps provider icon and registers 0 host-bot-store listeners for non-bot workers', () => {
    const hostKey = 'paired-worker\nlocal'
    const senderStore = createMobileAgentSenderStore()
    assoc(senderStore, hostKey, 'repo::/tmp/feature', SESSION_WORKER)
    const workerTree = renderCard(
      makeSource(hostKey, 'repo::/tmp/feature', senderStore),
      sessionSender(SESSION_WORKER, 'Feature worker', { agent: 'codex', relation: 'worker' })
    )
    expect(workerTree.root.findAllByProps({ testID: 'mock-bot-avatar' })).toHaveLength(0)
    expect(agentIcons(workerTree)[0]?.props.agentId).toBe('codex')
    expect(hostBotSubscribes).toBe(0)
  })

  it('skips re-renders on status ticks and unchanged refreshes, and updates on avatar edits', () => {
    const hostKey = 'paired-perf\nlocal'
    const bot = (avatar: string) =>
      makeBot('perf', 'Planner', avatar, { chatSessionId: SESSION_HOME })
    publishBots(hostKey, [bot('mascot:H1')])
    const tree = renderCard(
      makeSource(hostKey, folderWorkspaceKey('ws-perf')),
      sessionSender(SESSION_HOME, 'Planner', { bot: true })
    )
    expect(botAvatarRenders).toBe(1)
    act(() => {
      hostBotStore.publishHostBotStatuses(hostKey, new Map([['perf', 'working']]))
      hostBotStore.publishHostBotStatuses(hostKey, new Map([['perf', 'active']]))
    })
    expect(botAvatarRenders).toBe(1)
    act(() => publishBots(hostKey, [bot('mascot:H1')]))
    expect(botAvatarRenders).toBe(1)
    act(() => hostBotStore.publishHostBot(hostKey, bot('mascot:I1')))
    expect(botAvatarRenders).toBe(2)
    expect(avatarProps(tree).avatar).toEqual({ kind: 'mascot', id: 'I1' })
  })

  it('attaches host-bot subscription when sender associations arrive before bot listing', () => {
    const hostKey = 'paired-located\nlocal'
    const homeWorktree = folderWorkspaceKey('ws-located')
    const senderStore = createMobileAgentSenderStore()
    const tree = renderCard(
      makeSource(hostKey, homeWorktree, senderStore),
      sessionSender(SESSION_SIDE, 'Release Bot')
    )
    expect(agentIcons(tree)[0]?.props.agentId).toBe('claude')
    expect(hostBotSubscribes).toBe(0)
    act(() => assoc(senderStore, hostKey, homeWorktree, SESSION_SIDE))
    expect(hostBotSubscribes).toBe(1)
    expect(agentIcons(tree)[0]?.props.agentId).toBe('claude')
    act(() =>
      publishBots(hostKey, [
        makeBot('located', 'Release Bot', 'mascot:J1', { chatSessionId: SESSION_HOME })
      ])
    )
    expect(agentIcons(tree)).toHaveLength(0)
    expect(avatarProps(tree).avatar).toEqual({ kind: 'mascot', id: 'J1' })
  })

  it('carries hostKey on uploaded bot avatars when two hosts share a botId', () => {
    const hostA = 'paired-upload-a\nlocal'
    const hostB = 'paired-upload-b\nlocal'
    publishBots(hostA, [
      makeBot('shared-id', 'Alpha', 'upload:vA', { chatSessionId: SESSION_HOME })
    ])
    publishBots(hostB, [makeBot('shared-id', 'Beta', 'upload:vB', { chatSessionId: SESSION_SIDE })])
    const treeA = renderCard(makeSource(hostA), sessionSender(SESSION_HOME, 'Alpha', { bot: true }))
    const treeB = renderCard(makeSource(hostB), sessionSender(SESSION_SIDE, 'Beta', { bot: true }))
    expect(avatarProps(treeA).avatar).toEqual({
      kind: 'upload',
      hostKey: hostA,
      botId: 'shared-id',
      avatar: 'upload:vA',
      text: 'A'
    })
    expect(avatarProps(treeB).avatar).toEqual({
      kind: 'upload',
      hostKey: hostB,
      botId: 'shared-id',
      avatar: 'upload:vB',
      text: 'B'
    })
  })
})
