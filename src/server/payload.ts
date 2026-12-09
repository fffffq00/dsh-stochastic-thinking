/**
 * The payloads the browser reads.
 *
 * Both are assembled here, from the parts the controller already holds, because
 * a payload is a pure projection of them: nothing is cached, nothing is written,
 * and calling one twice in a row answers the same state. Keeping the projection
 * out of `controller.ts` leaves that file with the draw and nothing else. The
 * parts a payload reads are declared here as the narrowest shape that suffices,
 * so this module never has to reach into the controller's own deps type.
 */

import { normalizeWeightsOver } from '../shared/math.ts'
import type { LastDecision, SessionTierHits, StatePayload, StatsSnapshot, TierId } from '../shared/types.ts'
import type { CapabilityTable } from './effort.ts'
import type { PluginConfig } from './config.ts'
import type { StatsRecorder } from './log.ts'
import { modelKeyOf, type SessionStore } from './store.ts'
import type { LiveAgent } from './controller.ts'

/** The pieces of the mounted fiber a state payload is read from. */
interface StatePayloadDeps {
  config: PluginConfig
  sessions: SessionStore
  stats: StatsRecorder
  capabilities: CapabilityTable
  /** Look up the live agent driving a session. */
  agentOf(sessionId: string): LiveAgent | undefined
  /**
   * The per-model hit breakdown, folded from the session log by a projection.
   *
   * Reading the log is the only way the counts survive a restart: memory dies
   * with the process. Returns undefined while the projection is not registered
   * yet, in which case the in-memory counters answer.
   */
  hitsOfSession?(sessionId: string, session: unknown): SessionTierHits | undefined
}

/**
 * Assemble the live state payload of one session.
 * @param deps - the mounted fiber's parts.
 * @param sessionId - the conversation to describe.
 * @returns the payload the composer panel reads.
 */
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
    hits: deps.hitsOfSession?.(sessionId, agent?.session) ?? sessions.hits(sessionId),
  }
}

/**
 * Assemble the draw statistics the `/stats` route serves.
 * @param stats - the running draw counters.
 * @param sessions - the session store, for the last decision applied anywhere.
 * @returns the snapshot, with the last decision folded in.
 */
export function buildStatsPayload(stats: StatsRecorder, sessions: SessionStore): StatsSnapshot & { lastDecision: LastDecision | null } {
  return { ...stats.snapshot(), lastDecision: sessions.lastDecision() }
}

/** The last decision and draw counters the stats card prints. */
export type { LastDecision }
