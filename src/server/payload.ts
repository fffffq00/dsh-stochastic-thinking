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
import type { LastDecision, LastDraw, StatePayload, StatsSnapshot, TierId } from '../shared/types.ts'
import type { StatsRecorder } from './log.ts'
import { modelKeyOf, type SessionStore } from './store.ts'
import type { ControllerDeps } from './controller.ts'

type StatePayloadDeps = Pick<
  ControllerDeps,
  'config' | 'sessions' | 'stats' | 'capabilities' | 'agentOf'
>

export async function buildStatePayload(deps: StatePayloadDeps, sessionId: string): Promise<StatePayload> {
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
  // Asked fresh: the panel must never be handed a tier the user just deleted.
  const offered = await capabilities.offered(current?.provider, current?.model)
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
    // Already concrete, saved values: activation writes a real tier, so the panel
    // can bind these straight to its selects without re-resolving against offered.
    firstTurnEffort: entry.firstTurnEffort,
    toolErrorEffort: entry.toolErrorEffort,
    pity: entry.pity,
    model: current?.model ?? null,
    provider: current?.provider ?? null,
    reasoningEffort: current?.reasoningEffort ?? null,
    offered: tiers,
    fallback: normalized?.fallback === true,
    tiers: rows,
    // The step just decided, folded from the store's last decision instead of a
    // per-conversation counter: the badge names the tier THIS step will run at.
    last: lastOf(sessions.lastDecision(), sessionId),
    stats: stats.snapshot(),
    lastDecision: sessions.lastDecision(),
  }
}

/** Assemble the draw statistics the `/stats` route serves. */
export function buildStatsPayload(stats: StatsRecorder, sessions: SessionStore): StatsSnapshot & { lastDecision: LastDecision | null } {
  return { ...stats.snapshot(), lastDecision: sessions.lastDecision() }
}

/**
 * The draw this conversation last made, or null when the store's last decision
 * belongs to another conversation (the store keeps ONE, plugin-wide).
 */
function lastOf(decision: LastDecision | null, sessionId: string): LastDraw | null {
  if (decision === null || decision.sessionId !== sessionId) return null
  return { effort: decision.effort, reason: decision.reason, roll: decision.roll }
}

/** The last decision and draw counters the stats card prints. */
export type { LastDecision }