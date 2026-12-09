/**
 * The step controller: draw one decision per model step and write it into the
 * durable model selection.
 *
 * `dsh-agent-loop` reads `agent.model.current()` at the START of its private
 * `preStep()` and only afterwards dispatches the `agent/pre-step` waterfall, so a
 * selection written from `agent/pre-step` belongs to the NEXT step. The two
 * moments that precede that read are used instead (see `hooks.ts`), and this
 * controller is synchronous by design: the loop reads the selection immediately
 * after the event that triggers it.
 *
 * Only the draw and the assembly live here. The payloads the browser reads are
 * projected in `payload.ts`, and a front-end body is parsed in `patch.ts`, so
 * this file stays the one place that decides anything.
 */

import { LOG_PREFIX, type LastDecision, type SessionTierHits, type StatePayload, type StatsSnapshot, type TierId } from '../shared/types.ts'
import { manualEffortOf, noteSelection, stateOf } from './session-state.ts'
import type { CapabilityTable } from './effort.ts'
import { resolveEffort } from './effort.ts'
import type { PluginConfig } from './config.ts'
import { formatDecision, type Sink, type StatsRecorder } from './log.ts'
import { applySelection, decideWeighted } from './sampler.ts'
import { modelKeyOf, type SessionStore } from './store.ts'
import { buildStatePayload, buildStatsPayload } from './payload.ts'
import { parseStatePatch } from './patch.ts'

/** The fields of the live agent this controller touches. */
export interface LiveAgent {
  id?: string
  sessionId?: string
  session?: { id?: string }
  model?: {
    current?: () => { provider?: string; model?: string; reasoningEffort?: string } | undefined
    select?: (selection: { provider?: string; model?: string; reasoningEffort: TierId }) => void
  }
}

/** Session id of the step's agent, when it is known. */
export function sessionIdOf(agent: LiveAgent | undefined): string {
  const id = agent?.session?.id ?? agent?.sessionId ?? agent?.id
  return typeof id === 'string' ? id : ''
}

/** Everything the controller needs from the mounted plugin fiber. */
interface ControllerDeps {
  config: PluginConfig
  sessions: SessionStore
  stats: StatsRecorder
  capabilities: CapabilityTable
  log: Sink
  /** Look up the live agent driving a session. */
  agentOf(sessionId: string): LiveAgent | undefined
  /**
   * Write-through hook: called after a patch, so the change reaches the state
   * file. Omitted by tests and by hosts without a home directory, where state
   * simply stays in memory.
   */
  persist?(sessionId: string, modelKey: string): void
  /**
   * The per-model hit breakdown, folded from the session log by a projection.
   *
   * Reading the log is the only way the counts survive a restart: memory dies
   * with the process. Returns undefined while the projection is not registered
   * yet, in which case the in-memory counters answer.
   */
  hitsOfSession?(sessionId: string, session: unknown): SessionTierHits | undefined
}

/** The step controller. */
export interface StepController {
  /** Draw, log, and apply the effort for the step that is about to run. */
  decideAndApply(agent: LiveAgent | undefined, firstStep: boolean): void
  /** Take over a model switch in a conversation that is sampling. */
  adoptModelSwitch(sessionId: string, modelKey: string): void
  /** The live state payload the composer panel reads. */
  statePayload(sessionId: string): StatePayload
  /** The draw statistics the `/stats` route serves. */
  statsPayload(sessionId: string): StatsSnapshot
  /** Apply one front-end patch to a session's state. */
  applyStatePatch(sessionId: string, body: unknown): StatePayload
}

/**
 * Mount the controller.
 * @param deps - the mounted fiber's parts.
 * @returns the controller.
 */
export function createController(deps: ControllerDeps): StepController {
  const { config, sessions, stats, capabilities } = deps

  /** The `provider/model` key of a step's agent. */
  const modelKeyOfAgent = (agent: LiveAgent | undefined): string => modelKeyOf(
    agent?.model?.current?.()?.provider,
    agent?.model?.current?.()?.model,
  )

  const decideAndApply = (agent: LiveAgent | undefined, firstStep: boolean): void => {
    if (!config.enabled || agent === undefined || agent === null) return
    const current = agent.model?.current?.()
    if (current === undefined) return

    const sessionId = sessionIdOf(agent)
    const modelKey = modelKeyOf(current.provider, current.model)
    // Remember what the loop just read, so a later `model/selection` event can
    // tell a route switch apart from a real hand-picked tier.
    noteSelection(agent, current)
    // The draw may only use the efforts the adapter really advertises for this
    // exact route. `undefined` means "not resolved yet" and `[]` means "this
    // model exposes no selectable effort": in both cases the step runs with the
    // selection it already has.
    const offered = capabilities.offered(current.provider, current.model)
    const mode = sessions.mode(sessionId, modelKey, { offered })
    // Read the one-shot failure flag, then clear it: a failure informs exactly
    // one step, and the read must happen before the clear.
    const state = stateOf(agent)
    const toolError = state.toolError
    state.toolError = false
    // A session that is not sampling keeps whatever the user selected: the
    // plugin only ever rewrites the selection for a session that asked for it.
    if (!mode.stochasticActive) return
    if (offered === undefined || offered.length === 0) {
      deps.log(`${LOG_PREFIX} no advertised reasoning effort for ${current.provider}/${current.model} — leaving the selection untouched`)
      return
    }

    const decision = decideWeighted(mode, offered, { firstStep, toolError })
    // A step may be LOWERED to a cheaper tier than the one the user picked by
    // hand, but never raised above it.
    const manual = manualEffortOf(agent)
    const wanted = manual !== undefined && decision.think && !decision.forced ? manual : decision.effort
    const applied = resolveEffort(wanted, offered)

    stats.record(decision)
    sessions.patch(sessionId, modelKey, { record: { effort: applied ?? null, reason: decision.reason, roll: decision.roll } })
    // "Use it or lose it": actually drawing on a model refreshes the recency of
    // both the model node and this conversation's record, so the size limits
    // evict what is genuinely idle. Memory only — the next config change writes it.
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
    // send: a write that did not land is visible here instead of only in the
    // model's behaviour.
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
   * arriving tier is that model's default, not a user choice. When this
   * conversation is sampling, the plugin does what it does on every step:
   * resolve the new model's profile (stored record, or the initialization
   * strategy when it has none) and immediately draw a tier for it. The result is
   * that "keep the tier, switch the model" behaves exactly like "keep the model,
   * switch the tier".
   *
   * A brand-new model has no capability entry yet, and `offered()` is a
   * synchronous cache read. Asking the adapter is therefore part of adopting the
   * switch: without it the draw is skipped and the host's default tier stays.
   * @param sessionId - the conversation whose model changed.
   * @param modelKey - the `provider/model` it switched to.
   * @returns a promise that settles once the switch has been handled.
   */
  const adoptModelSwitch = async (sessionId: string, modelKey: string): Promise<void> => {
    if (!config.enabled) return
    const agent = deps.agentOf(sessionId)
    if (agent === undefined || agent === null) return
    const current = agent.model?.current?.()
    if (current === undefined) return
    const offered = await capabilities.resolve(current.provider, current.model)
    const mode = sessions.mode(sessionId, modelKey, { offered })
    // Not our selection: the user is on fixed tiers, so nothing is overridden.
    if (!mode.stochasticActive) return
    if (offered === undefined || offered.length === 0) {
      deps.log(`${LOG_PREFIX} no advertised reasoning effort for ${modelKey} — leaving the selection untouched`)
      return
    }
    // The host may have moved on while the adapter was being asked.
    const still = agent.model?.current?.()
    if (still === undefined || modelKeyOf(still.provider, still.model) !== modelKey) return
    // The profile is initialized (or loaded) for the new model here, so its entry
    // exists in the state file from the first switch onward.
    const decision = decideWeighted(mode, offered, { firstStep: false, toolError: false })
    const applied = resolveEffort(decision.effort, offered)
    sessions.patch(sessionId, modelKey, {
      // Persist the initialized profile the moment the model is adopted.
      weights: mode.weights,
      firstTurnEffort: mode.firstTurnEffort,
      toolErrorEffort: mode.toolErrorEffort,
      record: { effort: applied ?? null, reason: decision.reason, roll: decision.roll },
    })
    sessions.touch(sessionId, modelKey)
    deps.log(`${LOG_PREFIX} adopted model switch to ${modelKey}: ${decision.reason} -> ${applied ?? 'off'}`)
    applySelection(agent, current, applied, (message) => {
      deps.log(`${LOG_PREFIX} could not apply effort ${applied} after a model switch: ${message}`)
    })
  }

  return {
    decideAndApply,
    adoptModelSwitch,
    statePayload(sessionId) {
      return buildStatePayload(deps, sessionId)
    },
    statsPayload() {
      return buildStatsPayload(stats, sessions)
    },
    applyStatePatch(sessionId, body) {
      const patch = parseStatePatch(body)
      const agent = deps.agentOf(sessionId)
      const requested = (body as { modelKey?: unknown } | null | undefined)?.modelKey
      const modelKey = typeof requested === 'string' && requested !== ''
        ? requested
        : modelKeyOfAgent(agent)
      const offered = capabilities.offered(
        agent?.model?.current?.()?.provider,
        agent?.model?.current?.()?.model,
      )
      sessions.patch(sessionId, modelKey, patch, { offered })
      deps.persist?.(sessionId, modelKey)
      return buildStatePayload(deps, sessionId)
    },
  }
}

/** The last decision and draw counters the stats card prints. */
export type { LastDecision }
