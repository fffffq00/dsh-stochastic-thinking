/**
 * The hit breakdown as a SESSION PROJECTION.
 *
 * DSH's own statistics survive a restart because they are a pure fold over the
 * committed session log (`dsh-session-stats`), not because anything is saved
 * separately. This module registers the same kind of unit: `apply()` folds one
 * committed draw record into the running breakdown, and the framework owns the
 * subscription, the per-session watermark and the replay on resume.
 *
 * Reading through a projection is the supported path. The synchronous log readers
 * (`snapshotEvents`, `eventAt`, `ownEvents`) are deprecated with "new calls are
 * prohibited", and the live `log` field is private — a projection is the only
 * supported way to observe committed events.
 *
 * The state is a plain JSON object on purpose: the framework checkpoints it, so a
 * resumed session does not have to replay the whole log to know the breakdown.
 */

import type { SessionTierHits } from '../shared/types.ts'
import { RECORD_TYPE, drawOf } from './draw-log.ts'

/** The projection key this unit owns. */
export const PROJECTION_KEY = 'dshStochasticThinking'

/** One model's counters, as persisted. */
export interface ProjectionModelState {
  modelKey: string
  /** Tier id → how many steps ran at it. */
  tiers: Record<string, number>
  /** Draws attributed to this model. */
  draws: number
  /** The last draw's timestamp, which orders models most-recent-first. */
  lastAt: number
}

/** The whole projection state for one session. */
export interface HitProjectionState {
  models: ProjectionModelState[]
}

/** The empty state. */
export function emptyHitState(): HitProjectionState {
  return { models: [] }
}

/**
 * Fold one committed event into the breakdown.
 *
 * A unit uninterested in an event MUST return the same reference: the framework
 * compares with `Object.is` and does no downstream work when nothing changed.
 * @param state - the breakdown covering every prior event.
 * @param event - the next committed session event.
 * @returns the next breakdown, or the same reference when the event is not ours.
 */
export function applyHitEvent(state: HitProjectionState, event: unknown): HitProjectionState {
  const typed = event as { type?: unknown; data?: unknown; time?: unknown } | undefined
  if (typed?.type !== RECORD_TYPE) return state
  const draw = drawOf(typed.data)
  if (draw === undefined) return state
  const at = draw.at > 0 ? draw.at : typeof typed.time === 'number' ? typed.time : 0

  const models = state.models.slice()
  const index = models.findIndex((model) => model.modelKey === draw.modelKey)
  const previous = index >= 0 ? models[index] : undefined
  const tiers = { ...(previous?.tiers ?? {}) }
  if (draw.effort !== null) tiers[draw.effort] = (tiers[draw.effort] ?? 0) + 1
  const next: ProjectionModelState = {
    modelKey: draw.modelKey,
    tiers,
    draws: (previous?.draws ?? 0) + 1,
    lastAt: Math.max(previous?.lastAt ?? 0, at),
  }
  if (index >= 0) models[index] = next
  else models.push(next)
  // Most recently used first, so the popover leads with the model in use.
  models.sort((left, right) => right.lastAt - left.lastAt)
  return { models }
}

/**
 * Project the state onto the payload shape the UI reads.
 * @param sessionId - the conversation.
 * @param state - the projection state.
 * @returns the breakdown, tiers heaviest-first.
 */
export function hitsOf(sessionId: string, state: HitProjectionState | undefined): SessionTierHits {
  const models = (state?.models ?? [])
    .map((model) => ({
      modelKey: model.modelKey,
      tiers: Object.fromEntries(
        Object.entries(model.tiers ?? {}).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])),
      ),
      draws: model.draws,
    }))
    .filter((model) => model.draws > 0)
  return { sessionId, models }
}

/**
 * Validate a persisted breakdown before it seeds a fold.
 *
 * A checkpoint was written by whatever build ran then, so the owner validates
 * rather than trusting it. Anything unusable degrades to "no history", which is
 * the same state a session that never sampled has.
 * @param raw - the persisted value.
 * @returns a usable breakdown.
 */
export function parseHitState(raw: unknown): HitProjectionState {
  const models = (raw as { models?: unknown } | undefined)?.models
  if (!Array.isArray(models)) return emptyHitState()
  const parsed: ProjectionModelState[] = []
  for (const entry of models) {
    const model = entry as Partial<ProjectionModelState> | undefined
    if (model === null || typeof model !== 'object') continue
    if (typeof model.modelKey !== 'string' || model.modelKey === '') continue
    const tiers: Record<string, number> = {}
    for (const [tier, count] of Object.entries(model.tiers ?? {})) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) tiers[tier] = count
    }
    const draws = Object.values(tiers).reduce((sum, count) => sum + count, 0)
    if (draws === 0) continue
    parsed.push({
      modelKey: model.modelKey,
      tiers,
      draws,
      lastAt: typeof model.lastAt === 'number' && Number.isFinite(model.lastAt) ? model.lastAt : 0,
    })
  }
  parsed.sort((left, right) => right.lastAt - left.lastAt)
  return { models: parsed }
}

/** The projection state schema, in the shape `stateSchema.parse()` expects. */
export const hitStateSchema = {
  parse: parseHitState,
  safeParse(value: unknown): { success: true; data: HitProjectionState } {
    return { success: true, data: parseHitState(value) }
  },
}
