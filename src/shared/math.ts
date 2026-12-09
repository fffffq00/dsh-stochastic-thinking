/**
 * Pure probability math of dsh-stochastic-thinking: weight tables, their
 * normalization over the tiers a model offers, and one weighted draw.
 *
 * Zero external dependencies, no I/O, no clock: every function here is a pure
 * function of its arguments, and the random source is always passed in so the
 * tests can be deterministic. Both the server (drawing a step's effort) and
 * the browser (previewing a slider drag) import this same module.
 */

import type { EffortWeights, NormalizedWeights, TierId, WeightEntry } from './types.ts'

/** A uniform [0, 1) source. */
export type Random = () => number

/**
 * Sanitize a weight table: every positive number kept, everything else dropped.
 * @param raw - a candidate weight map.
 * @returns a fresh, JSON-safe weight map.
 */
export function normalizeWeights(raw: unknown): EffortWeights {
  const out: EffortWeights = {}
  if (raw === null || typeof raw !== 'object') return out
  for (const [key, candidate] of Object.entries(raw as Record<string, unknown>)) {
    const weight = Number(candidate)
    if (Number.isFinite(weight) && weight > 0) out[key] = weight
  }
  return out
}

/**
 * The least-effort tier of a list.
 *
 * The adapter's list is ordered least first, so this is simply its first entry;
 * an empty list has no least tier.
 * @param tiers - effort ids, least first.
 * @returns the least tier, or undefined for an empty list.
 */
export function leastTier(tiers: ReadonlyArray<TierId>): TierId | undefined {
  return tiers[0]
}

/**
 * Normalize a weight table over the tiers a model actually offers.
 *
 * Tiers the model does not advertise are ignored; advertised tiers without a
 * configured weight keep weight 0. A table whose every relevant weight is 0
 * falls back to the least tier at 100%, which keeps a misconfigured table from
 * silently producing no decision at all.
 * @param weights - configured (or sanitized) weight map.
 * @param offered - effort ids the model advertises, least first.
 * @returns per-tier probabilities summing to 1, in `offered` order.
 */
export function normalizeWeightsOver(weights: unknown, offered: ReadonlyArray<TierId> | undefined): NormalizedWeights {
  const tiers = Array.isArray(offered) ? offered.filter((id): id is TierId => typeof id === 'string') : []
  if (tiers.length === 0) return { entries: [], total: 0, fallback: false }
  const table = (weights !== null && typeof weights === 'object' ? weights : {}) as Record<string, unknown>
  const entries = tiers.map((tier): WeightEntry => {
    const weight = Number(table[tier])
    return { tier, weight: Number.isFinite(weight) && weight > 0 ? weight : 0, probability: 0 }
  })
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0)
  if (total <= 0) {
    const least = leastTier(tiers)
    return {
      entries: entries.map(entry => ({ ...entry, probability: entry.tier === least ? 1 : 0 })),
      total: 0,
      fallback: true,
    }
  }
  return {
    entries: entries.map(entry => ({ ...entry, probability: entry.weight / total })),
    total,
    fallback: false,
  }
}

/**
 * Draw one tier from a normalized weight table.
 * @param entries - output of {@link normalizeWeightsOver}.
 * @param random - uniform [0,1) source; injectable so tests are deterministic.
 * @returns the drawn tier, the draw that selected it, and that tier's share.
 */
export function drawWeighted(
  entries: ReadonlyArray<WeightEntry> | undefined,
  random: Random = Math.random,
): { tier: TierId | undefined; roll: number; probability: number } {
  const roll = random()
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) return { tier: undefined, roll, probability: 0 }
  let cumulative = 0
  for (const entry of list) {
    cumulative += entry.probability
    if (roll < cumulative) return { tier: entry.tier, roll, probability: entry.probability }
  }
  // Floating-point slack at the tail: the last weighted tier owns the rest.
  const last = [...list].reverse().find(entry => entry.probability > 0) ?? list[list.length - 1]!
  return { tier: last.tier, roll, probability: last.probability }
}
