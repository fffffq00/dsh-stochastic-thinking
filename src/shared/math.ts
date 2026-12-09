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
 * Sanitize a weight table: every non-negative number kept, everything else dropped.
 *
 * An explicit `0` is preserved: it is how a user says "never draw this tier", and
 * dropping it would turn that statement back into "no opinion".
 * @param raw - a candidate weight map.
 * @returns a fresh, JSON-safe weight map.
 */
export function normalizeWeights(raw: unknown): EffortWeights {
  const out: EffortWeights = {}
  if (raw === null || typeof raw !== 'object') return out
  for (const [key, candidate] of Object.entries(raw as Record<string, unknown>)) {
    const weight = Number(candidate)
    if (Number.isFinite(weight) && weight >= 0) out[key] = weight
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
 * Two rules, in order:
 *  1. **No opinion** — the table is empty, or none of its keys name a tier this
 *     model advertises. Every advertised tier then gets the same weight, so a
 *     `none/medium/high` model draws 1/3 each and a
 *     `minimal/low/high/max` model 1/4 each. This is what makes one config work
 *     across models whose adapters spell their tiers differently.
 *  2. **Configured** — at least one advertised tier carries a weight. The table is
 *     used exactly as written, including an explicit `0` (never draw this tier).
 *     Tiers the model does not advertise are ignored.
 *
 * Only when every advertised weight is 0 does the least tier take 100%, which
 * keeps a table that disables everything from producing no decision at all.
 * @param weights - configured (or sanitized) weight map.
 * @param offered - effort ids the model advertises, least first.
 * @returns per-tier probabilities summing to 1, in `offered` order.
 */
export function normalizeWeightsOver(weights: unknown, offered: ReadonlyArray<TierId> | undefined): NormalizedWeights {
  const tiers = Array.isArray(offered) ? offered.filter((id): id is TierId => typeof id === 'string') : []
  if (tiers.length === 0) return { entries: [], total: 0, fallback: false, even: false }
  const table = (weights !== null && typeof weights === 'object' ? weights : {}) as Record<string, unknown>
  const has = (tier: TierId): boolean => Object.prototype.hasOwnProperty.call(table, tier)
  // Rule 1: no key of this table names a tier the model advertises — the table
  // was written for a different tier vocabulary, so it carries no opinion here.
  if (!tiers.some(has)) {
    return {
      entries: tiers.map((tier) => ({ tier, weight: 1, probability: 1 / tiers.length })),
      total: tiers.length,
      fallback: false,
      even: true,
    }
  }
  // Rule 2: the table speaks this model's vocabulary; honor it verbatim.
  const entries = tiers.map((tier): WeightEntry => {
    const weight = Number(table[tier])
    return { tier, weight: has(tier) && Number.isFinite(weight) && weight >= 0 ? weight : 0, probability: 0 }
  })
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0)
  if (total <= 0) {
    // Every advertised tier was explicitly disabled: keep the least tier so a
    // step still has a real effort to run at.
    const least = leastTier(tiers)
    return {
      entries: entries.map(entry => ({ ...entry, probability: entry.tier === least ? 1 : 0 })),
      total: 0,
      fallback: true,
      even: false,
    }
  }
  return {
    entries: entries.map(entry => ({ ...entry, probability: entry.weight / total })),
    total,
    fallback: false,
    even: false,
  }
}

/**
 * The weight table a session should actually sample with.
 *
 * A session that has never configured weights (an empty table) samples with the
 * configured defaults; everything else is used as written.
 * @param sessionWeights - the session's own table.
 * @param defaults - the configured default table.
 * @returns the table to hand to {@link normalizeWeightsOver}.
 */
export function effectiveWeights(sessionWeights: unknown, defaults: unknown): EffortWeights {
  const own = normalizeWeights(sessionWeights)
  if (Object.keys(own).length > 0) return own
  return normalizeWeights(defaults)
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
