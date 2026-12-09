/**
 * The tier list the thinking-mode pane and the Stochastic panel render.
 *
 * The authoritative source is the catalog: the selected model's
 * `reasoning.efforts[]`, exactly what the shipped selector reads. The catalog is
 * not always there yet (a session created a moment ago, a provider whose catalog
 * failed), so the host's own `/state` payload is the fallback — it carries the
 * tiers that route really advertises (`offered`), which keeps the menu complete
 * instead of collapsing to `Stochastic` alone.
 *
 * The pane must NEVER show `Stochastic` by itself: a model that advertises
 * `minimal/low/high/max` has to list all four, because picking one is what turns
 * sampling off and pins the tier.
 */

import type { Translate } from '../display.ts'
import type { StatePayload } from '../../shared/types.ts'
import type { CatalogEffort, CatalogReasoning } from './types.ts'

/** One tier row of the thinking-mode pane. */
export interface TierChoice {
  /** Adapter-owned effort id. */
  id: string
  /** Display name, localized when the catalog does not spell one. */
  name: string
}

/**
 * Localized name of an effort id the catalog did not name.
 * @param t - the bound translate.
 * @param id - effort id.
 * @returns the label, falling back to the raw id.
 */
export function tierNameOf(t: Translate, id: string): string {
  const key = `field.thinkEffort.${id}`
  const text = t(key)
  return text === key || text === '' ? id : text
}

/**
 * The tiers this session can pick, in advertised order.
 * @param t - the bound translate.
 * @param reasoning - the selected model's catalog reasoning, when known.
 * @param data - the last host payload (its `offered` list is the fallback).
 * @returns one row per tier; empty when nothing is known at all.
 */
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

/**
 * The tier the session currently uses, when it is one of the choices.
 * @param choices - the advertised tiers.
 * @param effort - the effective effort id.
 * @returns the matching choice, or undefined.
 */
export function choiceOf(choices: readonly TierChoice[], effort: string | undefined): TierChoice | undefined {
  if (effort === undefined) return undefined
  return choices.find((choice) => choice.id === effort)
}
