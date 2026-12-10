/**
 * Cordis event listeners.
 *
 * `agent/inbox/claimed` and `session/event` `step/end` are the two hooks that
 * precede the agent loop's synchronous `agent.model.current()` read, so a
 * selection written from them belongs to the step about to run. They are wrapped
 * in per-listener try/catch by the host, so throwing there cannot stop a turn.
 * `agent/pre-step` is NOT used to write a selection (it fires after that read),
 * but it IS the one waterfall the host calls without try/catch, so a config
 * mismatch is thrown there to abort the turn with a client-visible error.
 *
 * Cordis delivers one argument object per listener (payload on `.event`, context
 * on `.this`); a plain positional call is accepted too, as the unit tests do.
 */

import { syncThinkingExtension } from './effort.ts'
import type { CapabilityTable } from './effort.ts'
import { forward, forwardProduced } from './stream.ts'
import { isHumanMessage } from './tool.ts'
import { claimDraw, handleSessionEvent, sessionIdOf, type SessionEventDeps } from './session-state.ts'
import type { LiveAgent, StepController } from './controller.ts'
import { asObject } from './objects.ts'
import { modelKeyOf, type SessionStore } from './store.ts'
import type { ConfigShape, TierId } from '../shared/types.ts'

interface HostCtx {
  on(event: string, listener: (...args: unknown[]) => unknown): (() => void) | void
}

interface AgentRegistry {
  get?: (sessionId: string) => unknown
  list?: () => ReadonlyArray<unknown>
}

interface HookDeps {
  lookupAgent(sessionId: string): LiveAgent | undefined
  controller: StepController
  extensionEnabled(): boolean
  detachStochastic(sessionId: string): void
  adoptModelSwitch?(sessionId: string, modelKey: string): void | Promise<void>
  capabilities: CapabilityTable
  sessions: SessionStore
  assertConfig(mode: ConfigShape, offered: TierId[]): void
}

interface AgentHost {
  agents?: AgentRegistry
}

const asAgent = asObject<LiveAgent>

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

export function registerAgentHooks(ctx: HostCtx, deps: HookDeps): void {
  const { controller } = deps
  const decideStep = (agent: LiveAgent | undefined, firstStep: boolean): void => {
    // The draw now asks the adapter, so it is asynchronous; the host's own
    // listeners are sync fire-and-forget, and a failed draw must not take the
    // plugin down with it.
    void controller.decideAndApply(agent, firstStep).catch(() => {})
  }
  const sessionDeps: SessionEventDeps = {
    lookupAgent: (id) => deps.lookupAgent(id),
    decideStep: (agent, firstStep) => decideStep(agent as LiveAgent | undefined, firstStep),
    detachStochastic: deps.detachStochastic,
    onModelSwitch: (sessionId, modelKey) => {
      if (deps.adoptModelSwitch !== undefined) void Promise.resolve(deps.adoptModelSwitch(sessionId, modelKey)).catch(() => {})
      else void controller.adoptModelSwitch(sessionId, modelKey).catch(() => {})
    },
  }

  // The one waterfall the host invokes without try/catch: a throw here bubbles to
  // the loop's turn() catch and becomes a client-visible error that ends the turn.
  // It runs before step/start, and only reads the store, so a mismatch here writes
  // nothing to memory or the state file.
  //
  // The tier list is awaited, not read from the cache: the adapter answers in
  // memory, and a cached row is exactly what let a deleted tier keep passing this
  // guard. The host awaits this listener's promise, so the throw still lands
  // inside turn()'s catch.
  ctx.on('agent/pre-step', async (...args: unknown[]) => {
    const payload = args[0] as {
      agent?: unknown
      modelSelection?: { provider?: string; model?: string }
    } | undefined
    const next = args[1] as ((decision?: unknown) => unknown) | undefined
    const agent = asAgent(payload?.agent)
    if (agent !== undefined) {
      const current = payload?.modelSelection
      const sessionId = sessionIdOf(agent)
      const modelKey = modelKeyOf(current?.provider, current?.model)
      const offered = await deps.capabilities.offered(current?.provider, current?.model)
      const mode = deps.sessions.mode(sessionId, modelKey, { offered })
      if (mode.stochasticActive && offered !== undefined && offered.length > 0) {
        deps.assertConfig(mode, offered)
      }
    }
    // Always pass the original decision through unless the guard threw above.
    return next?.()
  })

  // Turn start: the claimed message decides whether this step is forced to think
  // (a human prompt always is).
  ctx.on('agent/inbox/claimed', (...args: unknown[]) => {
    const payload = (args[0] as { event?: unknown })?.event ?? args[0]
    const entry = payload as { agent?: unknown; message?: unknown; turn?: unknown } | undefined
    const agent = asAgent(entry?.agent ?? args[0])
    // A claim opens a turn but does NOT name a step: the loop numbers the first
    // one itself. Claiming a made-up step 0 here would make the real first step
    // look already decided, so this path draws without taking a step key.
    decideStep(agent, isHumanMessage(entry?.message))
  })

  // Every later step of the same turn begins here, after the previous one ended
  // and before the loop reads the selection again.
  ctx.on('session/event', (...args: unknown[]) => {
    handleSessionEvent(args, sessionDeps, decideAtStepEnd)
  })

  function decideAtStepEnd(session: unknown, type: string, data: unknown): void {
    if (type !== 'step/end') return
    const agent = asAgent(deps.lookupAgent(sessionIdOf(asObject(session))) ?? session)
    const step = data as { turn?: unknown; step?: unknown } | undefined
    // One draw per step: a turn boundary may have decided this very step already.
    if (!claimDraw(agent, step?.turn, step?.step)) return
    decideStep(agent, false)
  }
}

/**
 * Register the `llm/stream` listener that runs the request-extension contract.
 *
 * The listener returns an async generator on purpose: the agent loop consumes the
 * waterfall's return value with `yield*`, so returning a promise (as a plain
 * `async` listener would) fails with `yield* (intermediate value) is not async
 * iterable`. `forwardProduced` only touches the request *before* the downstream
 * `next()` runs.
 */
export function registerStreamHook(ctx: HostCtx, deps: HookDeps): void {
  ctx.on('llm/stream', (...args: unknown[]) => {
    const options = args[0]
    const next = args[1] as (() => unknown) | undefined
    // No downstream producer means nothing to forward; hand back a well-formed
    // empty stream rather than `undefined`.
    if (typeof next !== 'function') return forward(emptyStream())
    if (deps.extensionEnabled()) syncThinkingExtension(options)
    return forwardProduced(() => next())
  })
}

async function* emptyStream(): AsyncGenerator<unknown, void, undefined> {}
