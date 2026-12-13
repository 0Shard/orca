import { useEffect, useSyncExternalStore } from 'react'
import { readHostMethodReply } from '../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botAvatarRead, type ListedBot } from './host-bots-operations'

// Pictures no screen draws, kept so a screen drawn again needn't read them over the link; least recently
// drawn go first past this many base64 characters (bytes, as Hermes stores them).
const UNDRAWN_PICTURES_BUDGET = 8 * 1024 * 1024

// The client and listing key per (hostKey, botId), so a drawn upload reads from that bot's own host.
const listedBy = new Map<string, { client: RpcClient; key: string }>()
// A drawn upload whose host has not listed it yet: read once it does.
const waiting = new Map<string, string>()
// Each (hostKey, botId)'s last picture and the upload versions already asked for; the host answers a bot's current
// picture whichever version asks, so an older version drawn in a room shows it too. Least recently drawn first.
const uploads = new Map<string, { uri: string | null; asked: Set<string> }>()
// How many mounted avatars draw each (hostKey, botId): a drawn picture is never dropped.
const drawn = new Map<string, number>()
const listeners = new Set<() => void>()
let trimQueued = false
let readsInTurn: Promise<void> = Promise.resolve()

function uploadScopeKey(hostKey: string, botId: string): string {
  return `${hostKey}\0${botId}`
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Notes which host listed these bots under `key`, its whole list; nothing is read until a screen draws one. */
export function noteListedBots(
  client: RpcClient,
  key: string,
  bots: readonly Pick<ListedBot, 'id' | 'avatar'>[]
): void {
  const listed = new Set(bots.map((bot) => uploadScopeKey(key, bot.id)))
  for (const [scopeKey, by] of listedBy) {
    // Gone from its host's list: nothing reads it there again. A wait stays, for a list that brings it back.
    if (by.key === key && !listed.has(scopeKey)) {
      listedBy.delete(scopeKey)
    }
  }
  for (const { id, avatar } of bots) {
    const scopeKey = uploadScopeKey(key, id)
    listedBy.set(scopeKey, { client, key })
    if (avatar && waiting.get(scopeKey) === avatar) {
      waiting.delete(scopeKey)
      readUpload(key, id, avatar)
    }
  }
}

/** Lets go of a removed paired host's clients, for its own bots and its servers'. Their pictures stay
 *  while drawn, as another paired host may relay the same server, and go under the budget after. */
export function forgetBotAvatarClients(pairedHostId: string): void {
  for (const [scopeKey, { key }] of listedBy) {
    if (key === pairedHostId || key.startsWith(`${pairedHostId}\n`)) {
      listedBy.delete(scopeKey)
    }
  }
}

// After the commit: a remount runs every cleanup before any mount, and must not drop what it draws again.
function dropUndrawnPastBudgetSoon(): void {
  if (!trimQueued) {
    trimQueued = true
    queueMicrotask(dropUndrawnPastBudget)
  }
}

function dropUndrawnPastBudget(): void {
  trimQueued = false
  let kept = 0
  for (const [scopeKey, upload] of uploads) {
    kept += drawn.has(scopeKey) ? 0 : (upload.uri?.length ?? 0)
  }
  for (const [scopeKey, upload] of uploads) {
    if (kept <= UNDRAWN_PICTURES_BUDGET) {
      return
    }
    if (!drawn.has(scopeKey) && upload.uri) {
      // With its versions, so the next draw reads it again.
      kept -= upload.uri.length
      uploads.delete(scopeKey)
    }
  }
}

function draw(scopeKey: string): () => void {
  drawn.set(scopeKey, (drawn.get(scopeKey) ?? 0) + 1)
  return () => {
    const count = (drawn.get(scopeKey) ?? 1) - 1
    if (count > 0) {
      drawn.set(scopeKey, count)
      return
    }
    drawn.delete(scopeKey)
    const upload = uploads.get(scopeKey)
    if (upload) {
      // Now the most recently drawn.
      uploads.delete(scopeKey)
      uploads.set(scopeKey, upload)
    }
    dropUndrawnPastBudgetSoon()
  }
}

function readUpload(hostKey: string, botId: string, avatar: string): void {
  const scopeKey = uploadScopeKey(hostKey, botId)
  const upload = uploads.get(scopeKey) ?? { uri: null, asked: new Set<string>() }
  if (upload.asked.has(avatar)) {
    return
  }
  const client = listedBy.get(scopeKey)?.client
  if (!client) {
    waiting.set(scopeKey, avatar)
    return
  }
  upload.asked.add(avatar)
  uploads.set(scopeKey, upload)
  // One read at a time: a long list must not pull every multi-MB picture over the link at once.
  readsInTurn = readsInTurn
    .then(() => botAvatarRead.request(client, { botId }))
    .then((reply) => readHostMethodReply(reply, botAvatarRead.interpret))
    .catch(() => null)
    .then((read) => {
      if (read?.kind !== 'answered') {
        // Asked again once the host lists the bot again.
        upload.asked.delete(avatar)
        if (uploads.get(scopeKey) === upload) {
          waiting.set(scopeKey, avatar)
        }
        return
      }
      upload.uri = read.value.png ? `data:image/png;base64,${read.value.png}` : null
      // Its avatar may have gone while it was read.
      dropUndrawnPastBudgetSoon()
      listeners.forEach((listener) => listener())
    })
}

/** The bot's uploaded picture for `(hostKey, botId)`, read once per upload when first drawn; fails closed to null without `hostKey`. */
export function useBotAvatarUpload(
  botId: string | null,
  avatar: string | null,
  hostKey?: string | null
): string | null {
  const scopeKey = botId && avatar && hostKey ? uploadScopeKey(hostKey, botId) : null
  // Apart from the read, so a new upload version never lets go of the picture it replaces.
  useEffect(() => (scopeKey ? draw(scopeKey) : undefined), [scopeKey])
  useEffect(() => {
    if (hostKey && botId && avatar) {
      readUpload(hostKey, botId, avatar)
    }
  }, [hostKey, botId, avatar])
  const read = () => (scopeKey ? (uploads.get(scopeKey)?.uri ?? null) : null)
  return useSyncExternalStore(subscribe, read, read)
}
