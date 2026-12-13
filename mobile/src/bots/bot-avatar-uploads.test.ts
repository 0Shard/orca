import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { noteListedBots, useBotAvatarUpload } from './bot-avatar-uploads'

// Over half the undrawn budget each, so two undrawn pictures can't both stay.
const PNG = 'A'.repeat(5 * 1024 * 1024)
const PICTURE = `data:image/png;base64,${PNG}`

describe('bot avatar uploads', () => {
  it('keeps drawn pictures and reads an undrawn one again once it was dropped past the budget', async () => {
    const client = createFakeRpcClient()
    const shown = new Map<string, string | null>()
    function Avatar({ botId }: { botId: string }) {
      shown.set(botId, useBotAvatarUpload(botId, `upload:${botId}`, 'host-1'))
      return null
    }
    const settle = () => act(async () => {})
    const answerNext = async () => {
      await settle()
      client.requests.at(-1)?.resolve({ id: 'r', ok: true, result: { png: PNG } })
      await settle()
    }
    const reads = () =>
      ['a', 'b', 'c'].map(
        (botId) =>
          client.requests.filter(
            (request) => JSON.stringify(request.args[1]) === JSON.stringify({ botId })
          ).length
      )
    let renderer!: ReactTestRenderer
    // A new generation remounts every avatar in one commit.
    const draw = async (ids: string[], generation = 0) => {
      act(() =>
        renderer.update(
          createElement(
            'View',
            null,
            ids.map((id) => createElement(Avatar, { key: `${generation}:${id}`, botId: id }))
          )
        )
      )
      await settle()
    }
    noteListedBots(
      client,
      'host-1',
      ['a', 'b', 'c'].map((id) => ({ id, avatar: `upload:${id}` }))
    )
    act(() => {
      renderer = create(createElement('View'))
    })

    await draw(['a', 'b'])
    await answerNext()
    await answerNext()
    await draw(['b'])
    await draw(['b', 'c'])
    await answerNext()
    await draw(['b'])
    await draw(['a', 'b', 'c'])
    expect(shown.get('b')).toBe(PICTURE)
    expect(shown.get('c')).toBe(PICTURE)
    expect(reads()).toEqual([2, 1, 1])

    await answerNext()
    await draw(['a', 'b', 'c'], 1)
    expect([shown.get('a'), shown.get('b'), shown.get('c')]).toEqual([PICTURE, PICTURE, PICTURE])
    expect(reads()).toEqual([2, 1, 1])
    act(() => renderer.unmount())
  })

  it.each([
    ['host A listed first', ['A', 'B'] as const],
    ['host B listed first', ['B', 'A'] as const]
  ])('isolates twin botIds across two hosts with different uploads (%s)', async (_label, order) => {
    const clientA = createFakeRpcClient()
    const clientB = createFakeRpcClient()
    const hostA = `host-twin-a-${order.join('')}\nlocal`
    const hostB = `host-twin-b-${order.join('')}\nlocal`
    const botId = `twin-${order.join('')}`
    const pngA = 'AAAA'
    const pngB = 'BBBB'
    const shown = new Map<string, string | null>()
    function Avatar({ hostKey, avatar }: { hostKey: string; avatar: string }) {
      shown.set(hostKey, useBotAvatarUpload(botId, avatar, hostKey))
      return null
    }
    const settle = () => act(async () => {})
    const list = (which: 'A' | 'B') => {
      if (which === 'A') {
        noteListedBots(clientA, hostA, [{ id: botId, avatar: 'upload:same-v1' }])
      } else {
        noteListedBots(clientB, hostB, [{ id: botId, avatar: 'upload:same-v1' }])
      }
    }

    // Mount before either host lists to also verify waiting reads stay host-scoped.
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(
          'View',
          null,
          createElement(Avatar, { key: 'a', hostKey: hostA, avatar: 'upload:same-v1' }),
          createElement(Avatar, { key: 'b', hostKey: hostB, avatar: 'upload:same-v1' })
        )
      )
    })
    await settle()
    expect(clientA.requests).toHaveLength(0)
    expect(clientB.requests).toHaveLength(0)

    list(order[0])
    await settle()
    // Only the first listed host should have been queried so far.
    const firstClient = order[0] === 'A' ? clientA : clientB
    const secondClient = order[1] === 'A' ? clientA : clientB
    expect(firstClient.requests).toHaveLength(1)
    expect(secondClient.requests).toHaveLength(0)
    firstClient.requests[0]?.resolve({
      id: 'r1',
      ok: true,
      result: { png: order[0] === 'A' ? pngA : pngB }
    })
    await settle()
    expect(shown.get(hostA)).toBe(order[0] === 'A' ? `data:image/png;base64,${pngA}` : null)
    expect(shown.get(hostB)).toBe(order[0] === 'B' ? `data:image/png;base64,${pngB}` : null)

    list(order[1])
    await settle()
    expect(secondClient.requests).toHaveLength(1)
    secondClient.requests[0]?.resolve({
      id: 'r2',
      ok: true,
      result: { png: order[1] === 'A' ? pngA : pngB }
    })
    await settle()
    expect(shown.get(hostA)).toBe(`data:image/png;base64,${pngA}`)
    expect(shown.get(hostB)).toBe(`data:image/png;base64,${pngB}`)
    expect(clientA.requests).toHaveLength(1)
    expect(clientB.requests).toHaveLength(1)
    act(() => renderer.unmount())

    // Also verify when both hosts list before either avatar mounts (last listing must not win).
    const preClientA = createFakeRpcClient()
    const preClientB = createFakeRpcClient()
    const preBotId = `twin-prelisted-${order.join('')}`
    const preHostA = `host-pre-a-${order.join('')}\nlocal`
    const preHostB = `host-pre-b-${order.join('')}\nlocal`
    const preShown = new Map<string, string | null>()
    function PreAvatar({ hostKey, avatar }: { hostKey: string; avatar: string }) {
      preShown.set(hostKey, useBotAvatarUpload(preBotId, avatar, hostKey))
      return null
    }
    for (const which of order) {
      if (which === 'A') {
        noteListedBots(preClientA, preHostA, [{ id: preBotId, avatar: 'upload:vA' }])
      } else {
        noteListedBots(preClientB, preHostB, [{ id: preBotId, avatar: 'upload:vB' }])
      }
    }
    let preRenderer!: ReactTestRenderer
    act(() => {
      preRenderer = create(
        createElement(
          'View',
          null,
          createElement(PreAvatar, { key: 'a', hostKey: preHostA, avatar: 'upload:vA' }),
          createElement(PreAvatar, { key: 'b', hostKey: preHostB, avatar: 'upload:vB' })
        )
      )
    })
    await settle()
    expect(preClientA.requests).toHaveLength(1)
    preClientA.requests[0]?.resolve({ id: 'ra', ok: true, result: { png: pngA } })
    await settle()
    expect(preClientB.requests).toHaveLength(1)
    preClientB.requests[0]?.resolve({ id: 'rb', ok: true, result: { png: pngB } })
    await settle()
    expect(preShown.get(preHostA)).toBe(`data:image/png;base64,${pngA}`)
    expect(preShown.get(preHostB)).toBe(`data:image/png;base64,${pngB}`)
    act(() => preRenderer.unmount())
  })

  it('fails closed to null when hostKey is absent even after host A warms and host B lists a twin botId', async () => {
    const clientA = createFakeRpcClient()
    const clientB = createFakeRpcClient()
    const hostA = 'host-fail-closed-a\nlocal'
    const hostB = 'host-fail-closed-b\nlocal'
    const botId = 'twin-fail-closed'
    const pngA = 'AAAA_FC'
    const pngB = 'BBBB_FC'
    const shown = new Map<string, string | null>()
    function Avatar({ id, hostKey }: { id: string; hostKey?: string }) {
      shown.set(id, useBotAvatarUpload(botId, 'upload:v1', hostKey))
      return null
    }
    const settle = () => act(async () => {})

    // Host A lists first; start an in-flight read for Host A alongside an unscoped caller.
    noteListedBots(clientA, hostA, [{ id: botId, avatar: 'upload:v1' }])
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(
          'View',
          null,
          createElement(Avatar, { key: 'a', id: 'a', hostKey: hostA }),
          createElement(Avatar, { key: 'unscoped', id: 'unscoped' })
        )
      )
    })
    await settle()
    expect(clientA.requests).toHaveLength(1)
    expect(shown.get('unscoped')).toBeNull()

    // While Host A's read is still in flight, Host B lists the twin botId and mounts explicitly.
    noteListedBots(clientB, hostB, [{ id: botId, avatar: 'upload:v1' }])
    act(() => {
      renderer.update(
        createElement(
          'View',
          null,
          createElement(Avatar, { key: 'a', id: 'a', hostKey: hostA }),
          createElement(Avatar, { key: 'unscoped', id: 'unscoped' }),
          createElement(Avatar, { key: 'b', id: 'b', hostKey: hostB })
        )
      )
    })
    await settle()
    // Resolve Host A's in-flight read first; unscoped must remain null and Host B must not see Host A's pixels.
    clientA.requests[0]?.resolve({ id: 'ra', ok: true, result: { png: pngA } })
    await settle()
    expect(shown.get('a')).toBe(`data:image/png;base64,${pngA}`)
    expect(shown.get('unscoped')).toBeNull()
    expect(shown.get('b')).toBeNull()

    // Resolve Host B's read; Host B renders its own pixels while unscoped still fails closed to null.
    expect(clientB.requests).toHaveLength(1)
    clientB.requests[0]?.resolve({ id: 'rb', ok: true, result: { png: pngB } })
    await settle()
    expect(shown.get('b')).toBe(`data:image/png;base64,${pngB}`)
    expect(shown.get('unscoped')).toBeNull()
    expect(clientA.requests).toHaveLength(1)
    expect(clientB.requests).toHaveLength(1)
    act(() => renderer.unmount())
  })
})
