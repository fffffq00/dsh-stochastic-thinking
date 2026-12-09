/**
 * dsh-stochastic-thinking — server half.
 *
 * Each model step draws one reasoning tier from the session's weight table and
 * writes it into the durable model selection. Only assembly lives here; the
 * pieces are split by responsibility:
 *   - {@link file://./config.ts} the schema, normalization and settings bridge,
 *   - {@link file://./effort.ts} model capabilities and effort resolution,
 *   - {@link file://./sampler.ts} the draw and the selection write,
 *   - {@link file://./controller.ts} one decision per step,
 *   - {@link file://./hooks.ts} and {@link file://./session-state.ts} the events,
 *   - {@link file://./routes.ts} the HTTP surface, {@link file://./store.ts} state.
 */

import type { Context } from '@deepseek-ai/cordis'

import type { StatePayload } from '../shared/types.ts'
import { normalizeWeights, normalizeWeightsOver, leastTier, drawWeighted } from '../shared/math.ts'
import { Config, DEFAULT_CONFIG, mountSettingsBridge, normalizeConfig, type PluginConfig, type SettingsHost } from './config.ts'
import { capabilityKey, createCapabilityTable, isThinkingOff, resolveEffort, syncThinkingExtension, type CapabilityTable, type LlmService } from './effort.ts'
import { createLogger, createStats, formatDecision, pluginLogger, SILENT_LOGGER } from './log.ts'
import type { PluginLogger, Sink } from './log.ts'
import { decideWeighted, applySelection, SELECT_RETRIES } from './sampler.ts'
import type { CurrentSelection } from './sampler.ts'
import { createSessionStore } from './store.ts'
import type { SessionPatch, SessionStore } from './store.ts'
import { createController, sessionIdOf } from './controller.ts'
import type { LiveAgent, StepController } from './controller.ts'
import { STATE_KEY, consumeSelfSelection, handleSessionEvent, hasNonZeroExit, isHumanMessage, isToolFailure, manualEffortOf, noteAppliedEffort, noteManualEffort, stateOf } from './session-state.ts'
import type { AgentState } from './session-state.ts'
import { createAgentLookup, registerAgentHooks, registerStreamHook } from './hooks.ts'
import { forward, forwardProduced, isChunkStream } from './stream.ts'
import type { ChunkStream } from './stream.ts'
import { registerRoutes } from './routes.ts'
import { createPersistence, mountPersistence, SESSIONS_DOMAIN } from './persistence.ts'
import type { WebServer } from './routes.ts'
import { DEFAULT_WEIGHTS, LOG_PREFIX, name, NS, SKIP_EFFORTS } from '../shared/types.ts'

/** Services the plugin needs before it mounts. */
export const inject = ['llm', 'agents']

/** The object `apply()` returns, so the pieces stay individually testable. */
export interface PluginRuntime {
  sessions: SessionStore
  stats: ReturnType<typeof createStats>
  controller: StepController
  statePayload: (sessionId: string) => StatePayload
  applyStatePatch: (sessionId: string, body: unknown) => StatePayload
  decideAndApply: (agent: LiveAgent | undefined, firstStep: boolean) => void
}

/** The parts of a plugin context this entry reads. */
interface PluginHost extends SettingsHost {
  llm?: LlmService
  webServer?: WebServer
  agents?: { get?: (id: string) => unknown; list?: () => ReadonlyArray<unknown> }
  logger?: unknown
}

/**
 * Register the plugin.
 * @param ctx - the plugin context.
 * @param rawConfig - config from `cordis.patch.yml` / the settings page.
 * @returns the runtime handle.
 */
export function apply(ctx: Context, rawConfig: unknown): PluginRuntime {
  const host = ctx as unknown as PluginHost
  const config = normalizeConfig(rawConfig)
  const sessions = createSessionStore({
    stochasticActive: config.stochasticActive,
    weights: config.weights,
    firstTurnEffort: config.firstTurnEffort,
    toolErrorEffort: config.toolErrorEffort,
  })
  const stats = createStats()
  /** Services may be resolved lazily through ctx.get(name) instead of off the context. */
  const service = <T>(serviceName: string): T | undefined => {
    const direct = (host as Record<string, unknown>)[serviceName]
    if (direct !== undefined && direct !== null) return direct as T
    try {
      return host.get?.(serviceName) as T | undefined
    } catch {
      return undefined
    }
  }
  const capabilities = createCapabilityTable(() => service<LlmService>('llm'))
  const lookupAgent = createAgentLookup({ getAgents: () => service<{ get?: (id: string) => unknown; list?: () => ReadonlyArray<unknown> }>('agents') })
  const writeConfig = mountSettingsBridge(host, config)
  // Keep the settings form's copy of the writable defaults in step with the
  // config, so the settings page and the composer never disagree.
  ctx.on('llm/models-updated', () => { syncForm() })
  ctx.on('llm/adapters-updated', () => { syncForm() })
  /** Mirror the current config into the settings form. */
  function syncForm(): void {
    writeConfig({
      enabled: config.enabled,
      firstTurnEffort: config.firstTurnEffort,
      toolErrorEffort: config.toolErrorEffort,
      log: config.log,
      stochasticActive: config.stochasticActive,
      weights: config.weights,
    })
  }
  // Every line goes through the host's own logger, exactly like DSH's plugins:
  // nothing here writes to stdout.
  const log: Sink = createLogger(config.log, pluginLogger(host, NS))
  // Durability is optional and arrives asynchronously: the domain is opened
  // through a deferred injection and every write is queued behind it, so the
  // synchronous step path never waits for the medium.
  const durable = mountPersistence(host, sessions, log)
  const controller = createController({
    config,
    sessions,
    stats,
    capabilities,
    log,
    agentOf: lookupAgent,
    persist: (sessionId, patch) => durable.after(sessionId, patch),
  })
  const hooks = {
    lookupAgent,
    controller,
    extensionEnabled: (): boolean => config.enabled,
    detachStochastic: (sessionId: string): void => {
      const patch = { stochasticActive: false }
      sessions.patch(sessionId, patch)
      durable.after(sessionId, patch)
    },
  }

  registerAgentHooks(host as never, hooks)
  registerStreamHook(host as never, hooks)

  // The HTTP surface is optional: hosts without a web server (or test contexts
  // without the service) simply skip it.
  if (typeof host.inject === 'function') {
    host.inject(['webServer'], (scoped) => {
      const webServer = (scoped as unknown as PluginHost).webServer
      if (webServer === undefined) return
      const scope = scoped as unknown as { effect?: (fn: () => () => void, name: string) => void }
      const mount = (): (() => void) => registerRoutes(webServer, {
        store: sessions,
        controller,
        enabled: () => config.enabled,
        reset: () => {
          // Every session is dropped in memory AND on disk, so a reset survives
          // a reload instead of being undone by the stored records.
          for (const entry of sessions.entries()) durable.forget(entry.id)
          sessions.clear()
        },
      })
      if (scope.effect === undefined) {
        mount()
        return
      }
      scope.effect(mount, `${NS}: state routes`)
    })
  }

  // Prime the capability table and keep it fresh; the hot path reads it synchronously.
  void Promise.resolve().then(() => capabilities.refresh())
  ctx.on('llm/models-updated', () => { void capabilities.refresh() })
  ctx.on('llm/adapters-updated', () => { void capabilities.refresh() })

  log(`${LOG_PREFIX} loaded: first=${config.firstTurnEffort} error=${config.toolErrorEffort} log=${config.log}`)

  return {
    sessions,
    stats,
    controller,
    statePayload: (sessionId: string) => controller.statePayload(sessionId),
    applyStatePatch: (sessionId: string, body: unknown) => controller.applyStatePatch(sessionId, body),
    decideAndApply: (agent: LiveAgent | undefined, firstStep: boolean) => controller.decideAndApply(agent, firstStep),
  }
}

export default { name, inject, Config, apply }

export { name, NS, Config, DEFAULT_CONFIG, normalizeConfig, DEFAULT_WEIGHTS, SKIP_EFFORTS, LOG_PREFIX }
export type { PluginConfig }
export { normalizeWeights, normalizeWeightsOver, leastTier, drawWeighted }
export { decideWeighted, applySelection, SELECT_RETRIES }
export type { CurrentSelection, LiveAgent, StepController, SessionStore, SessionPatch, AgentState }
export { formatDecision, createLogger, createStats, SILENT_LOGGER, pluginLogger }
export type { PluginLogger, Sink }
export { resolveEffort, isThinkingOff, syncThinkingExtension, capabilityKey, createCapabilityTable }
export type { CapabilityTable, LlmService }
export { forward, forwardProduced, isChunkStream }
export type { ChunkStream }
export { STATE_KEY, stateOf, consumeSelfSelection, manualEffortOf, noteManualEffort, noteAppliedEffort }
export { handleSessionEvent, isToolFailure, isHumanMessage, hasNonZeroExit }
export { createSessionStore, createController, sessionIdOf, registerRoutes }
export { mountPersistence, createPersistence, SESSIONS_DOMAIN }
export { createAgentLookup, registerAgentHooks, registerStreamHook }
