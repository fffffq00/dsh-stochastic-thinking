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

import type { SessionTierHits, StatePayload } from '../shared/types.ts'
import { normalizeWeights, normalizeWeightsOver, leastTier, drawWeighted } from '../shared/math.ts'
import { Config, DEFAULT_CONFIG, DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL, mountSettingsBridge, normalizeConfig, positiveInt, type PluginConfig, type SettingsHost } from './config.ts'
import { capabilityKey, createCapabilityTable, isThinkingOff, resolveEffort, syncThinkingExtension, type CapabilityTable, type LlmService } from './effort.ts'
import { createLogger, createStats, createWarning, formatDecision, pluginLogger, SILENT_LOGGER } from './log.ts'
import type { PluginLogger, Sink } from './log.ts'
import { decideWeighted, applySelection, SELECT_RETRIES } from './sampler.ts'
import type { CurrentSelection } from './sampler.ts'
import { createSessionStore, modelKeyOf } from './store.ts'
import { resolveProfile } from './profile.ts'
import type { SessionPatch, SessionStore } from './store.ts'
import { createController, sessionIdOf } from './controller.ts'
import type { LiveAgent, StepController } from './controller.ts'
import { STATE_KEY, consumeSelfSelection, handleSessionEvent, hasNonZeroExit, isHumanMessage, isToolFailure, manualEffortOf, noteAppliedEffort, noteManualEffort, noteSelection, stateOf } from './session-state.ts'
import type { AgentState } from './session-state.ts'
import { createAgentLookup, registerAgentHooks, registerStreamHook } from './hooks.ts'
import { applyHitEvent, emptyHitState, hitStateSchema, hitsOf, PROJECTION_KEY, type HitProjectionState } from './hit-projection.ts'
import { forward, forwardProduced, isChunkStream } from './stream.ts'
import type { ChunkStream } from './stream.ts'
import { registerRoutes } from './routes.ts'
import { createPersistence, restorePersistence } from './persistence.ts'
import { hostExport } from './host-module.ts'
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
  const sessions = createSessionStore({ weightInitMode: config.weightInitMode })
  // Every line goes through the host's own logger, exactly like DSH's plugins:
  // nothing here writes to stdout.
  const log: Sink = createLogger(config.log, pluginLogger(host, NS))
  // Warnings bypass the `log` switch: a broken counter must be visible in the
  // default configuration, which is the one everyone runs.
  const warn: Sink = createWarning(pluginLogger(host, NS))
  // Load the state file once, before anything can read a profile. A corrupt file
  // is moved aside and rebuilt inside `restorePersistence`; this never throws.
  // The caps are NOT applied here: they are applied whenever the file is written.
  const loaded = restorePersistence(sessions, { log: (line) => log(line) })
  const durable = createPersistence(sessions, {
    limits: { maxModels: config.maxModels, maxSessionsPerModel: config.maxSessionsPerModel },
    log: (line) => log(line),
  })
  const stats = createStats()
  /**
   * Resolve an optional service WITHOUT touching the context property.
   *
   * Cordis installs a getter per injectable service that THROWS
   * (`cannot get property "x" without inject`) when the plugin did not declare it
   * in `inject`. Reading `ctx.x` to probe for it — even behind a truthiness check,
   * because the getter throws before returning — is therefore fatal at startup.
   * `ctx.get(name)` is the supported probe: it answers `undefined` for a service
   * this fiber never declared.
   */
  const service = <T>(serviceName: string): T | undefined => {
    try {
      const resolved = host.get?.(serviceName) as T | undefined
      return resolved ?? undefined
    } catch {
      return undefined
    }
  }
  const capabilities = createCapabilityTable(() => service<LlmService>('llm'))
  const lookupAgent = createAgentLookup({ getAgents: () => service<{ get?: (id: string) => unknown; list?: () => ReadonlyArray<unknown> }>('agents') })
  const writeConfig = mountSettingsBridge(host, config)

  /**
   * The host's `appendPluginRecord`, resolved in the background at load.
   *
   * `apply()` is synchronous, so the module load is kicked off and its result
   * published when it lands; the controller reads it through `recordWriter()`
   * at commit time. A miss is reported once, and only costs the durable copy of
   * the breakdown — the in-memory counters keep serving the live turn.
   */
  let recordWriter: unknown
  const recordWriterReady = hostExport('appendPluginRecord').then((found) => {
    recordWriter = found
  })
  // Keep the settings form's copy of the writable defaults in step with the
  // config, so the settings page and the composer never disagree.
  ctx.on('llm/models-updated', () => { syncForm() })
  ctx.on('llm/adapters-updated', () => { syncForm() })
  /** Mirror the current config into the settings form. */
  function syncForm(): void {
    writeConfig({
      enabled: config.enabled,
      weightInitMode: config.weightInitMode,
      maxModels: config.maxModels,
      maxSessionsPerModel: config.maxSessionsPerModel,
      log: config.log,
    })
  }
  /**
   * The registered hit projection, once the framework hands back a handle.
   *
   * Reading is synchronous through `stateOf(session)`, which is what the
   * controller needs on the step hot path. Until registration resolves (and on
   * hosts without the projection service) the breakdown simply reads as empty
   * and the in-memory counters still serve the live turn.
   */
  let hitProjection: { stateOf(session: unknown): unknown } | undefined
  const hitsOfSession = (sessionId: string, session: unknown): SessionTierHits | undefined => {
    if (hitProjection === undefined || session === undefined || session === null) return undefined
    try {
      return hitsOf(sessionId, hitProjection.stateOf(session) as HitProjectionState)
    } catch {
      return undefined
    }
  }
  const controller = createController({
    config,
    sessions,
    stats,
    capabilities,
    log,
    warn,
    // Read lazily: the module load is still in flight on the first steps.
    recordWriter: () => recordWriter,
    hitsOfSession,
    agentOf: lookupAgent,
    // Every user edit is written through to the state file, debounced.
    persist: () => durable.save(),
  })
  void recordWriterReady.then(() => {
    if (recordWriter === undefined) {
      warn(`${LOG_PREFIX} draw history will not reach the session log: the host session module was not reachable`)
    }
  })
  const hooks = {
    lookupAgent,
    controller,
    store: sessions,
    extensionEnabled: (): boolean => config.enabled,
    detachStochastic: (sessionId: string): void => {
      const agent = lookupAgent(sessionId)
      const current = (() => {
        try {
          return agent?.model?.current?.()
        } catch {
          return undefined
        }
      })()
      sessions.patch(sessionId, modelKeyOf(current?.provider, current?.model), { stochasticActive: false })
      durable.save()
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
        // Clearing publishes an EMPTY document: memory and disk both forget every
        // model and conversation, and the file itself is never unlinked.
        reset: () => durable.clear(),
      })
      if (scope.effect === undefined) {
        mount()
        return
      }
      scope.effect(mount, `${NS}: state routes`)
    })
  }

  // Register the hit projection. The framework owns the subscription and the
  // replay on resume, which is why the breakdown survives a restart without the
  // plugin reading the log itself (those readers are deprecated).
  void Promise.resolve().then(async () => {
    const registry = service<{ register?: (definition: unknown) => unknown }>('sessionProjections')
    if (registry === undefined || typeof registry.register !== 'function') return
    try {
      const handle = await registry.register({
        key: PROJECTION_KEY,
        stateSchema: hitStateSchema,
        init: () => emptyHitState(),
        apply: applyHitEvent,
        stateVersion: 1,
      })
      hitProjection = handle as { stateOf(session: unknown): unknown }
    } catch (error) {
      log(`${LOG_PREFIX} could not register the hit projection: ${String((error as Error)?.message ?? error)}`)
    }
  })

  // Prime the capability table and keep it fresh; the hot path reads it synchronously.
  void Promise.resolve().then(() => capabilities.refresh())
  ctx.on('llm/models-updated', () => { void capabilities.refresh() })
  ctx.on('llm/adapters-updated', () => { void capabilities.refresh() })

  // Write whatever is pending before the fiber goes away. A context without
  // `effect` (a test double, or an older host) simply has no teardown hook; the
  // debounced write still lands on its own. The state file is NEVER deleted here:
  // unloading the plugin must not destroy the user's saved models.
  if (typeof (host as { effect?: unknown }).effect === 'function') {
    ctx.effect(() => () => durable.flush(), `${NS}: flush state`)
  }

  log(`${LOG_PREFIX} loaded: init=${config.weightInitMode} max=${config.maxModels}/${config.maxSessionsPerModel} log=${config.log} state=${durable.path}${loaded.created ? ' (new)' : ''}`)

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
export { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL, positiveInt }
export type { PluginConfig }
export { normalizeWeights, normalizeWeightsOver, leastTier, drawWeighted }
export { decideWeighted, applySelection, SELECT_RETRIES }
export type { CurrentSelection, LiveAgent, StepController, SessionStore, SessionPatch, AgentState }
export { formatDecision, createLogger, createWarning, createStats, SILENT_LOGGER, pluginLogger }
export type { PluginLogger, Sink }
export { resolveEffort, isThinkingOff, syncThinkingExtension, capabilityKey, createCapabilityTable }
export type { CapabilityTable, LlmService }
export { forward, forwardProduced, isChunkStream }
export type { ChunkStream }
export { STATE_KEY, stateOf, consumeSelfSelection, manualEffortOf, noteManualEffort, noteAppliedEffort, noteSelection }
export { handleSessionEvent, isToolFailure, isHumanMessage, hasNonZeroExit }
export { createSessionStore, createController, sessionIdOf, registerRoutes, modelKeyOf, resolveProfile }
export { appendDraw, drawOf, drawsOf, foldDraws, isDrawEvent, withRecordWriter, RECORD_TYPE, RECORD_WRITER } from './draw-log.ts'
export { PROJECTION_KEY, applyHitEvent, emptyHitState, hitStateSchema, hitsOf, parseHitState } from './hit-projection.ts'
export type { HitProjectionState, ProjectionModelState } from './hit-projection.ts'
export type { DrawEvent, RecordWriter } from './draw-log.ts'
export { createPersistence, restorePersistence, loadState, parseState, writeStateNow, emptyState, statePath, dshHome, FILE_NAME, DEBOUNCE_MS, applyLimits } from './persistence.ts'
export type { StateFile, StateLimits, LoadResult, Persistence } from './persistence.ts'
export { createAgentLookup, registerAgentHooks, registerStreamHook }
export { hostExport, hostModuleCandidates } from './host-module.ts'
