/**
 * Pure probability math: no I/O, no clock, random source injected for
 * deterministic tests. Shared by server (drawing) and browser (preview).
 */

import type { EffortWeights, NormalizedWeights, TierId, WeightEntry } from './types.ts'

export type Random = () => number

/**
 * An explicit `0` is preserved: it is how a user says "never draw this tier", and
 * dropping it would turn that statement back into "no opinion".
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

/** The adapter's list is ordered least first; an empty list has no least tier. */
export function leastTier(tiers: ReadonlyArray<TierId>): TierId | undefined {
  return tiers[0]
}

/**
 * Two rules, in order:
 *  1. **No opinion** — the table is empty, or none of its keys name an advertised
 *     tier: every tier gets the same weight. This is what makes one config work
 *     across adapters that spell their tiers differently.
 *  2. **Configured** — at least one advertised tier carries a weight: used exactly
 *     as written, including an explicit `0`; unknown tiers are ignored.
 *
 * Only when every advertised weight is 0 does the least tier take 100%, which
 * keeps a table that disables everything from producing no decision at all.
 */
export function normalizeWeightsOver(weights: unknown, offered: ReadonlyArray<TierId> | undefined): NormalizedWeights {
  const tiers = Array.isArray(offered) ? offered.filter((id): id is TierId => typeof id === 'string') : []
  if (tiers.length === 0) return { entries: [], total: 0, fallback: false, even: false }
  const table = (weights !== null && typeof weights === 'object' ? weights : {}) as Record<string, unknown>
  const has = (tier: TierId): boolean => Object.prototype.hasOwnProperty.call(table, tier)
  // Rule 1: the table was written for another tier vocabulary, so it carries no
  // opinion here.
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
    // All disabled: keep the least tier so a step still has a real effort.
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

/** An empty session table means "unset": fall back to the configured defaults. */
export function effectiveWeights(sessionWeights: unknown, defaults: unknown): EffortWeights {
  const own = normalizeWeights(sessionWeights)
  if (Object.keys(own).length > 0) return own
  return normalizeWeights(defaults)
}

/** `entries` is the output of {@link normalizeWeightsOver}. */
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
