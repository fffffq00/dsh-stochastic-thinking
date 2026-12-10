/**
 * Cordis event listeners.
 *
 * Only `agent/inbox/claimed` and `session/event` `step/end` precede the agent
 * loop's synchronous `agent.model.current()` read, so a selection written from
 * them belongs to the step about to run. `agent/pre-step` is deliberately NOT
 * used: it fires after the loop already read the selection, so a write there
 * would leak into the following step.
 *
 * Cordis delivers one argument object per listener (payload on `.event`, context
 * on `.this`); a plain positional call is accepted too, as the unit tests do.
 */

import { syncThinkingExtension } from './effort.ts'
import { forward, forwardProduced } from './stream.ts'
import { isHumanMessage } from './tool.ts'
import { claimDraw, handleSessionEvent, sessionIdOf, type SessionEventDeps } from './session-state.ts'
import type { LiveAgent, StepController } from './controller.ts'
import { asObject } from './objects.ts'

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

  // Turn start: the claimed message decides whether this step is forced to think
  // (a human prompt always is).
  ctx.on('agent/inbox/claimed', (...args: unknown[]) => {
    const payload = (args[0] as { event?: unknown })?.event ?? args[0]
    const entry = payload as { agent?: unknown; message?: unknown; turn?: unknown } | undefined
    const agent = asAgent(entry?.agent ?? args[0])
    // A claim opens a turn: its first step is step 0, which no `step/end` has
    // decided yet. The guard still matters because the host may claim again for
    // the same turn when input arrives mid-step.
    if (!claimDraw(agent, entry?.turn, 0)) return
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
