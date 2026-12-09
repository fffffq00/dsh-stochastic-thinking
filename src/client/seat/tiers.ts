/**
 * The tier list the thinking-mode pane and the Stochastic panel render.
 *
 * The catalog (`reasoning.efforts[]`) is authoritative; the host's own `/state`
 * payload is the fallback, because the catalog is not always there yet. The pane
 * must NEVER show `Stochastic` by itself: a model that advertises
 * `minimal/low/high/max` has to list all four, since picking one is what turns
 * sampling off and pins the tier.
 */

import type { Translate } from '../display.ts'
import type { StatePayload } from '../../shared/types.ts'
import type { CatalogEffort, CatalogReasoning } from './types.ts'

export interface TierChoice {
  /** Adapter-owned effort id. */
  id: string
  name: string
}

export function tierNameOf(t: Translate, id: string): string {
  const key = `field.thinkEffort.${id}`
  const text = t(key)
  return text === key || text === '' ? id : text
}

/** One row per tier in advertised order; empty when nothing is known at all. */
export function tierChoicesOf(
  t: Translate,
  reasoning: CatalogReasoning | undefined,
  data: StatePayload | null | undefined,
): TierChoice[] {
  const catalog: CatalogEffort[] = reasoning?.efforts ?? []
  if (catalog.length > 0) {
    return catalog.map((effort) => ({
      id: effort.id,
      name: effort.name !== '' ? effort.name : tierNameOf(t, effort.id),
    }))
  }
  const offered = Array.isArray(data?.offered) ? data.offered : []
  if (offered.length > 0) {
    return offered.map((id) => ({ id, name: tierNameOf(t, id) }))
  }
  // Nothing advertised anywhere: the host's own weighted tiers are the last
  // resort, and an empty list would hide the whole control.
  const rows = Array.isArray(data?.tiers) ? data.tiers : []
  return rows.map((row) => ({ id: row.tier, name: tierNameOf(t, row.tier) }))
}

/** The choice matching the effective effort, when it is one of them. */
export function choiceOf(choices: readonly TierChoice[], effort: string | undefined): TierChoice | undefined {
  if (effort === undefined) return undefined
  return choices.find((choice) => choice.id === effort)
}
