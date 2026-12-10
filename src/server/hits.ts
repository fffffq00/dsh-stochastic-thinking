/**
 * The hit breakdown as a SESSION PROJECTION over `model/selection` + `step/start`.
 *
 * The plugin already persists every tier it puts in force: `agent.model.select()`
 * appends a `model/selection` event, committed by the host, and a projection is
 * the supported way to observe committed events — the framework owns the
 * subscription and the replay on resume, and `stateOf()` reads synchronously,
 * which is what the step hot path needs. No second, plugin-owned record is needed.
 *
 * A selection is NOT a draw, so it must not be counted:
 * - the host appends nothing when the tier does not change, so one selection can
 *   cover many steps of the same tier;
 * - clicking a tier without sending a message appends a selection and runs zero
 *   steps.
 *
 * So the selection only moves a cursor, and the step itself is the unit that
 * counts: one `step/start` under the cursor's tier is one hit.
 */

import type { SessionTierHits } from '../shared/types.ts'

export const PROJECTION_KEY = 'dshStochasticThinking'

/** The tier in force for the next step, as the last committed selection left it. */
export interface HitCursor {
  /** `provider/model` */
  modelKey: string
  /** The tier in force; null when the selection named no effort. */
  effort: string | null
}

export interface HitModelState {
  modelKey: string
  tiers: Record<string, number>
}

export interface HitState {
  models: HitModelState[]
  cursor: HitCursor | null
}

/**
 * The wire value the client reads. `cursor` stays host-side on purpose: it is the
 * selection the NEXT step will run at, not a count, and the UI only renders counts.
 */
export interface HitModelView {
  modelKey: string
  tiers: Record<string, number>
}

export interface HitView {
  models: HitModelView[]
}

export function emptyHitState(): HitState {
  return { models: [], cursor: null }
}

/**
 * A unit uninterested in an event MUST return the same reference: the framework
 * compares with `Object.is` and does no downstream work when nothing changed.
 */
export function applyHitEvent(state: HitState, event: unknown): HitState {
  const typed = event as { type?: unknown; data?: unknown } | undefined

  if (typed?.type === 'model/selection') {
    const data = typed.data as { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
    const effort = data?.reasoningEffort
    // A selection names the tier the NEXT step runs at, so it is recorded but
    // never counted. `effort` must be null when the event names none: carrying the
    // previous model's tier over to a model that may not even advertise it would
    // credit the wrong tier. The models array is shared, not copied — nothing in
    // it changed.
    return {
      models: state.models,
      cursor: {
        modelKey: `${typeof data?.provider === 'string' ? data.provider : ''}/${typeof data?.model === 'string' ? data.model : ''}`,
        effort: typeof effort === 'string' && effort !== '' ? effort : null,
      },
    }
  }

  if (typed?.type !== 'step/start') return state

  // `?? null` also covers a checkpoint written before the cursor existed.
  const cursor = state.cursor ?? null
  // No tier in force means nothing to credit: a step under an unknown tier is not
  // a hit, and returning the old reference keeps this branch free.
  if (cursor === null || cursor.effort === null || cursor.effort === '') return state

  const index = state.models.findIndex((model) => model.modelKey === cursor.modelKey)
  const tiers = { ...(state.models[index]?.tiers ?? {}) }
  tiers[cursor.effort] = (tiers[cursor.effort] ?? 0) + 1
  const models = state.models.slice()
  if (index >= 0) models[index] = { modelKey: cursor.modelKey, tiers }
  else models.push({ modelKey: cursor.modelKey, tiers })
  return { models, cursor }
}

/**
 * One view object per `models` array reference.
 *
 * The host's live drive compares the last two `view` results with `Object.is` and
 * publishes on any difference, so a fresh object per call would push a no-op
 * update for every `model/selection` — the very events that only move the cursor.
 * A WeakMap keyed by the array is per-fold-unit by construction (two Sessions can
 * never share an array) and leaks nothing: the entry dies with the array.
 */
const viewCache = new WeakMap<HitModelState[], HitView>()

function view(state: HitState): HitView {
  const cached = viewCache.get(state.models)
  if (cached !== undefined) return cached
  const next: HitView = { models: state.models.map((model) => ({ modelKey: model.modelKey, tiers: model.tiers })) }
  viewCache.set(state.models, next)
  return next
}

/** The wire shape, validated with the same rules as the checkpoint's `models`. */
export const hitViewSchema = {
  parse(raw: unknown): HitView {
    const source = raw as { models?: unknown } | undefined
    return { models: parseModels(source?.models) }
  },
}

/**
 * Project the checkpointed state onto the payload shape the UI reads.
 *
 * This folds the PROJECTION state (the replayed log), so the counts are the
 * durable ones. It is deliberately NOT `runtime.ts#hitsOfCounters`: that one folds
 * the live in-memory counters. The two answer different questions and their model
 * order differs on purpose (see the sort below): models in fold order (first model
 * seen first), tiers heaviest-first so the dominating tier reads first.
 */
export function hitsOfProjection(sessionId: string, state: HitState | undefined): SessionTierHits {
  return {
    sessionId,
    models: (state?.models ?? []).map((model) => ({
      modelKey: model.modelKey,
      tiers: Object.fromEntries(
        Object.entries(model.tiers).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])),
      ),
      draws: Object.values(model.tiers).reduce((sum, count) => sum + count, 0),
    })),
  }
}

export const hitStateSchema = {
  parse(raw: unknown): HitState {
    const source = raw as { models?: unknown; cursor?: unknown } | undefined
    return { models: parseModels(source?.models), cursor: parseCursor(source?.cursor) }
  },
}

/**
 * The one place a model list is validated: a checkpoint and a wire value must
 * agree, or a count could survive the fold and vanish on the way to the client.
 * An entry with no usable tier is dropped rather than kept empty — an empty row
 * would render as a model that never drew.
 */
function parseModels(raw: unknown): HitModelState[] {
  if (!Array.isArray(raw)) return []
  const parsed: HitModelState[] = []
  for (const entry of raw) {
    const model = entry as Partial<HitModelState> | undefined
    if (typeof model?.modelKey !== 'string' || model.modelKey === '') continue
    const tiers: Record<string, number> = {}
    for (const [tier, count] of Object.entries(model.tiers ?? {})) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) tiers[tier] = count
    }
    if (Object.keys(tiers).length > 0) parsed.push({ modelKey: model.modelKey, tiers })
  }
  return parsed
}

/**
 * The unit shape this plugin registers.
 *
 * Local on purpose: the host's `ProjectionDefinition` resolves `wire` to `never`
 * for a key outside its `SessionProjectionMap`, so importing that type would only
 * push the assertion onto every member. Declaring the shape here keeps the object
 * checked, and the single assertion at the registration site covers the rest.
 */
interface HitProjectionDefinition {
  key: string
  stateSchema: { parse(raw: unknown): HitState }
  init(): HitState
  apply(state: HitState, event: unknown): HitState
  stateVersion: number
  wire: {
    viewSchema: { parse(raw: unknown): HitView }
    view(state: HitState): HitView
    summary: boolean
  }
}

/**
 * The whole unit, so assembly in `index.ts` stays assembly.
 *
 * Declared after the schemas it references: these are `const` bindings, so a
 * definition hoisted above them would hit the temporal dead zone at import time.
 */
export const hitProjection: HitProjectionDefinition = {
  key: PROJECTION_KEY,
  stateSchema: hitStateSchema,
  init: emptyHitState,
  apply: applyHitEvent,
  stateVersion: 2,
  wire: {
    viewSchema: hitViewSchema,
    view,
    // Counts belong to the composer dock, not to the session list summary.
    summary: false,
  },
}

/**
 * A checkpoint is untrusted input, and a half-valid cursor would credit a step to
 * a model or tier it never ran on. A junk `effort` collapses to null — the safe
 * reading, since null only means "do not count" — while a junk cursor is dropped
 * entirely.
 */
function parseCursor(raw: unknown): HitCursor | null {
  if (typeof raw !== 'object' || raw === null) return null
  const cursor = raw as { modelKey?: unknown; effort?: unknown }
  if (typeof cursor.modelKey !== 'string') return null
  return {
    modelKey: cursor.modelKey,
    effort: typeof cursor.effort === 'string' ? cursor.effort : null,
  }
}
