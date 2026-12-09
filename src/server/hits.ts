/**
 * The hit breakdown as a SESSION PROJECTION over `model/selection`.
 *
 * The plugin already persists every tier it applies: it writes the selection
 * through `agent.model.select()`, which appends a `model/selection` event. That
 * event is committed by the host on every draw, so folding it is enough to keep
 * the breakdown across a restart — no second, plugin-owned record is needed.
 *
 * A projection is the supported way to observe committed events: the framework
 * owns the subscription and the replay on resume, and `stateOf()` reads
 * synchronously, which is what the step hot path needs.
 */

import type { SessionTierHits } from '../shared/types.ts'

/** The projection key this unit owns. */
export const PROJECTION_KEY = 'dshStochasticThinking'

/** One model's counters, as checkpointed. */
export interface HitModelState {
  modelKey: string
  /** Tier id -> how many steps ran at it. */
  tiers: Record<string, number>
}

/** The whole projection state for one session. */
export interface HitState {
  models: HitModelState[]
}

/** The state of a session that never sampled. */
export function emptyHitState(): HitState {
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
export function applyHitEvent(state: HitState, event: unknown): HitState {
  const typed = event as { type?: unknown; data?: unknown } | undefined
  if (typed?.type !== 'model/selection') return state
  const data = typed.data as { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
  const effort = data?.reasoningEffort
  // A selection with no effort sends the adapter default; it is not a tier hit.
  if (typeof effort !== 'string' || effort === '') return state
  const modelKey = `${typeof data?.provider === 'string' ? data.provider : ''}/${typeof data?.model === 'string' ? data.model : ''}`
  const index = state.models.findIndex((model) => model.modelKey === modelKey)
  const tiers = { ...(state.models[index]?.tiers ?? {}) }
  tiers[effort] = (tiers[effort] ?? 0) + 1
  const models = state.models.slice()
  if (index >= 0) models[index] = { modelKey, tiers }
  else models.push({ modelKey, tiers })
  return { models }
}

/**
 * Project the state onto the payload shape the UI reads.
 * @param sessionId - the conversation.
 * @param state - the projection state.
 * @returns the breakdown, tiers heaviest-first.
 */
export function hitsOf(sessionId: string, state: HitState | undefined): SessionTierHits {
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

/** Validate a checkpointed state before it seeds a fold. */
export const hitStateSchema = {
  parse(raw: unknown): HitState {
    const models = (raw as { models?: unknown } | undefined)?.models
    if (!Array.isArray(models)) return emptyHitState()
    const parsed: HitModelState[] = []
    for (const entry of models) {
      const model = entry as Partial<HitModelState> | undefined
      if (typeof model?.modelKey !== 'string' || model.modelKey === '') continue
      const tiers: Record<string, number> = {}
      for (const [tier, count] of Object.entries(model.tiers ?? {})) {
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) tiers[tier] = count
      }
      if (Object.keys(tiers).length > 0) parsed.push({ modelKey: model.modelKey, tiers })
    }
    return { models: parsed }
  },
}
