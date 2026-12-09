/**
 * Per-session bookkeeping and the session events that feed it.
 *
 * Two kinds of fact live here:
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

/** Bookkeeping carried on the live agent object between its steps. */
export interface AgentState {
  /** The previous step's tool call failed. */
  toolError: boolean
  /** The effort this plugin just wrote into the model selection. */
  selfSelection: string | null
  /** The effort the USER picked by hand, and the tier the plugin last wrote. */
  manualEffort?: string | null
  /** The tier this plugin last applied, so a later change can be told apart. */
  appliedEffort?: string | null
  /** The `provider/model` the selection had when it was last recorded. */
  lastRoute?: string | null
  /** The effort the selection had when it was last recorded. */
  lastEffort?: string | null
}

/** Key under which per-agent bookkeeping is cached on the live agent object. */
export const STATE_KEY = Symbol.for('dsh-stochastic-thinking/state')

/**
 * Per-agent bookkeeping, cached on the agent itself.
 * @param agent - the live agent.
 * @returns its mutable state record.
 */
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
  return state
}

/**
 * Whether a `model/selection` event is this plugin's own write.
 * @param agent - the agent the event fired on.
 * @param effort - the effort the event carries.
 * @returns true when the event echoes the plugin's own selection.
 */
export function consumeSelfSelection(agent: unknown, effort: unknown): boolean {
  if (typeof effort !== 'string') return false
  const state = stateOf(agent)
  if (state.selfSelection !== effort) return false
  state.selfSelection = null
  return true
}

/**
 * Record a hand-picked tier as the ceiling the sampler must respect.
 * @param agent - the agent the pick happened on.
 * @param effort - the effort the user chose.
 */
export function noteManualEffort(agent: unknown, effort: unknown): void {
  if (typeof effort !== 'string' || effort === '') return
  stateOf(agent).manualEffort = effort
}

/**
 * The tier the user picked by hand, if they picked one.
 * @param agent - the live agent.
 * @returns the chosen effort, or undefined when the session never had one.
 */
export function manualEffortOf(agent: unknown): string | undefined {
  const value = stateOf(agent).manualEffort
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * Remember the tier this plugin just wrote.
 * @param agent - the live agent.
 * @param effort - the effort that was applied.
 */
export function noteAppliedEffort(agent: unknown, effort: unknown): void {
  stateOf(agent).appliedEffort = typeof effort === 'string' ? effort : null
}

/**
 * Remember the selection the step is running with, so the next `model/selection`
 * event can tell "the route changed" apart from "the effort changed".
 * @param agent - the live agent.
 * @param current - the selection the loop just read.
 */
export function noteSelection(agent: unknown, current: { provider?: string; model?: string; reasoningEffort?: string } | undefined): void {
  if (agent === undefined || agent === null || current === undefined) return
  const state = stateOf(agent)
  state.lastRoute = `${current.provider ?? ''}\u0000${current.model ?? ''}`
  state.lastEffort = typeof current.reasoningEffort === 'string' ? current.reasoningEffort : null
}

/** Session id of any object that carries one. */
export function sessionIdOf(value: unknown): string {
  const candidate = value as { id?: unknown; sessionId?: unknown; session?: { id?: unknown } } | undefined
  const id = candidate?.session?.id ?? candidate?.sessionId ?? candidate?.id
  return typeof id === 'string' ? id : ''
}

/** Coerce a registry entry to the live-agent shape. */
function asAgent(candidate: unknown): Record<string, unknown> | undefined {
  return candidate === null || typeof candidate !== 'object' ? undefined : (candidate as Record<string, unknown>)
}

/** Everything {@link handleSessionEvent} needs. */
export interface SessionEventDeps {
  /** Resolve a live agent by session id. */
  lookupAgent(sessionId: string): unknown
  /** Decide the step that is about to run. */
  decideStep(agent: unknown, firstStep: boolean, where: string): void
  /** Turn Stochastic mode off for one session after a manual pick. */
  detachStochastic(sessionId: string): void
  /**
   * The user switched models. When this conversation is sampling, the plugin
   * takes over the new route: it initializes (or loads) that model's profile and
   * writes a freshly sampled tier, so the switch behaves exactly like keeping the
   * model and changing the tier.
   * @param sessionId - the conversation whose model changed.
   * @param modelKey - the `provider/model` it switched to.
   */
  onModelSwitch?(sessionId: string, modelKey: string): void | Promise<void>
}

/**
 * Handle one `session/event` payload.
 *
 * Cordis delivers `{ this, event }`; the positional `(session, event)` form is
 * accepted too, which is what the tests drive it with.
 * @param args - the listener arguments.
 * @param deps - lookup and the detach callback.
 */
export function handleSessionEvent(
  args: unknown[],
  deps: SessionEventDeps,
  onStepEnd?: (session: unknown, type: string) => void,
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
    const routeChanged = previousRoute !== undefined && previousRoute !== null && previousRoute !== route
    state.lastRoute = route
    state.lastEffort = typeof effort === 'string' ? effort : null
    const id = sessionIdOf(agent)

    // The plugin's own writes only record what they applied.
    if (typeof effort === 'string' && consumeSelfSelection(agent, effort)) {
      noteAppliedEffort(agent, effort)
      return
    }

    // ONE rule for both controls, because the two controls are separate:
    //
    //  - the ROUTE changed → the user switched models. The host re-derives the
    //    effort from the new model, so whatever tier arrives was NOT picked by
    //    the user (it is usually that model's default). This must never be read
    //    as a hand pick: doing so turned sampling off on every model switch and
    //    the tier fell back to a fixed one.
    //  - the ROUTE is unchanged and the EFFORT changed → the user picked a tier
    //    in the stock selector, which is the original "stop sampling" signal.
    if (routeChanged) {
      if (id !== '') deps.onModelSwitch?.(id, `${provider}/${model}`)
      return
    }
    if (typeof effort !== 'string') return
    noteManualEffort(agent, effort)
    if (id !== '') deps.detachStochastic(id)
    return
  }

  // Everything else is a state change the caller may act on (a step just ended,
  // so the next one has to be decided).
  if (typeof event.type === 'string') onStepEnd?.(agent ?? session, event.type)
}

export { hasNonZeroExit, isToolFailure, isHumanMessage }
