/**
 * dsh-stochastic-thinking — server half: each model step draws one reasoning
 * tier from the session's weight table and writes it into the durable model
 * selection. Only assembly lives here.
 */

import type { Context } from '@deepseek-ai/cordis'

import type { StatePayload } from '../shared/types.ts'
import { normalizeWeights, normalizeWeightsOver, leastTier, drawWeighted } from '../shared/math.ts'
import { Config, DEFAULT_CONFIG, DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL, mountSettingsBridge, normalizeConfig, positiveInt, type PluginConfig, type SettingsHost } from './config.ts'
import { createCapabilityTable, isThinkingOff, resolveEffort, syncThinkingExtension, type CapabilityTable, type LlmService } from './effort.ts'
import { createLogger, createStats, formatDecision, pluginLogger, SILENT_LOGGER } from './log.ts'
import type { PluginLogger, Sink } from './log.ts'
import { decideWeighted, applySelection, SELECT_RETRIES } from './sampler.ts'
import { assertConfigMatchesOffered } from './config-check.ts'
import type { CurrentSelection } from './sampler.ts'
import { createSessionStore, modelKeyOf } from './store.ts'
import { resolveProfile } from './profile.ts'
import type { SessionPatch, SessionStore } from './store.ts'
import { createController, sessionIdOf } from './controller.ts'
import { hitProjection } from './hits.ts'
import type { LiveAgent, StepController } from './controller.ts'
import { STATE_KEY, claimDraw, consumeSelfSelection, handleSessionEvent, hasNonZeroExit, isHumanMessage, isToolFailure, manualEffortOf, noteAppliedEffort, noteManualEffort, noteSelection, noteSelfSelection, stateOf, streakOf, noteStreak, resetStreak } from './session-state.ts'
import type { AgentState } from './session-state.ts'
import { createAgentLookup, registerAgentHooks, registerStreamHook } from './hooks.ts'
import { forward, forwardProduced, isChunkStream } from './stream.ts'
import type { ChunkStream } from './stream.ts'
import { registerRoutes } from './routes.ts'
import { createPersistence, restorePersistence } from './persistence.ts'
import type { WebServer } from './routes.ts'
import { DEFAULT_WEIGHTS, LOG_PREFIX, name, NS, SKIP_EFFORTS, DEFAULT_PITY, PITY_STREAK_CHOICES, PITY_MIN_STREAK, PITY_MAX_STREAK, normalizePity, resolveOfferedTier, resolveFirstTurnEffort, resolveToolErrorEffort, resolvePityFrom, resolvePityTo, isConfigConsistent } from '../shared/types.ts'
import type { PityRule, TierFallback } from '../shared/types.ts'

/** Services the plugin needs before it mounts. */
export const inject = ['llm', 'agents']

interface PluginRuntime {
  sessions: SessionStore
  stats: ReturnType<typeof createStats>
  controller: StepController
  statePayload: (sessionId: string) => Promise<StatePayload>
  applyStatePatch: (sessionId: string, body: unknown) => Promise<StatePayload>
  decideAndApply: (agent: LiveAgent | undefined, firstStep: boolean) => Promise<void>
}

interface PluginHost extends SettingsHost {
  llm?: LlmService
  webServer?: WebServer
  agents?: { get?: (id: string) => unknown; list?: () => ReadonlyArray<unknown> }
  logger?: unknown
}

export function apply(ctx: Context, rawConfig: unknown): PluginRuntime {
  const host = ctx as unknown as PluginHost
  const config = normalizeConfig(rawConfig)
  const sessions = createSessionStore({ weightInitMode: config.weightInitMode })
  // Every line goes through the host's own logger: nothing writes to stdout.
  const log: Sink = createLogger(config.log, pluginLogger(host, NS))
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
   * in `inject`. That applies to a computed read too (`ctx['x']`) — the Proxy
   * intercepts it the same way — so the ONLY safe probe is `ctx.get(name)`.
   */
  const service = <T>(serviceName: string): T | undefined => {
    try {
      return host.get?.(serviceName) as T | undefined
    } catch {
      return undefined
    }
  }
  const capabilities = createCapabilityTable(() => service<LlmService>('llm'))
  const lookupAgent = createAgentLookup({ getAgents: () => service<{ get?: (id: string) => unknown; list?: () => ReadonlyArray<unknown> }>('agents') })
  const writeConfig = mountSettingsBridge(host, config)
  // Keep the settings form in step with the config, so the settings page and the
  // composer never disagree.
  ctx.on('llm/models-updated', () => { syncForm() })
  ctx.on('llm/adapters-updated', () => { syncForm() })
  function syncForm(): void {
    writeConfig({
      enabled: config.enabled,
      weightInitMode: config.weightInitMode,
      maxModels: config.maxModels,
      maxSessionsPerModel: config.maxSessionsPerModel,
      log: config.log,
    })
  }
  // The plugin persists every tier it applies as a `model/selection` event, so a
  // projection over that event keeps the counts across a restart without any
  // plugin-owned record being written. The unit carries a `wire` block, so the
  // client reads the counts from the session baseline and the live push instead of
  // the server reading the projection back per request.
  const controller = createController({
    config,
    sessions,
    stats,
    capabilities,
    log,
    agentOf: lookupAgent,
    // Every user edit is written through to the state file, debounced.
    persist: () => durable.save(),
  })
  const hooks = {
    lookupAgent,
    controller,
    extensionEnabled: (): boolean => config.enabled,
    capabilities,
    sessions,
    assertConfig: assertConfigMatchesOffered,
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

  // The HTTP surface is optional: a host without a web server skips it.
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

  // A SCOPED injection is the Cordis way to depend on a service that may not
  // exist; reading `ctx.sessionProjections` directly would throw at mount time.
  ctx.inject(['sessionProjections'], (innerCtx: unknown) => {
    const registry = (innerCtx as { sessionProjections?: { register?: (definition: unknown) => unknown } }).sessionProjections
    const register = registry?.register
    if (typeof register !== 'function') return
    void Promise.resolve()
      // The host's `ProjectionDefinition` types `wire` as `never` for keys outside
      // its `SessionProjectionMap`; `acquire()` does not check the key at runtime
      // and the client declares the entry itself, so the assertion is what makes
      // the plugin's own key registrable.
      .then(() => register.call(registry, hitProjection as never))
      .catch((error: unknown) => {
        log(`${LOG_PREFIX} could not register the hit projection: ${String((error as Error)?.message ?? error)}`)
      })
  })

  // No capability cache and no refresh subscription: the adapter resolves tiers
  // from memory on every call, so asking it each time is both cheaper than
  // keeping a cache coherent and the only way to be right — the host publishes
  // no event when a user edits `reasoningEfforts`.

  // Write whatever is pending before the fiber goes away. The state file is NEVER
  // deleted here: unloading the plugin must not destroy the user's saved models.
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
export { DEFAULT_PITY, PITY_STREAK_CHOICES, PITY_MIN_STREAK, PITY_MAX_STREAK, normalizePity, resolveOfferedTier, resolveFirstTurnEffort, resolveToolErrorEffort, resolvePityFrom, resolvePityTo, isConfigConsistent }
export type { PityRule, TierFallback }
export { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL, positiveInt }
export type { PluginConfig }
export { normalizeWeights, normalizeWeightsOver, leastTier, drawWeighted }
export { decideWeighted, applySelection, SELECT_RETRIES }
export { assertConfigMatchesOffered } from './config-check.ts'
export type { CurrentSelection, LiveAgent, StepController, SessionStore, SessionPatch, AgentState }
export { formatDecision, createLogger, createStats, SILENT_LOGGER, pluginLogger }
export type { PluginLogger, Sink }
export { resolveEffort, isThinkingOff, syncThinkingExtension, createCapabilityTable }
export type { CapabilityTable, LlmService }
export { forward, forwardProduced, isChunkStream }
export type { ChunkStream }
export { STATE_KEY, stateOf, consumeSelfSelection, noteSelfSelection, claimDraw, manualEffortOf, noteManualEffort, noteAppliedEffort, noteSelection, streakOf, noteStreak, resetStreak }
export { handleSessionEvent, isToolFailure, isHumanMessage, hasNonZeroExit }
export { createSessionStore, createController, sessionIdOf, registerRoutes, modelKeyOf, resolveProfile }
export { createPersistence, restorePersistence, loadState, parseState, writeStateNow, emptyState, statePath, dshHome, FILE_NAME, DEBOUNCE_MS, applyLimits } from './persistence.ts'
export type { StateFile, StateLimits, LoadResult, Persistence } from './persistence.ts'
export { createAgentLookup, registerAgentHooks, registerStreamHook }
export { buildStatePayload, buildStatsPayload } from './payload.ts'
export { PROJECTION_KEY, applyHitEvent, emptyHitState, hitStateSchema, hitsOfProjection, hitProjection, hitViewSchema } from './hits.ts'
export type { ControllerDeps } from './controller.ts'
export type { HitModelState, HitState, HitModelView, HitView } from './hits.ts'
