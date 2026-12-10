/**
 * The step controller: draw one decision per model step and write it into the
 * durable model selection.
 *
 * `dsh-agent-loop` reads `agent.model.current()` at the START of its private
 * `preStep()` and only afterwards dispatches the `agent/pre-step` waterfall, so a
 * selection written from `agent/pre-step` belongs to the NEXT step. The two
 * moments that precede that read are used instead (see `hooks.ts`).
 */

import { LOG_PREFIX, resolvePityFrom, type LastDecision, type StatePayload, type StatsSnapshot, type TierId } from '../shared/types.ts'
import { manualEffortOf, noteSelection, noteStreak, resetStreak, stateOf, streakOf } from './session-state.ts'
import type { CapabilityTable } from './effort.ts'
import { resolveEffort } from './effort.ts'
import type { PluginConfig } from './config.ts'
import { formatDecision, type Sink, type StatsRecorder } from './log.ts'
import { applySelection, decideWeighted } from './sampler.ts'
import { modelKeyOf, type SessionStore } from './store.ts'
import { buildStatePayload, buildStatsPayload } from './payload.ts'
import { parseStatePatch } from './patch.ts'
import type { SessionIdFields } from '../shared/ids.ts'
import { agentSessionIdOf } from '../shared/ids.ts'

export interface LiveAgent extends SessionIdFields {
  model?: {
    current?: () => { provider?: string; model?: string; reasoningEffort?: string } | undefined
    select?: (selection: { provider?: string; model?: string; reasoningEffort: TierId }) => void
  }
}

/** The client reads slot props instead — a different contract, so each side keeps its own reader. */
export const sessionIdOf = agentSessionIdOf

/** The ONE dependency shape of the server half: `payload.ts` narrows it with `Pick`. */
export interface ControllerDeps {
  config: PluginConfig
  sessions: SessionStore
  stats: StatsRecorder
  capabilities: CapabilityTable
  log: Sink
  agentOf(sessionId: string): LiveAgent | undefined
  /** Write-through hook; omitted by tests and hosts without a home directory. */
  persist?(sessionId: string, modelKey: string): void
}

export interface StepController {
  decideAndApply(agent: LiveAgent | undefined, firstStep: boolean): Promise<void>
  adoptModelSwitch(sessionId: string, modelKey: string): Promise<void>
  statePayload(sessionId: string): Promise<StatePayload>
  statsPayload(sessionId: string): StatsSnapshot
  applyStatePatch(sessionId: string, body: unknown): Promise<StatePayload>
}

export function createController(deps: ControllerDeps): StepController {
  const { config, sessions, stats, capabilities } = deps

  const modelKeyOfAgent = (agent: LiveAgent | undefined): string => modelKeyOf(
    agent?.model?.current?.()?.provider,
    agent?.model?.current?.()?.model,
  )

  const decideAndApply = async (agent: LiveAgent | undefined, firstStep: boolean): Promise<void> => {
    if (!config.enabled || agent === undefined || agent === null) return
    const current = agent.model?.current?.()
    if (current === undefined) return

    const sessionId = sessionIdOf(agent)
    const modelKey = modelKeyOf(current.provider, current.model)
    // Awaited: the tier list must describe the configuration in force right now,
    // because this very step is about to be drawn against it.
    const offered = await capabilities.offered(current.provider, current.model)
    const mode = sessions.mode(sessionId, modelKey, { offered })
    // A session that is not sampling keeps whatever the user selected.
    if (!mode.stochasticActive) return
    if (offered === undefined || offered.length === 0) {
      deps.log(`${LOG_PREFIX} no advertised reasoning effort for ${current.provider}/${current.model} — leaving the selection untouched`)
      return
    }
    // Remember what the loop just read, so a later `model/selection` can tell a
    // route switch apart from a real hand-picked tier.
    noteSelection(agent, current)
    // `undefined` means "not resolved yet" and `[]` means "no selectable effort":
    // in both cases the step runs with the selection it already has, because a
    // step with no rewrite is correct and an unsupported effort fails the turn.
    // The failure flag informs exactly one step, so it is read before the clear.
    const state = stateOf(agent)
    const toolError = state.toolError
    state.toolError = false

    const decision = decideWeighted(mode, offered, { firstStep, toolError }, Math.random, streakOf(agent))
    // A step may be LOWERED below the hand-picked tier, but never raised above it.
    const manual = manualEffortOf(agent)
    const wanted = manual !== undefined && decision.think && !decision.forced ? manual : decision.effort
    const applied = resolveEffort(wanted, offered)
    // Count the run against the tier that ACTUALLY ran, not the one that was
    // wanted: a hand-picked ceiling or an unsupported tier can lower the step, and
    // a streak of tiers the model never used would fire the guard at random.
    // A pity step resets the run — the forced tier is what just ran, not the
    // watched one, so the count starts over from the next step.
    if (decision.reason === 'pity') {
      resetStreak(agent)
    } else {
      const watched = resolvePityFrom(mode.pity.fromEffort, offered)
      noteStreak(agent, applied !== undefined && applied === watched ? streakOf(agent) + 1 : 0)
    }

    stats.record(decision)
    // "Use it or lose it": a draw refreshes the recency of the model node and of
    // this conversation's record, so the size limits evict what is genuinely idle.
    sessions.touch(sessionId, modelKey)
    sessions.remember({
      mode: 'stochastic',
      sessionId,
      think: decision.think,
      reason: decision.reason,
      roll: decision.roll,
      effort: applied ?? null,
      sampled: decision.sampled ?? null,
      probability: typeof decision.probability === 'number' ? decision.probability : null,
    })
    deps.log(formatDecision(decision, applied))
    applySelection(agent, current, applied, (message) => {
      deps.log(`${LOG_PREFIX} could not apply effort ${applied}: ${message}`)
    })
    // Read the selection back so the log states what the NEXT step will really
    // send: a write that did not land is visible here, not only in the model.
    const confirmed = (() => {
      try {
        return agent.model?.current?.()?.reasoningEffort
      } catch {
        return undefined
      }
    })()
    if (confirmed !== undefined && applied !== undefined && confirmed !== applied) {
      deps.log(`${LOG_PREFIX} selection is ${confirmed}, not ${applied}: the draw did not stick`)
    }
  }

  /**
   * Take over a model switch in a conversation that is sampling.
   *
   * The host re-derives the tier from the new model when the route changes, so the
   * arriving tier is that model's default, not a user choice — it must never be
   * read as a hand pick. Sampling therefore draws for the new model immediately,
   * making "keep the tier, switch the model" behave like the reverse.
   *
   * A brand-new model has no capability entry and `offered()` is a synchronous
   * cache read, so the adapter must be asked here: without it the draw is skipped
   * and the host's default tier stays.
   */
  const adoptModelSwitch = async (sessionId: string, modelKey: string): Promise<void> => {
    if (!config.enabled) return
    const agent = deps.agentOf(sessionId)
    if (agent === undefined || agent === null) return
    const current = agent.model?.current?.()
    if (current === undefined) return
    const offered = await capabilities.offered(current.provider, current.model)
    const mode = sessions.mode(sessionId, modelKey, { offered })
    if (!mode.stochasticActive) return
    if (offered === undefined || offered.length === 0) {
      deps.log(`${LOG_PREFIX} no advertised reasoning effort for ${modelKey} — leaving the selection untouched`)
      return
    }
    // The host may have moved on while the adapter was being asked.
    const still = agent.model?.current?.()
    if (still === undefined || modelKeyOf(still.provider, still.model) !== modelKey) return
    // The run was counted in the OLD model's tier vocabulary, so it cannot carry
    // over: a `low` on one model is not the same tier on the next.
    resetStreak(agent)
    const decision = decideWeighted(mode, offered, { firstStep: false, toolError: false }, Math.random, streakOf(agent))
    const applied = resolveEffort(decision.effort, offered)
    // The adoption draw is a real step, so it starts the new run like any other.
    const watched = resolvePityFrom(mode.pity.fromEffort, offered)
    noteStreak(agent, applied !== undefined && applied === watched ? 1 : 0)
    sessions.patch(sessionId, modelKey, {
      // Persist the initialized profile the moment the model is adopted.
      weights: mode.weights,
      firstTurnEffort: mode.firstTurnEffort,
      toolErrorEffort: mode.toolErrorEffort,
      pity: mode.pity,
      record: { effort: applied ?? null, reason: decision.reason, roll: decision.roll },
    })
    // The switch may have generated a fresh concrete profile; write it through.
    deps.persist?.(sessionId, modelKey)
    sessions.touch(sessionId, modelKey)
    // The adoption is a draw like any other, so the badge must name it.
    sessions.remember({
      mode: 'stochastic',
      sessionId,
      think: decision.think,
      reason: decision.reason,
      roll: decision.roll,
      effort: applied ?? null,
      sampled: decision.sampled ?? null,
      probability: typeof decision.probability === 'number' ? decision.probability : null,
    })
    deps.log(`${LOG_PREFIX} adopted model switch to ${modelKey}: ${decision.reason} -> ${applied ?? 'off'}`)
    applySelection(agent, current, applied, (message) => {
      deps.log(`${LOG_PREFIX} could not apply effort ${applied} after a model switch: ${message}`)
    })
  }

  return {
    decideAndApply,
    adoptModelSwitch,
    async statePayload(sessionId) {
      return buildStatePayload(deps, sessionId)
    },
    statsPayload() {
      return buildStatsPayload(stats, sessions)
    },
    async applyStatePatch(sessionId, body) {
      const patch = parseStatePatch(body)
      const agent = deps.agentOf(sessionId)
      const requested = (body as { modelKey?: unknown } | null | undefined)?.modelKey
      const modelKey = typeof requested === 'string' && requested !== ''
        ? requested
        : modelKeyOfAgent(agent)
      // Awaited, so the table this save is written against is the one the user is
      // looking at: a stale cache here would persist a weight table that already
      // names a tier the model no longer advertises.
      const offered = await capabilities.offered(
        agent?.model?.current?.()?.provider,
        agent?.model?.current?.()?.model,
      )
      sessions.patch(sessionId, modelKey, patch, { offered })
      // A run counted under the old rule says nothing about the new one. Both
      // directions of the switch count: while sampling is off the run merely
      // FREEZES, so turning it back on would resume a count of steps that did
      // not all run under this rule.
      // Other conversations reset lazily — their next step counts from zero
      // because the tier they were watching is no longer the one in force.
      if (typeof patch.stochasticActive === 'boolean' || patch.pity !== undefined) resetStreak(agent)
      deps.persist?.(sessionId, modelKey)
      return buildStatePayload(deps, sessionId)
    },
  }
}

export type { LastDecision }
