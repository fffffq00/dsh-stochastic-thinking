/**
 * Per-model, per-session state: the Stochastic switch, the tier weights, the two
 * forced tiers, the last draw and the per-session draw counter.
 *
 * State is stored in TWO layers, both keyed by `provider/model`:
 *   - **model defaults** — one profile per model, shared by every conversation;
 *   - **session overrides** — one profile per (conversation, model), created
 *     lazily the first time that conversation actually customizes the model.
 *
 * A read walks `session → model → dynamic init` (see `profile.ts`). A write
 * updates BOTH layers: the conversation keeps its own record, and the model
 * default becomes the value a future conversation starts from. Conversations that
 * already customized this model keep their own record untouched.
 */

import type { DrawRecord, LastDecision, ModelProfile, SessionEntry, SessionMode, TierId } from '../shared/types.ts'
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

/** How many conversations keep a per-model record before the least recent is dropped. */
export const SESSION_LIMIT = 100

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

/** One conversation's records, as the storage layer hands them over. */
export interface StoredSessionRecord {
  updatedAt: number
  models: Record<string, ModelProfile>
}

/** Untouched conversations remembered only for their draw counters. */
interface RuntimeState {
  lastEffort: TierId | null
  lastReason: SessionEntry['lastReason']
  lastRoll: number | null
  draws: number
}

/** The plugin-owned session store. */
export interface SessionStore {
  /** @returns the effective state of one session on one model. */
  read(id: string, modelKey?: string, context?: ResolveContext): SessionEntry
  /** @returns the sampling mode of one session on one model. */
  mode(id: string, modelKey: string | undefined, context?: ResolveContext): SessionMode
  /** Merge a partial patch into one session's record, and into the model default. */
  patch(id: string, modelKey: string | undefined, patch: SessionPatch, context?: ResolveContext): SessionEntry
  /** Forget every per-session override, keeping the model defaults. */
  clear(): void
  /** @returns every conversation holding its own record. */
  entries(): SessionEntry[]
  /** Update the defaults a model without a stored profile falls back to. */
  setDefaults(next: StoreDefaults): void
  /** The last decision applied anywhere, for the stats card. */
  lastDecision(): LastDecision | null
  /** Remember the decision that was just applied. */
  remember(decision: LastDecision | null): void
  /** Every model default, as stored. */
  modelProfiles(): Record<string, ModelProfile>
  /** Replace the stored model defaults (loading a file). */
  loadModels(profiles: Record<string, ModelProfile>): void
  /** Replace the stored session records (loading a file), keeping the counters. */
  loadSessions(records: Record<string, StoredSessionRecord>): void
  /** A snapshot of every conversation record, ready to be written. */
  sessionRecords(): Record<string, StoredSessionRecord>
  /** Drop a model everywhere: its default and every conversation's copy of it. */
  dropModel(modelKey: string): void
  /** Drop one conversation's own record for one model (the "restore" action). */
  dropSessionModel(sessionId: string, modelKey: string): void
  /** @returns the `provider/model` key of a selection. */
  keyOf(provider: string | undefined, model: string | undefined): string
}

/**
 * The plugin-owned session store.
 * @param defaults - the normalized config's plugin-wide defaults.
 * @returns the store.
 */
export function createSessionStore(defaults: StoreDefaults = {}): SessionStore {
  /** Model defaults, shared by every conversation. */
  let models: Record<string, ModelProfile> = {}
  /** Per-conversation records. Insertion order IS the LRU order (oldest first). */
  let sessions = new Map<string, StoredSessionRecord>()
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
      session: modelKey === '' ? undefined : sessions.get(sessionId)?.models[modelKey],
      model: modelKey === '' ? undefined : models[modelKey],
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

  /** Drop the least recently written conversations until the limit holds. */
  const evict = (): void => {
    while (sessions.size > SESSION_LIMIT) {
      // Insertion order is the write order: the first key is the least recent.
      const oldest = sessions.keys().next().value
      if (oldest === undefined) return
      sessions.delete(oldest)
    }
  }

  /** Write one conversation's model record, refreshing its LRU position. */
  const writeSession = (sessionId: string, modelKey: string, profile: ModelProfile): void => {
    const existing = sessions.get(sessionId)
    // Re-insert so Map order keeps matching recency.
    sessions.delete(sessionId)
    sessions.set(sessionId, {
      updatedAt: Date.now(),
      models: { ...(existing?.models ?? {}), [modelKey]: profile },
    })
    evict()
  }

  return {
    keyOf: modelKeyOf,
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
      const counters = { ...(runtime.get(sessionId) ?? { lastEffort: null, lastReason: null, lastRoll: null, draws: 0 }) }
      if (patch.record !== undefined) {
        counters.draws += 1
        counters.lastEffort = patch.record.effort ?? null
        counters.lastReason = patch.record.reason ?? null
        counters.lastRoll = typeof patch.record.roll === 'number' ? patch.record.roll : null
        runtime.set(sessionId, counters)
      }
      // A draw is not a preference: it updates the counters and nothing else.
      const configures = typeof patch.stochasticActive === 'boolean'
        || patch.weights !== undefined
        || isTier(patch.firstTurnEffort)
        || isTier(patch.toolErrorEffort)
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

      // Double write: this conversation keeps its own record, and the model
      // default becomes what a future conversation starts from.
      const stamp = Date.now()
      writeSession(sessionId, key, { ...next, updatedAt: stamp })
      models = { ...models, [key]: { ...next, updatedAt: stamp } }
      return entryOf(sessionId, key, context)
    },
    clear() {
      sessions = new Map()
      models = {}
      runtime.clear()
    },
    entries() {
      const keys = new Set([...sessions.keys(), ...runtime.keys()])
      return [...keys].map((sessionId) => {
        const modelKey = Object.keys(sessions.get(sessionId)?.models ?? {})[0] ?? ''
        return entryOf(sessionId, modelKey)
      })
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
    modelProfiles() {
      return { ...models }
    },
    loadModels(profiles) {
      models = { ...profiles }
    },
    loadSessions(records) {
      sessions = new Map()
      // Oldest first, so the Map order matches the file's recency order.
      for (const [sessionId, record] of Object.entries(records).sort((a, b) => a[1].updatedAt - b[1].updatedAt)) {
        sessions.set(sessionId, { updatedAt: record.updatedAt, models: { ...record.models } })
      }
      evict()
    },
    sessionRecords() {
      const out: Record<string, StoredSessionRecord> = {}
      for (const [sessionId, record] of sessions) out[sessionId] = { updatedAt: record.updatedAt, models: { ...record.models } }
      return out
    },
    dropModel(modelKey) {
      if (!isTier(modelKey)) return
      if (models[modelKey] !== undefined) {
        const { [modelKey]: _dropped, ...rest } = models
        models = rest
      }
      for (const [sessionId, record] of [...sessions]) {
        if (record.models[modelKey] === undefined) continue
        const { [modelKey]: _dropped, ...rest } = record.models
        sessions.set(sessionId, { updatedAt: record.updatedAt, models: rest })
      }
    },
    dropSessionModel(sessionId, modelKey) {
      const record = sessions.get(sessionId)
      if (record === undefined || !isTier(modelKey) || record.models[modelKey] === undefined) return
      const { [modelKey]: _dropped, ...rest } = record.models
      if (Object.keys(rest).length === 0) sessions.delete(sessionId)
      else sessions.set(sessionId, { updatedAt: Date.now(), models: rest })
    },
  }
}
