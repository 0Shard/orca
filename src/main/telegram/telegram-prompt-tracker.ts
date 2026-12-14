// Deduplicates live Telegram prompt posts by (externalId, promptId) and handles in-flight retirements.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { TelegramConversationTarget } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  postTelegramPrompt,
  retireTelegramPrompt,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'

export class TelegramPromptTracker {
  private readonly inFlight = new Map<string, { answered?: { answeredWith?: string } }>()

  constructor(private readonly prompts: Map<string, PendingTelegramPrompt>) {}

  clearBot(id?: string): void {
    if (!id) {
      this.inFlight.clear()
      return
    }
    const prefix = `telegram:${id}:`
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key)
      }
    }
  }

  async postOnce(
    client: TelegramBotApiClient,
    target: TelegramConversationTarget,
    externalId: string,
    prompt: ConnectorPrompt
  ): Promise<void> {
    const promptKey = `${externalId}\0${prompt.promptId}`
    const alreadyOpen =
      this.inFlight.has(promptKey) ||
      [...this.prompts.values()].some(
        (entry) => entry.externalId === externalId && entry.promptId === prompt.promptId
      )
    if (alreadyOpen) {
      return
    }
    const state: { answered?: { answeredWith?: string } } = {}
    this.inFlight.set(promptKey, state)
    try {
      const posted = await postTelegramPrompt(client, target, externalId, prompt)
      if (!posted) {
        return
      }
      this.prompts.set(posted.token, posted.entry)
      if (state.answered) {
        await retireTelegramPrompt(client, this.prompts, {
          externalId,
          promptId: prompt.promptId,
          answeredWith: state.answered.answeredWith
        })
      }
    } finally {
      if (this.inFlight.get(promptKey) === state) {
        this.inFlight.delete(promptKey)
      }
    }
  }

  async retire(
    client: TelegramBotApiClient,
    answered: { externalId: string; promptId: string; answeredWith?: string }
  ): Promise<void> {
    const state = this.inFlight.get(`${answered.externalId}\0${answered.promptId}`)
    if (state) {
      state.answered = { answeredWith: answered.answeredWith }
    }
    await retireTelegramPrompt(client, this.prompts, answered)
  }
}
