/**
 * Display logic of the browser half. The panel never trusts the shape of what the
 * host answers: payloads are narrowed here so a partial payload renders instead
 * of throwing inside a slot.
 */

import { normalizeWeightsOver } from '../shared/math.ts'
import { DEFAULT_WEIGHTS, type EffortWeights, type PityRule, type SessionTierHits, type StatePayload, type TierId, type TierRow } from '../shared/types.ts'

// Re-exported so the existing `./display.ts` import paths keep working; the
// vocabulary itself is defined once in `./catalog.ts`.
export { modelNameOf, modelReasoningOf, reasoningOf } from './catalog.ts'
export type { CatalogEffort, CatalogEntry, CatalogModel, CatalogReasoning } from './catalog.ts'

export type Translate = (key: string, params?: Record<string, unknown>) => string

/** Last-resort text lookup: the namespace key itself. */
export const identityText: Translate = (key) => key

interface DisplayRow {
  tier: TierId
  label: string
  weight: number
  percent: number
}

function offeredOf(data: StatePayload): TierId[] {
  if (Array.isArray(data.offered) && data.offered.length > 0) return data.offered
  return Array.isArray(data.tiers) ? data.tiers.map((row) => row.tier) : []
}

/**
 * A route that advertises no tier yields no rows, so the panel says so instead
 * of showing invented sliders.
 */
export function tiersOf(data: StatePayload | null | undefined, efforts: ReadonlyArray<TierId> | undefined): DisplayRow[] {
  const ids = Array.isArray(efforts) && efforts.length > 0
    ? efforts
    : Array.isArray(data?.tiers) ? data.tiers.map((row: TierRow) => row.tier) : []
  if (ids.length === 0) return []
  // The server already resolved the profile (session → model → init), so this is
  // just the projection onto the tiers this model advertises.
  return normalizeWeightsOver(data?.weights, ids).entries.map((entry) => ({
    tier: entry.tier,
    label: entry.tier,
    weight: entry.weight,
    percent: Math.round(entry.probability * 1000) / 10,
  }))
}

export interface StatePatch {
  stochasticActive?: boolean
  weights?: EffortWeights
  /** The tier a first step runs at. */
  firstTurnEffort?: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort?: TierId
  /** Replaced whole, never merged: the panel always sends every field. */
  pity?: PityRule
  reset?: boolean
}

/** Local stand-in for the host's answer, so a dragged slider moves at once. */
export function previewPatch(data: StatePayload, patch: StatePatch): StatePayload {
  const next = { ...data }
  if (typeof patch.stochasticActive === 'boolean') next.stochasticActive = patch.stochasticActive
  if (typeof patch.firstTurnEffort === 'string') next.firstTurnEffort = patch.firstTurnEffort
  if (typeof patch.toolErrorEffort === 'string') next.toolErrorEffort = patch.toolErrorEffort
  if (patch.pity !== undefined) next.pity = { ...patch.pity }
  const weights = patch.reset === true
    ? { ...DEFAULT_WEIGHTS }
    : patch.weights !== undefined
      ? { ...patch.weights }
      : undefined
  if (weights === undefined) return next
  next.weights = weights
  const offered = offeredOf(data)
  if (offered.length === 0) return next
  next.tiers = normalizeWeightsOver(weights, offered).entries.map((entry) => ({
    tier: entry.tier,
    weight: entry.weight,
    probability: entry.probability,
    percent: Math.round(entry.probability * 1000) / 10,
  }))
  return next
}

/** Whole-percent text of a 0..1 ratio, e.g. `10%`; `?` when not a number. */
export function pct(value: unknown): string {
  const number = Number(value)
  if (!Number.isFinite(number)) return '?'
  return `${Math.round(number * 100)}%`
}

/** One-decimal text of an already-scaled 0..100 share, e.g. `12.5%`; en dash when not a number. */
export function percentLabel(percent: unknown): string {
  const number = Number(percent)
  if (!Number.isFinite(number)) return '\u2013'
  return `${Math.round(number * 10) / 10}%`
}

/** Locale label of one draw reason (`sample` / `first-step` / `tool-error` / `pity`). */
export function reasonLabel(t: Translate, reason: string | null | undefined): string {
  if (reason === 'first-step') return t('reason.first-step')
  if (reason === 'tool-error') return t('reason.tool-error')
  if (reason === 'pity') return t('reason.pity')
  return t('reason.sample')
}

/**
 * Text of the composer dock badge, e.g. `🎲 This step: high (10%) · sampled`.
 *
 * The badge always names BOTH facts the draw produced: the tier that was hit and
 * why it was hit (a forced first step / a forced tool error / a forced streak
 * guard / a plain sample).
 */
export function dockText(t: Translate, data: StatePayload | null | undefined): string {
  if (!data) return t('dock.idle')
  const last = data.last
  if (!last) return `\u{1F3B2} ${t('st.last')}: ${t('st.noDraw')}`
  const tier = last.effort ?? '?'
  const reason = reasonLabel(t, last.reason)
  // A forced step has no sampled share to print; only a plain draw does.
  if (last.reason === 'first-step' || last.reason === 'tool-error' || last.reason === 'pity') {
    return `\u{1F3B2} ${t('st.last')}: ${tier} \u00B7 ${reason}`
  }
  const row = Array.isArray(data.tiers) ? data.tiers.find((entry) => entry.tier === tier) : undefined
  const share = row ? ` (${percentLabel(row.percent)})` : ''
  return `\u{1F3B2} ${t('st.last')}: ${tier}${share} \u00B7 ${reason}`
}

interface TierHitGroup {
  modelKey: string
  /** The model id alone, without the provider prefix. */
  label: string
  rows: Array<{ tier: string; count: number }>
}

/**
 * Project the hit breakdown into the rows the popover prints: one group per
 * model that recorded a hit, its tiers heaviest-first, so a conversation that
 * only ran on one model yields exactly one group.
 *
 * That model order is whatever the server chose: the durable projection folds
 * the log in first-seen order, while the in-memory fallback reports most
 * recently used first. The popover does not depend on which, so it never
 * re-sorts them.
 */
export function tierHitRows(hits: SessionTierHits | null | undefined): TierHitGroup[] {
  return (hits?.models ?? [])
    .map((model) => ({
      modelKey: model.modelKey,
      // `provider/model` — the popover names the model, not the provider route.
      label: model.modelKey.includes('/') ? model.modelKey.slice(model.modelKey.indexOf('/') + 1) : model.modelKey,
      rows: Object.entries(model.tiers ?? {})
        .map(([tier, count]) => ({ tier, count }))
        .sort((left, right) => right.count - left.count || left.tier.localeCompare(right.tier)),
    }))
    .filter((group) => group.rows.length > 0)
}
