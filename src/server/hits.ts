/**
 * The hit breakdown as a SESSION PROJECTION over `model/selection`.
 *
 * The plugin already persists every tier it applies: `agent.model.select()`
 * appends a `model/selection` event, committed by the host on every draw, so
 * folding it is enough to keep the breakdown across a restart — no second,
 * plugin-owned record is needed. A projection is the supported way to observe
 * committed events: the framework owns the subscription and the replay on resume,
 * and `stateOf()` reads synchronously, which is what the step hot path needs.
 */

import type { SessionTierHits } from '../shared/types.ts'

export const PROJECTION_KEY = 'dshStochasticThinking'

export interface HitModelState {
  modelKey: string
  tiers: Record<string, number>
}

export interface HitState {
  models: HitModelState[]
}

export function emptyHitState(): HitState {
  return { models: [] }
}

/**
 * A unit uninterested in an event MUST return the same reference: the framework
 * compares with `Object.is` and does no downstream work when nothing changed.
 */
export function applyHitEvent(state: HitState, event: unknown): HitState {
  const typed = event as { type?: unknown; data?: unknown } | undefined
  if (typed?.type !== 'model/selection') return state
  const data = typed.data as { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
  const effort = data?.reasoningEffort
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
 * Project the checkpointed state onto the payload shape the UI reads.
 *
 * This folds the PROJECTION state (the replayed `model/selection` log), so the
 * counts are the durable ones. It is deliberately NOT `runtime.ts#hitsOfCounters`:
 * that one folds the live in-memory counters. The two answer different questions
 * and their model order differs on purpose (see the sort below): models in fold
 * order (first model seen first), tiers heaviest-first so the dominating tier
 * reads first.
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
