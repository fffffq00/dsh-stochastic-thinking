/**
 * The payloads the browser reads: pure projections of what the controller already
 * holds, so nothing is cached and nothing is written.
 *
 * The dependencies are NOT redeclared here: this module takes `ControllerDeps`
 * itself, narrowed with `Pick` to the fields it really reads, so a dependency
 * added to the controller is available here without a second edit and the two
 * shapes can never drift apart.
 */

import { normalizeWeightsOver } from '../shared/math.ts'
import type { LastDecision, SessionTierHits, StatePayload, StatsSnapshot, TierId } from '../shared/types.ts'
import type { StatsRecorder } from './log.ts'
import { modelKeyOf, type SessionStore } from './store.ts'
import type { ControllerDeps } from './controller.ts'

type StatePayloadDeps = Pick<
  ControllerDeps,
  'config' | 'sessions' | 'stats' | 'capabilities' | 'agentOf' | 'hitsOfSession'
>

export function buildStatePayload(deps: StatePayloadDeps, sessionId: string): StatePayload {
  const { config, sessions, stats, capabilities } = deps
  const agent = deps.agentOf(sessionId)
  const current = (() => {
    try {
      return agent?.model?.current?.()
    } catch {
      return undefined
    }
  })()
  // The picker lists exactly what the model advertises; an unknown or missing
  // route therefore reports no tiers instead of inventing a fallback set.
  const offered = capabilities.offered(current?.provider, current?.model)
  const modelKey = modelKeyOf(current?.provider, current?.model)
  const entry = sessions.read(sessionId, modelKey, { offered })
  const normalized = offered === undefined ? undefined : normalizeWeightsOver(entry.weights, offered)
  const tiers: TierId[] = Array.isArray(offered) ? offered : []
  const rows = (normalized?.entries
    ?? tiers.map(tier => ({ tier, weight: Number(entry.weights[tier]) || 0, probability: 0 })))
    .map(row => ({
      tier: row.tier,
      weight: row.weight,
      probability: row.probability,
      percent: Math.round(row.probability * 1000) / 10,
    }))
  return {
    enabled: config.enabled,
    sessionId,
    modelKey,
    stochasticActive: entry.stochasticActive,
    overridden: entry.overridden,
    source: entry.source,
    weights: entry.weights,
    defaultWeights: {},
    firstTurnEffort: entry.firstTurnEffort,
    toolErrorEffort: entry.toolErrorEffort,
    model: current?.model ?? null,
    provider: current?.provider ?? null,
    reasoningEffort: current?.reasoningEffort ?? null,
    offered: tiers,
    fallback: normalized?.fallback === true,
    tiers: rows,
    last: entry.lastEffort === null
      ? null
      : { effort: entry.lastEffort, reason: entry.lastReason, roll: entry.lastRoll },
    draws: entry.draws,
    stats: stats.snapshot(),
    lastDecision: sessions.lastDecision(),
    // The projection is the durable source (it replays the log on resume); the
    // in-memory counters cover the window before it registers and a host with
    // no projection service.
    //
    // An EMPTY projection is not authoritative: it folds `model/selection`, and
    // that event is only appended when the drawn tier DIFFERS from the current
    // one. A table that keeps landing on the tier already in force therefore
    // draws constantly while the projection stays empty, so the counters answer
    // instead — otherwise a working session reads as "no draws yet".
    hits: preferHits(deps.hitsOfSession?.(sessionId, agent?.session), sessions.hits(sessionId)),
  }
}

/** The projection when it has any model, otherwise the in-memory counters. */
function preferHits(
  projected: SessionTierHits | undefined,
  counted: SessionTierHits,
): SessionTierHits {
  if (projected !== undefined && projected.models.length > 0) return projected
  return counted.models.length > 0 ? counted : projected ?? counted
}

/** Assemble the draw statistics the `/stats` route serves. */
export function buildStatsPayload(stats: StatsRecorder, sessions: SessionStore): StatsSnapshot & { lastDecision: LastDecision | null } {
  return { ...stats.snapshot(), lastDecision: sessions.lastDecision() }
}

/** The last decision and draw counters the stats card prints. */
export type { LastDecision }