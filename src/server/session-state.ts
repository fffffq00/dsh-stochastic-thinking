/**
 * Per-session bookkeeping and the session events that feed it.
 *
 * - **Tool failures.** `tool/result` says whether the previous call failed, so
 *   the next step can be forced to the tool-error tier. The flag is one-shot.
 * - **Selection ownership.** `agent.model.select()` appends a `model/selection`
 *   event indistinguishable from a user pick. A one-shot marker lets the plugin
 *   recognise its own write, and a hand pick becomes the ceiling the sampler must
 *   respect (it may lower a step, never raise it above what the user chose).
 *
 * The record is cached ON the live agent rather than in the plugin fiber, so a
 * config reload does not reset a running turn.
 */

import { hasNonZeroExit, isToolFailure, isHumanMessage } from './tool.ts'
import { asObject } from './objects.ts'
import { agentSessionIdOf } from '../shared/ids.ts'

/** The plugin's own pending write: which tier it wrote, and on which route. */
export interface SelfSelection {
  effort: string
  route: string
}

/** Bookkeeping carried on the live agent object between its steps. */
export interface AgentState {
  toolError: boolean
  /** The effort this plugin just wrote into the model selection. */
  selfSelection: SelfSelection | null
  /** The effort the USER picked by hand, which caps what the sampler may apply. */
  manualEffort?: string | null
  appliedEffort?: string | null
  lastRoute?: string | null
  lastEffort?: string | null
  /** The `turn:step` a draw was last made for, so one step draws exactly once. */
  drawnStep?: string | null
  /**
   * Consecutive steps spent at the pity rule's conditional tier. Memory only: it
   * describes the current run, not a preference, so it is never persisted.
   */
  streak?: number
}

export const STATE_KEY = Symbol.for('dsh-stochastic-thinking/state')

/** `provider\0model` — the identity a selection event and a marker must share. */
function routeOf(provider: unknown, model: unknown): string {
  return `${typeof provider === 'string' ? provider : ''}\u0000${typeof model === 'string' ? model : ''}`
}

export function stateOf(agent: unknown): AgentState {
  if (agent === undefined || agent === null) return { toolError: false, selfSelection: null }
  const holder = agent as Record<symbol, AgentState | undefined>
  let state = holder[STATE_KEY]
  if (state === undefined) {
    state = { toolError: false, selfSelection: null }
    try {
      Object.defineProperty(agent, STATE_KEY, { value: state, configurable: true })
    } catch {
      // A frozen agent still works; the record then simply does not persist.
    }
  }
  if (state.selfSelection === undefined) state.selfSelection = null
  if (state.streak === undefined) state.streak = 0
  return state
}

/** How many consecutive steps this conversation has spent at the watched tier. */
export function streakOf(agent: unknown): number {
  const streak = stateOf(agent).streak
  return typeof streak === 'number' && Number.isFinite(streak) && streak > 0 ? Math.floor(streak) : 0
}

export function noteStreak(agent: unknown, streak: number): void {
  stateOf(agent).streak = Number.isFinite(streak) && streak > 0 ? Math.floor(streak) : 0
}

/**
 * Forget the run: a model switch or a new rule makes the old run meaningless,
 * because the streak was counted against another tier vocabulary.
 */
export function resetStreak(agent: unknown): void {
  stateOf(agent).streak = 0
}

/**
 * Remember the write this plugin is about to make, bound to the route it is made
 * for. An absent effort clears the marker (a refused or abandoned write).
 */
export function noteSelfSelection(agent: unknown, effort: unknown, provider?: unknown, model?: unknown): void {
  stateOf(agent).selfSelection = typeof effort === 'string' && effort !== ''
    ? { effort, route: routeOf(provider, model) }
    : null
}

/**
 * Whether a `model/selection` event is this plugin's own write (one-shot).
 *
 * The marker names the route as well as the tier: after a model switch the old
 * model's marker can no longer describe what arrives, so it must not swallow the
 * switch — that would drop the `onModelSwitch` notice and the new model's draw.
 */
export function consumeSelfSelection(
  agent: unknown,
  effort: unknown,
  provider?: unknown,
  model?: unknown,
): boolean {
  if (typeof effort !== 'string') return false
  const state = stateOf(agent)
  const marker = state.selfSelection
  if (marker === null || marker === undefined) return false
  if (marker.effort !== effort || marker.route !== routeOf(provider, model)) return false
  state.selfSelection = null
  return true
}

/**
 * Claim the one draw allowed for a step.
 *
 * The host emits `step/end` for a step it has just finished, and the next step
 * is decided from that event — but a turn boundary can also decide the same step
 * from `agent/inbox/claimed`, and a retried step re-enters with the same
 * identity. Drawing twice would write two selections and both would be counted,
 * so the second claim for the same `turn:step` is refused here.
 *
 * @returns true when this caller owns the draw for that step.
 */
export function claimDraw(agent: unknown, turn: unknown, step: unknown): boolean {
  if (agent === undefined || agent === null) return true
  if (typeof turn !== 'number' || typeof step !== 'number') return true
  const key = `${turn}:${step}`
  const state = stateOf(agent)
  if (state.drawnStep === key) return false
  state.drawnStep = key
  return true
}

export function noteManualEffort(agent: unknown, effort: unknown): void {
  if (typeof effort !== 'string' || effort === '') return
  stateOf(agent).manualEffort = effort
}

export function manualEffortOf(agent: unknown): string | undefined {
  const value = stateOf(agent).manualEffort
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function noteAppliedEffort(agent: unknown, effort: unknown): void {
  stateOf(agent).appliedEffort = typeof effort === 'string' ? effort : null
}

/** So a later `model/selection` can tell "the route changed" from "the effort changed". */
export function noteSelection(agent: unknown, current: { provider?: string; model?: string; reasoningEffort?: string } | undefined): void {
  if (agent === undefined || agent === null || current === undefined) return
  const state = stateOf(agent)
  state.lastRoute = `${current.provider ?? ''}\u0000${current.model ?? ''}`
  state.lastEffort = typeof current.reasoningEffort === 'string' ? current.reasoningEffort : null
}

export const sessionIdOf = agentSessionIdOf

const asAgent = asObject<Record<string, unknown>>

/** Everything {@link handleSessionEvent} needs. */
export interface SessionEventDeps {
  lookupAgent(sessionId: string): unknown
  decideStep(agent: unknown, firstStep: boolean, where: string): void
  detachStochastic(sessionId: string): void
  /**
   * The user switched models. When this conversation is sampling, the plugin
   * takes over the new route: it initializes (or loads) that model's profile and
   * writes a freshly sampled tier, so the switch behaves exactly like keeping the
   * model and changing the tier.
   */
  onModelSwitch?(sessionId: string, modelKey: string): void | Promise<void>
}

/**
 * Handle one `session/event` payload.
 *
 * Cordis delivers `{ this, event }`; the positional `(session, event)` form is
 * accepted too, which is what the tests drive it with.
 */
export function handleSessionEvent(
  args: unknown[],
  deps: SessionEventDeps,
  onStepEnd?: (session: unknown, type: string, data: unknown) => void,
): void {
  const box = args[0] as { this?: unknown; event?: unknown } | undefined
  const boxed = box !== null && typeof box === 'object' && 'this' in box && 'event' in box
  const context = (boxed ? box?.this : args[0]) as { session?: unknown } | undefined
  const session = asAgent(context?.session ?? context)
  const event = (boxed ? box?.event : args[1]) as { type?: string; data?: unknown } | undefined
  if (event === null || event === undefined || typeof event !== 'object') return
  const agent = deps.lookupAgent(sessionIdOf(session)) ?? session

  if (event.type === 'tool/result') {
    // A failed tool call forces the very next step to think. The flag must land
    // on the LIVE AGENT, which is where the controller reads it back.
    const failed = isToolFailure(event.data)
    if (agent !== undefined && agent !== null) stateOf(agent).toolError = failed
    else if (session !== undefined) stateOf(session).toolError = failed
    return
  }

  if (event.type === 'model/selection') {
    const data = (event.data ?? {}) as { reasoningEffort?: unknown; provider?: unknown; model?: unknown }
    const effort = data.reasoningEffort
    const provider = typeof data.provider === 'string' ? data.provider : ''
    const model = typeof data.model === 'string' ? data.model : ''
    const route = `${provider}\u0000${model}`
    const state = stateOf(agent)
    const previousRoute = state.lastRoute
    state.lastRoute = route
    state.lastEffort = typeof effort === 'string' ? effort : null
    const id = sessionIdOf(agent)

    // The plugin's own writes only record what they applied. The marker is bound
    // to the route it was written for, so a switch to another model cannot be
    // swallowed by a marker the previous model left behind.
    if (typeof effort === 'string' && consumeSelfSelection(agent, effort, provider, model)) {
      noteAppliedEffort(agent, effort)
      return
    }

    // First observation of a conversation: this ESTABLISHES the baseline, it has
    // nothing to compare against. Reading it as a hand pick is what turned
    // sampling off on a new conversation whose first event was a model switch.
    if (previousRoute === undefined || previousRoute === null) return

    // ONE rule for both controls, because the two controls are separate:
    //
    //  - the ROUTE changed → the user switched models. The host re-derives the
    //    effort from the new model, so whatever tier arrives was NOT picked by
    //    the user (it is usually that model's default). This must never be read
    //    as a hand pick: doing so turned sampling off on every model switch and
    //    the tier fell back to a fixed one.
    //  - the ROUTE is unchanged and the EFFORT changed → the user picked a tier
    //    in the stock selector, which is the original "stop sampling" signal.
    if (previousRoute !== route) {
      if (id !== '') deps.onModelSwitch?.(id, `${provider}/${model}`)
      return
    }
    if (typeof effort !== 'string') return
    noteManualEffort(agent, effort)
    if (id !== '') deps.detachStochastic(id)
    return
  }

  // Everything else is a state change the caller may act on (a step just ended,
  // so the next one has to be decided). The identity travels with it so the
  // receiver can refuse a second draw for a step it already decided.
  if (typeof event.type === 'string') onStepEnd?.(agent ?? session, event.type, event.data)
}

export { hasNonZeroExit, isToolFailure, isHumanMessage }
