/**
 * Cordis event listeners.
 *
 * Only two moments precede the agent loop's synchronous `agent.model.current()`
 * read, so a selection written from them belongs to the step that is about to
 * run:
 *
 * - `agent/inbox/claimed`: dispatched synchronously right before the loop claims
 *   a message and spins its first step.
 * - `session/event` `step/end`: the next step still begins inside the same turn.
 *
 * `agent/pre-step` is deliberately NOT used: it fires after the loop already read
 * the selection, so a write there would leak into the following step.
 *
 * Cordis delivers one argument object per listener: the payload sits on `.event`
 * and the firing context on `.this`. A plain positional call is accepted too,
 * which is what the unit tests drive the listeners with.
 */

import { syncThinkingExtension } from './effort.ts'
import { forward, forwardProduced } from './stream.ts'
import { isHumanMessage } from './tool.ts'
import { handleSessionEvent, sessionIdOf, type SessionEventDeps } from './session-state.ts'
import { replayDraws } from './replay.ts'
import type { LiveAgent, StepController } from './controller.ts'
import type { SessionStore } from './store.ts'

/** The event surface this module registers on. */
export interface HostCtx {
  on(event: string, listener: (...args: unknown[]) => unknown): (() => void) | void
}

/** The live agent registry (`ctx.agents`). */
export interface AgentRegistry {
  get?: (sessionId: string) => unknown
  list?: () => ReadonlyArray<unknown>
}

/** Everything the hooks need. */
export interface HookDeps {
  /** Resolve a live agent by session id. */
  lookupAgent(sessionId: string): LiveAgent | undefined
  controller: StepController
  /** @returns true when the `llm/stream` request rewrite applies. */
  extensionEnabled(): boolean
  /** Turn Stochastic mode off for one session after a manual pick. */
  detachStochastic(sessionId: string): void
  /** The store that receives a replayed session's draw records. */
  store: SessionStore
  /**
   * The user switched models: the controller adopts it when the conversation is
   * sampling, and does nothing when it is on fixed tiers.
   * @param sessionId - the conversation whose model changed.
   * @param modelKey - the `provider/model` it switched to.
   */
  adoptModelSwitch?(sessionId: string, modelKey: string): void | Promise<void>
}

/** A host that carries the live agent registry directly (`ctx.agents`). */
export interface AgentHost {
  agents?: AgentRegistry
}

/** Coerce a registry entry to the live-agent shape. */
function asAgent(candidate: unknown): LiveAgent | undefined {
  return candidate === null || typeof candidate !== 'object' ? undefined : (candidate as LiveAgent)
}

/** Resolve a session id -> live agent lookup from a provider or the host context. */
export function createAgentLookup(
  source: { getAgents?: () => AgentRegistry | undefined } | AgentHost,
): (sessionId: string) => LiveAgent | undefined {
  const registryOf = 'getAgents' in source && typeof source.getAgents === 'function'
    ? source.getAgents
    : (): AgentRegistry | undefined => (source as AgentHost).agents
  return (sessionId) => {
    const registry = registryOf()
    const direct = asAgent(registry?.get?.(sessionId))
    if (direct !== undefined) return direct
    for (const candidate of registry?.list?.() ?? []) {
      const agent = asAgent(candidate)
      if (agent !== undefined && sessionIdOf(agent) === sessionId) return agent
    }
    return undefined
  }
}


/**
 * Register the `agent/inbox/claimed` and `session/event` listeners.
 * @param ctx - the plugin context.
 * @param deps - the mounted fiber's parts.
 */
export function registerAgentHooks(ctx: HostCtx, deps: HookDeps): void {
  const { controller } = deps
  const decideStep = (agent: LiveAgent | undefined, firstStep: boolean): void => {
    controller.decideAndApply(agent, firstStep)
  }
  const sessionDeps: SessionEventDeps = {
    lookupAgent: (id) => deps.lookupAgent(id),
    decideStep: (agent, firstStep) => decideStep(agent as LiveAgent | undefined, firstStep),
    detachStochastic: deps.detachStochastic,
    onModelSwitch: (sessionId, modelKey) => {
      if (deps.adoptModelSwitch !== undefined) deps.adoptModelSwitch(sessionId, modelKey)
      else controller.adoptModelSwitch(sessionId, modelKey)
    },
  }

  // A session entering the store already carries its complete log, so its draw
  // records can be folded back in once. This is what makes the hit breakdown
  // survive a restart instead of resetting to "no draw yet".
  ctx.on('session/created', (...args: unknown[]) => {
    const payload = (args[0] as { event?: unknown })?.event ?? args[0]
    const session = payload as { id?: unknown; session?: unknown } | undefined
    const target = (session?.session ?? payload) as unknown
    const id = sessionIdOf(target) || sessionIdOf(session)
    if (id === '') return
    replayDraws(deps.store, id, target)
  })

  // Turn start: the message that just got claimed decides whether this step is
  // forced to think (a human prompt always is).
  ctx.on('agent/inbox/claimed', (...args: unknown[]) => {
    const payload = (args[0] as { event?: unknown })?.event ?? args[0]
    const entry = payload as { agent?: unknown; message?: unknown } | undefined
    decideStep(asAgent(entry?.agent ?? args[0]), isHumanMessage(entry?.message))
  })

  // Every later step of the same turn begins here, after the previous one ended
  // and before the loop reads the selection again.
  ctx.on('session/event', (...args: unknown[]) => {
    handleSessionEvent(args, sessionDeps, decideAtStepEnd)
  })

  /** Decide the next step once a step ended, if the event really was one. */
  function decideAtStepEnd(session: unknown, type: string): void {
    if (type !== 'step/end') return
    decideStep(asAgent(deps.lookupAgent(sessionIdOf(session)) ?? session), false)
  }
}

/**
 * Register the `llm/stream` listener that runs the request-extension contract.
 *
 * The listener is an `async function*` on purpose: the agent loop consumes the
 * waterfall's return value with `yield*`, so returning a promise (as a plain
 * `async` listener would) fails with `yield* (intermediate value) is not async
 * iterable`. `forwardProduced` therefore returns the stream generator itself and
 * only touches the request *before* the downstream `next()` runs.
 * @param ctx - the plugin context.
 * @param deps - the mounted fiber's parts.
 */
export function registerStreamHook(ctx: HostCtx, deps: HookDeps): void {
  ctx.on('llm/stream', (...args: unknown[]) => {
    const options = args[0]
    const next = args[1] as (() => unknown) | undefined
    // Without a downstream producer there is nothing to forward; hand back a
    // well-formed empty stream rather than `undefined`.
    if (typeof next !== 'function') return forward(emptyStream())
    if (deps.extensionEnabled()) syncThinkingExtension(options)
    return forwardProduced(() => next())
  })
}

/** An already-finished chunk stream. */
async function* emptyStream(): AsyncGenerator<unknown, void, undefined> {
  // Nothing to forward: the consumer simply sees an empty stream.
}
