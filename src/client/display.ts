/**
 * Display logic of the browser half: payload narrowing, the weight preview, and
 * the pure formatting of percentages, reason labels and the dock text.
 *
 * The panel never trusts the shape of what the host answers, so catalog entries,
 * weight tables and state payloads are narrowed here and a partial payload
 * renders as something meaningful instead of throwing inside a slot.
 */

import { normalizeWeightsOver } from '../shared/math.ts'
import { DEFAULT_WEIGHTS, type EffortWeights, type SessionTierHits, type StatePayload, type TierId, type TierRow } from '../shared/types.ts'

/** A locale lookup bound to the plugin namespace. */
export type Translate = (key: string, params?: Record<string, unknown>) => string

/** Last-resort text lookup: the namespace key itself. */
export const identityText: Translate = (key) => key

/** One reasoning effort as `ModelCatalogModel.reasoning.efforts[]` spells it. */
export interface CatalogEffort {
  id: TierId
  name: string
}

/** `ModelCatalogModel.reasoning`, normalized. */
export interface CatalogReasoning {
  efforts: CatalogEffort[]
  defaultEffort?: TierId
}

/** The part of a catalog model this plugin prints. */
export interface CatalogModel {
  id?: string
  name?: string
  reasoning?: { efforts?: ReadonlyArray<{ id?: string; name?: string }>; defaultEffort?: string }
}

/** Tier rows of one payload, ready for the panel. */
export interface DisplayRow {
  tier: TierId
  label: string
  weight: number
  percent: number
}

/**
 * Display name of one catalog model: `name`, falling back to `id`, so a row can
 * never render blank while the catalog loads.
 * @param model - catalog entry.
 * @returns the text to print.
 */
export function modelNameOf(model: CatalogModel | undefined): string {
  const name = typeof model?.name === 'string' ? model.name.trim() : ''
  if (name !== '') return name
  return typeof model?.id === 'string' ? model.id.trim() : ''
}

/**
 * Reasoning metadata of one catalog model.
 * @param model - catalog entry.
 * @returns `{ efforts, defaultEffort }`, or undefined when it advertises none.
 */
export function modelReasoningOf(model: CatalogModel | undefined): CatalogReasoning | undefined {
  const reasoning = model?.reasoning
  if (reasoning === null || typeof reasoning !== 'object') return undefined
  const efforts = Array.isArray(reasoning.efforts)
    ? reasoning.efforts
      .filter((effort): effort is { id: string; name?: string } => typeof effort?.id === 'string' && effort.id !== '')
      .map((effort) => ({
        id: effort.id,
        name: typeof effort.name === 'string' && effort.name !== '' ? effort.name : effort.id,
      }))
    : []
  if (efforts.length === 0) return undefined
  return {
    efforts,
    ...(typeof reasoning.defaultEffort === 'string' ? { defaultEffort: reasoning.defaultEffort } : {}),
  }
}

/**
 * The tiers a payload advertises, in display order.
 * @param data - last host payload.
 * @returns the tier ids, or an empty list when the route exposes none.
 */
function offeredOf(data: StatePayload): TierId[] {
  if (Array.isArray(data.offered) && data.offered.length > 0) return data.offered
  return Array.isArray(data.tiers) ? data.tiers.map((row) => row.tier) : []
}

/**
 * Tier rows over the tiers a model advertises; a route that advertises nothing
 * yields no rows, so the panel says so instead of showing invented sliders.
 * @param data - last host payload.
 * @param efforts - advertised effort ids, least first.
 * @returns display rows mirroring the panel.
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

/** A patch a slot may send to the state endpoint. */
export interface StatePatch {
  stochasticActive?: boolean
  weights?: EffortWeights
  /** The tier a first step runs at. */
  firstTurnEffort?: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort?: TierId
  reset?: boolean
}

/**
 * Local stand-in for the host's answer, so a dragged slider moves at once.
 * @param data - last host payload.
 * @param patch - what the user just changed.
 * @returns the payload the host is expected to echo back.
 */
export function previewPatch(data: StatePayload, patch: StatePatch): StatePayload {
  const next = { ...data }
  if (typeof patch.stochasticActive === 'boolean') next.stochasticActive = patch.stochasticActive
  if (typeof patch.firstTurnEffort === 'string') next.firstTurnEffort = patch.firstTurnEffort
  if (typeof patch.toolErrorEffort === 'string') next.toolErrorEffort = patch.toolErrorEffort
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

/**
 * Whole-percent text of a ratio.
 * @param value - a 0..1 ratio.
 * @returns e.g. `10%`, or `?` when the value is not a number.
 */
export function pct(value: unknown): string {
  const number = Number(value)
  if (!Number.isFinite(number)) return '?'
  return `${Math.round(number * 100)}%`
}

/**
 * One-decimal percent text of an already-scaled share.
 * @param percent - a 0..100 share.
 * @returns e.g. `10%` / `12.5%`, or an en dash when the value is not a number.
 */
export function percentLabel(percent: unknown): string {
  const number = Number(percent)
  if (!Number.isFinite(number)) return '\u2013'
  return `${Math.round(number * 10) / 10}%`
}

/**
 * Locale label of one draw reason.
 * @param t - the bound translate.
 * @param reason - `sample` / `first-step` / `tool-error`.
 * @returns the label.
 */
export function reasonLabel(t: Translate, reason: string | null | undefined): string {
  if (reason === 'first-step') return t('reason.first-step')
  if (reason === 'tool-error') return t('reason.tool-error')
  return t('reason.sample')
}

/**
 * Text of the composer dock badge for one payload.
 *
 * The badge always names BOTH facts the draw produced: the tier that was hit and
 * why it was hit (a forced first step / a forced tool error / a plain sample).
 * @param t - the bound translate.
 * @param data - last host payload.
 * @returns e.g. `🎲 This step: high (10%) · sampled`, or the idle text when no payload.
 */
export function dockText(t: Translate, data: StatePayload | null | undefined): string {
  if (!data) return t('dock.idle')
  const last = data.last
  if (!last) return `\u{1F3B2} ${t('st.last')}: ${t('st.noDraw')}`
  const tier = last.effort ?? '?'
  const reason = reasonLabel(t, last.reason)
  if (last.reason === 'first-step' || last.reason === 'tool-error') {
    return `\u{1F3B2} ${t('st.last')}: ${tier} \u00B7 ${reason}`
  }
  const row = Array.isArray(data.tiers) ? data.tiers.find((entry) => entry.tier === tier) : undefined
  const share = row ? ` (${percentLabel(row.percent)})` : ''
  return `\u{1F3B2} ${t('st.last')}: ${tier}${share} \u00B7 ${reason}`
}

/** One model's block in the hit breakdown. */
export interface TierHitGroup {
  modelKey: string
  /** The model id alone, without the provider prefix. */
  label: string
  rows: Array<{ tier: string; count: number }>
}

/**
 * Project the hit breakdown into the rows the popover prints.
 *
 * Models are kept in the order the server reports them (most recently used
 * first), and each model's tiers are listed heaviest-first so the tier that
 * dominates is read first. A conversation that only ever ran on one model
 * therefore yields exactly one group.
 * @param hits - the per-model breakdown from the payload.
 * @returns one group per model that actually recorded a hit.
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
