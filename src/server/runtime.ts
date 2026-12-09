/**
 * The runtime counters of a conversation: what it last drew, how many draws it
 * made, and which tier each of them landed on.
 *
 * These live outside the model nodes on purpose. A draw is NOT a preference: it
 * must never be persisted, never create a conversation override, and never be
 * written out by the next configuration change. So the counters are held in
 * memory only and keyed by conversation, while the profiles — the user's actual
 * decisions — stay in the store's model nodes.
 */

import type {
  DrawRecord,
  SessionEntry,
  SessionTierHits,
} from '../shared/types.ts'

/** Untouched conversations remembered only for their draw counters. */
export interface RuntimeState {
  lastEffort: SessionEntry['lastEffort']
  lastReason: SessionEntry['lastReason']
  lastRoll: SessionEntry['lastRoll']
  draws: number
  /**
   * `modelKey → tier → hits`, plus the model order (most recently used first).
   *
   * Keyed by model because tier vocabularies differ between models: merging them
   * would report tiers the current model cannot even offer.
   */
  hits: Map<string, Map<string, number>>
  /** Model keys in the order they were last used, newest first. */
  order: string[]
}

/**
 * A detached copy of one conversation's counters, ready to be patched.
 *
 * The maps are copied because `countDraw` mutates what it is given, and the live
 * state must only change once `patch()` has decided to store the copy.
 * @param previous - the current counters, when the conversation already drew.
 * @returns a fresh object, so a mutation never reaches the live counters.
 */
export function emptyCounters(previous?: RuntimeState): RuntimeState {
  return previous === undefined
    ? { lastEffort: null, lastReason: null, lastRoll: null, draws: 0, hits: new Map(), order: [] }
    : { ...previous, hits: new Map(previous.hits), order: [...previous.order] }
}

/**
 * Count one draw on a conversation's counters.
 * @param counters - the conversation's copy, mutated in place.
 * @param modelKey - the `provider/model` the step ran on.
 * @param record - the decision that was just applied.
 */
export function countDraw(counters: RuntimeState, modelKey: string, record: DrawRecord): void {
  counters.draws += 1
  counters.lastEffort = record.effort ?? null
  counters.lastReason = record.reason ?? null
  counters.lastRoll = typeof record.roll === 'number' ? record.roll : null
  // Count which tier this step really ran at, under the model it ran on.
  const tier = typeof record.effort === 'string' ? record.effort : null
  if (tier !== null && modelKey !== '') {
    const perTier = new Map(counters.hits.get(modelKey) ?? [])
    perTier.set(tier, (perTier.get(tier) ?? 0) + 1)
    counters.hits.set(modelKey, perTier)
    counters.order = [modelKey, ...counters.order.filter((entry) => entry !== modelKey)]
  }
}

/**
 * Which tier one conversation actually landed on, per model, most recently used
 * first.
 * @param sessionId - the conversation.
 * @param counters - its counters, when it ever drew.
 * @returns the breakdown, empty when the conversation never sampled.
 */
export function hitsOf(sessionId: string, counters: RuntimeState | undefined): SessionTierHits {
  if (counters === undefined) return { sessionId, models: [] }
  return {
    sessionId,
    // Most recently used first, so a popover can show the current model on
    // top and stop there when the conversation only ever used one.
    models: counters.order.map((modelKey) => {
      const tiers = counters.hits.get(modelKey) ?? new Map<string, number>()
      return {
        modelKey,
        tiers: Object.fromEntries(tiers),
        draws: [...tiers.values()].reduce((sum, count) => sum + count, 0),
      }
    }),
  }
}
