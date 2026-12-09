/**
 * Per-model, per-session state.
 *
 * One map, keyed by `provider/model`. Each entry is a MODEL NODE: the global
 * default every new conversation starts from, its own recency, and the
 * per-conversation overrides created lazily under it.
 *
 * A read walks `session → model → dynamic init` (see `profile.ts`). A write
 * updates BOTH layers: the conversation keeps its own record, and the model
 * default becomes the value a future conversation starts from. Conversations that
 * already customized this model keep their own record untouched.
 *
 * Size limits are NOT enforced here: they are applied once, to the loaded
 * document, by `state-file.ts#applyLimits`.
 */

import type {
  DrawRecord,
  LastDecision,
  ModelNode,
  ModelProfile,
  SessionEntry,
  SessionMode,
  SessionTierHits,
  TierId,
} from '../shared/types.ts'
import {
  isTier,
  modelKeyOf,
  resolveProfile,
  type ResolveContext,
  type ResolvedProfile,
  type StoreDefaults,
} from './profile.ts'

export { isTier, modelKeyOf, resolveProfile }
export type { ResolveContext, ResolvedProfile, StoreDefaults }

/** One partial edit of a session's state, for one model. */
export interface SessionPatch {
  stochasticActive?: boolean
  weights?: Record<string, number>
  /** Per-session tier for a first step. */
  firstTurnEffort?: TierId
  /** Per-session tier for a step after a failed tool. */
  toolErrorEffort?: TierId
  /** Count one draw and remember it as the session's last decision. */
  record?: DrawRecord
}

/** Untouched conversations remembered only for their draw counters. */
interface RuntimeState {
  lastEffort: TierId | null
  lastReason: SessionEntry['lastReason']
  lastRoll: number | null
  draws: number
  /**
   * `modelKey → tier → hits`, plus the model order (most recently used first).
   *
   * Keyed by model because tier vocabularies differ between models: merging them
   * would report tiers the current model cannot even offer.
   */
  hits: Map<string, Map<string, number>>
  /** Model keys in the order they were last used, newest first. */
  order: string[]
}

/** The plugin-owned session store. */
export interface SessionStore {
  /** @returns the effective state of one session on one model. */
  read(id: string, modelKey?: string, context?: ResolveContext): SessionEntry
  /** @returns the sampling mode of one session on one model. */
  mode(id: string, modelKey: string | undefined, context?: ResolveContext): SessionMode
  /** Merge a partial patch into one session's record, and into the model default. */
  patch(id: string, modelKey: string | undefined, patch: SessionPatch, context?: ResolveContext): SessionEntry
  /** Forget every stored record, model defaults included. */
  clear(): void
  /** Update the defaults a model without a stored profile falls back to. */
  setDefaults(next: StoreDefaults): void
  /** The last decision applied anywhere, for the stats card. */
  lastDecision(): LastDecision | null
  /** Remember the decision that was just applied. */
  remember(decision: LastDecision | null): void
  /** Every model node, as stored. */
  modelNodes(): Record<string, ModelNode>
  /** Replace every model node (loading a file, or clearing). */
  loadModels(nodes: Record<string, ModelNode>): void

  /**
   * Record that a conversation actually used a model for a draw.
   *
   * Refreshes the recency of the model node and of that conversation's record
   * when one exists. Memory only: the next configuration change writes it out.
   */
  touch(sessionId: string, modelKey: string): void
  /**
   * Which tier one conversation actually landed on, per model, most recently
   * used first.
   * @param sessionId - the conversation.
   * @returns the breakdown, empty when the conversation never sampled.
   */
  hits(sessionId: string): SessionTierHits
  /**
   * Replace one conversation's hit breakdown, e.g. after replaying its session
   * log on startup. Restoring never overwrites a breakdown the live process
   * already accumulated.
   * @param sessionId - the conversation.
   * @param hits - the restored breakdown.
   */
  restoreHits(sessionId: string, hits: SessionTierHits): void
  /** @returns the `provider/model` key of a selection. */
  keyOf(provider: string | undefined, model: string | undefined): string
}

/**
 * The plugin-owned session store.
 * @param defaults - the normalized config's plugin-wide defaults.
 * @returns the store.
 */
export function createSessionStore(defaults: StoreDefaults = {}): SessionStore {
  /** Every model node, keyed by `provider/model`. */
  let nodes: Record<string, ModelNode> = {}
  /**
   * Per-conversation sampling flag.
   *
   * The switch belongs to the CONVERSATION, not to one model's record: a user who
   * turned sampling on keeps it when they change models, instead of having to
   * re-enable it on every route they try.
   */
  const sessionFlags = new Map<string, boolean>()
  /** Per-conversation runtime counters, never persisted: a draw is not a preference. */
  const runtime = new Map<string, RuntimeState>()
  let last: LastDecision | null = null

  const currentDefaults: Required<StoreDefaults> = {
    // A conversation nobody configured is NOT sampling: it follows the plugin
    // default, which starts at `false`, so an untouched conversation keeps the
    // tier the user picked. Only an explicit switch turns sampling on.
    stochasticActive: defaults.stochasticActive ?? false,
    weights: { ...(defaults.weights ?? {}) },
    firstTurnEffort: defaults.firstTurnEffort ?? 'max',
    toolErrorEffort: defaults.toolErrorEffort ?? 'high',
    weightInitMode: defaults.weightInitMode ?? 'equal',
  }

  const resolve = (sessionId: string, modelKey: string, context?: ResolveContext): ResolvedProfile => resolveProfile(
    {
      node: modelKey === '' ? undefined : nodes[modelKey],
      sessionId,
      stochasticActive: sessionFlags.get(sessionId),
    },
    currentDefaults,
    context,
  )

  const entryOf = (sessionId: string, modelKey: string, context?: ResolveContext): SessionEntry => {
    const profile = resolve(sessionId, modelKey, context)
    const counters = runtime.get(sessionId)
    return {
      id: sessionId,
      stochasticActive: profile.stochasticActive,
      weights: { ...profile.weights },
      firstTurnEffort: profile.firstTurnEffort,
      toolErrorEffort: profile.toolErrorEffort,
      overridden: profile.source === 'session',
      source: profile.source,
      lastEffort: counters?.lastEffort ?? null,
      lastReason: counters?.lastReason ?? null,
      lastRoll: counters?.lastRoll ?? null,
      draws: counters?.draws ?? 0,
    }
  }

  return {
    restoreHits(sessionId, restored) {
      const id = String(sessionId ?? '')
      if (id === '' || restored.models.length === 0) return
      const existing = runtime.get(id)
      // The live process is authoritative: replaying a log must not undo draws
      // that happened after it started.
      if (existing !== undefined && existing.draws > 0) return
      const hits = new Map<string, Map<string, number>>()
      const order: string[] = []
      for (const model of restored.models) {
        const tiers = new Map<string, number>()
        for (const [tier, count] of Object.entries(model.tiers ?? {})) {
          if (typeof count === 'number' && count > 0) tiers.set(tier, count)
        }
        if (tiers.size === 0) continue
        hits.set(model.modelKey, tiers)
        order.push(model.modelKey)
      }
      if (order.length === 0) return
      runtime.set(id, {
        lastEffort: existing?.lastEffort ?? null,
        lastReason: existing?.lastReason ?? null,
        lastRoll: existing?.lastRoll ?? null,
        draws: [...hits.values()].reduce((sum, tiers) => sum + [...tiers.values()].reduce((a, b) => a + b, 0), 0),
        hits,
        order,
      })
    },
    keyOf: modelKeyOf,
    hits(sessionId) {
      const counters = runtime.get(String(sessionId ?? ''))
      if (counters === undefined) return { sessionId: String(sessionId ?? ''), models: [] }
      return {
        sessionId: String(sessionId ?? ''),
        // Most recently used first, so a popover can show the current model on
        // top and stop there when the conversation only ever used one.
        models: counters.order.map((modelKey) => {
          const tiers = counters.hits.get(modelKey) ?? new Map<string, number>()
          return {
            modelKey,
            tiers: Object.fromEntries(tiers),
            draws: [...tiers.values()].reduce((sum, count) => sum + count, 0),
          }
        }),
      }
    },
    read(id, modelKey, context) {
      return entryOf(String(id ?? ''), modelKey ?? '', context)
    },
    mode(id, modelKey, context) {
      const profile = resolve(String(id ?? ''), modelKey ?? '', context)
      return {
        stochasticActive: profile.stochasticActive,
        // An empty table is "no opinion": the sampler resolves it per model.
        weights: profile.weights,
        firstTurnEffort: profile.firstTurnEffort,
        toolErrorEffort: profile.toolErrorEffort,
      }
    },
    patch(id, modelKey, patch, context) {
      const sessionId = String(id ?? '')
      const key = modelKey ?? ''
      const previous = runtime.get(sessionId)
      const counters: RuntimeState = previous === undefined
        ? { lastEffort: null, lastReason: null, lastRoll: null, draws: 0, hits: new Map(), order: [] }
        : { ...previous, hits: new Map(previous.hits), order: [...previous.order] }
      if (patch.record !== undefined) {
        counters.draws += 1
        counters.lastEffort = patch.record.effort ?? null
        counters.lastReason = patch.record.reason ?? null
        counters.lastRoll = typeof patch.record.roll === 'number' ? patch.record.roll : null
        // Count which tier this step really ran at, under the model it ran on.
        const tier = typeof patch.record.effort === 'string' ? patch.record.effort : null
        if (tier !== null && key !== '') {
          const perTier = new Map(counters.hits.get(key) ?? [])
          perTier.set(tier, (perTier.get(tier) ?? 0) + 1)
          counters.hits.set(key, perTier)
          counters.order = [key, ...counters.order.filter((entry) => entry !== key)]
        }
        runtime.set(sessionId, counters)
      }
      // A draw is not a preference: it updates the counters and nothing else.
      const configures = typeof patch.stochasticActive === 'boolean'
        || patch.weights !== undefined
        || isTier(patch.firstTurnEffort)
        || isTier(patch.toolErrorEffort)
      // The sampling switch is remembered per conversation, even when the model
      // key is unknown: switching models must not lose it.
      if (typeof patch.stochasticActive === 'boolean') sessionFlags.set(sessionId, patch.stochasticActive)
      if (!configures || key === '') return entryOf(sessionId, key, context)

      // Start from what the conversation currently resolves to, then apply the
      // patch: the written record is a complete profile, not a diff.
      const current = resolve(sessionId, key, context)
      const next: ModelProfile = {
        stochasticActive: current.stochasticActive,
        weights: { ...current.weights },
        firstTurnEffort: current.firstTurnEffort,
        toolErrorEffort: current.toolErrorEffort,
      }
      if (typeof patch.stochasticActive === 'boolean') next.stochasticActive = patch.stochasticActive
      // A patch REPLACES the table: the panel sends the model's complete tier list
      // on every drag, and merging would keep stale keys from a previous model.
      if (patch.weights !== undefined) next.weights = { ...patch.weights }
      if (isTier(patch.firstTurnEffort)) next.firstTurnEffort = patch.firstTurnEffort
      if (isTier(patch.toolErrorEffort)) next.toolErrorEffort = patch.toolErrorEffort

      // Double write: the conversation keeps its own record, and the model default
      // becomes what a future conversation starts from.
      const stamp = Date.now()
      const existing = nodes[key]
      nodes = {
        ...nodes,
        [key]: {
          ...next,
          updatedAt: stamp,
          sessions: { ...(existing?.sessions ?? {}), [sessionId]: { ...next, updatedAt: stamp } },
        },
      }
      return entryOf(sessionId, key, context)
    },
    clear() {
      nodes = {}
      sessionFlags.clear()
      runtime.clear()
    },
    setDefaults(next) {
      if (typeof next?.stochasticActive === 'boolean') currentDefaults.stochasticActive = next.stochasticActive
      if (next?.weights !== undefined) currentDefaults.weights = { ...next.weights }
      if (isTier(next?.firstTurnEffort)) currentDefaults.firstTurnEffort = next.firstTurnEffort
      if (isTier(next?.toolErrorEffort)) currentDefaults.toolErrorEffort = next.toolErrorEffort
      if (next?.weightInitMode !== undefined) currentDefaults.weightInitMode = next.weightInitMode
    },
    lastDecision() {
      return last
    },
    remember(decision) {
      last = decision
    },
    modelNodes() {
      return { ...nodes }
    },
    loadModels(loaded) {
      nodes = { ...loaded }
      // Rebuild the per-conversation flags from whatever the file holds: a
      // conversation that had sampling on for any model keeps it on.
      sessionFlags.clear()
      for (const node of Object.values(loaded)) {
        for (const [sessionId, profile] of Object.entries(node.sessions)) {
          if (typeof profile.stochasticActive === 'boolean') sessionFlags.set(sessionId, profile.stochasticActive)
        }
      }
    },

    touch(sessionId, modelKey) {
      const node = modelKey === '' ? undefined : nodes[modelKey]
      if (node === undefined) return
      const stamp = Date.now()
      const session = node.sessions[sessionId]
      nodes = {
        ...nodes,
        [modelKey]: {
          ...node,
          updatedAt: stamp,
          // Only a record that already exists is refreshed: using a model must
          // not create a conversation override out of thin air.
          sessions: session === undefined
            ? node.sessions
            : { ...node.sessions, [sessionId]: { ...session, updatedAt: stamp } },
        },
      }
    },
  }
}
