/**
 * Per-model, per-session state: one map keyed by `provider/model`, each entry a
 * MODEL NODE holding the default every new conversation starts from, its own
 * recency, and the per-conversation overrides created lazily under it.
 *
 * A read walks `session → model → dynamic init` (see `profile.ts`); a write
 * updates BOTH layers, and a conversation that already customized this model
 * keeps its own record untouched.
 *
 * Draw statistics are NOT kept here: they fold the session log (`hits.ts`), so a
 * draw never reaches these nodes and never becomes a preference.
 *
 * Size limits are NOT enforced here: they are applied once, to the loaded
 * document, by `state-file.ts#applyLimits`.
 */

import type {
  DrawRecord,
  LastDecision,
  ModelNode,
  ModelProfile,
  PityRule,
  SessionEntry,
  SessionMode,
  TierId,
} from '../shared/types.ts'
import { DEFAULT_PITY, normalizePity } from '../shared/types.ts'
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

export interface SessionPatch {
  stochasticActive?: boolean
  weights?: Record<string, number>
  firstTurnEffort?: TierId
  toolErrorEffort?: TierId
  pity?: PityRule
  /** Accepted for compatibility; a draw no longer records anything in the store. */
  record?: DrawRecord
}

export interface SessionStore {
  read(id: string, modelKey?: string, context?: ResolveContext): SessionEntry
  mode(id: string, modelKey: string | undefined, context?: ResolveContext): SessionMode
  /** Merge a partial patch into one session's record, and into the model default. */
  patch(id: string, modelKey: string | undefined, patch: SessionPatch, context?: ResolveContext): SessionEntry
  clear(): void
  setDefaults(next: StoreDefaults): void
  lastDecision(): LastDecision | null
  remember(decision: LastDecision | null): void
  modelNodes(): Record<string, ModelNode>
  loadModels(nodes: Record<string, ModelNode>): void

  /** Refresh recency; memory only, the next configuration change writes it out. */
  touch(sessionId: string, modelKey: string): void
  keyOf(provider: string | undefined, model: string | undefined): string
}

export function createSessionStore(defaults: StoreDefaults = {}): SessionStore {
  let nodes: Record<string, ModelNode> = {}
  /**
   * The switch belongs to the CONVERSATION, not to one model's record: a user who
   * turned sampling on keeps it when they change models.
   */
  const sessionFlags = new Map<string, boolean>()
  let last: LastDecision | null = null

  const currentDefaults: Required<StoreDefaults> = {
    // An untouched conversation keeps the tier the user picked; only an explicit
    // switch turns sampling on.
    stochasticActive: defaults.stochasticActive ?? false,
    weights: { ...(defaults.weights ?? {}) },
    firstTurnEffort: defaults.firstTurnEffort ?? 'max',
    toolErrorEffort: defaults.toolErrorEffort ?? 'high',
    pity: normalizePity(defaults.pity ?? DEFAULT_PITY),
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
    return {
      id: sessionId,
      stochasticActive: profile.stochasticActive,
      weights: { ...profile.weights },
      firstTurnEffort: profile.firstTurnEffort,
      toolErrorEffort: profile.toolErrorEffort,
      pity: profile.pity,
      overridden: profile.source === 'session',
      source: profile.source,
    }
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
        // Concrete tier table generated on activation; no "no opinion" table here.
        weights: profile.weights,
        firstTurnEffort: profile.firstTurnEffort,
        toolErrorEffort: profile.toolErrorEffort,
        pity: profile.pity,
      }
    },
    patch(id, modelKey, patch, context) {
      const sessionId = String(id ?? '')
      const key = modelKey ?? ''
      const configures = typeof patch.stochasticActive === 'boolean'
        || patch.weights !== undefined
        || isTier(patch.firstTurnEffort)
        || isTier(patch.toolErrorEffort)
        || patch.pity !== undefined
      // Remembered even when the model key is unknown: a model switch keeps it.
      if (typeof patch.stochasticActive === 'boolean') sessionFlags.set(sessionId, patch.stochasticActive)
      if (!configures || key === '') return entryOf(sessionId, key, context)

      // Start from the resolved profile: the written record is complete, not a diff.
      const current = resolve(sessionId, key, context)
      const next: ModelProfile = {
        stochasticActive: current.stochasticActive,
        weights: { ...current.weights },
        firstTurnEffort: current.firstTurnEffort,
        toolErrorEffort: current.toolErrorEffort,
        pity: { ...current.pity },
      }
      if (typeof patch.stochasticActive === 'boolean') next.stochasticActive = patch.stochasticActive
      // A patch REPLACES the table: the panel sends the model's complete tier list
      // on every drag, and merging would keep stale keys from a previous model.
      if (patch.weights !== undefined) next.weights = { ...patch.weights }
      if (isTier(patch.firstTurnEffort)) next.firstTurnEffort = patch.firstTurnEffort
      if (isTier(patch.toolErrorEffort)) next.toolErrorEffort = patch.toolErrorEffort
      // A rule is one value, so the patch REPLACES it whole: a partial merge would
      // keep `enabled` from a rule the user just turned off with a new streak.
      if (patch.pity !== undefined) next.pity = normalizePity(patch.pity)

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
    },
    setDefaults(next) {
      if (typeof next?.stochasticActive === 'boolean') currentDefaults.stochasticActive = next.stochasticActive
      if (next?.weights !== undefined) currentDefaults.weights = { ...next.weights }
      if (isTier(next?.firstTurnEffort)) currentDefaults.firstTurnEffort = next.firstTurnEffort
      if (isTier(next?.toolErrorEffort)) currentDefaults.toolErrorEffort = next.toolErrorEffort
      if (next?.pity !== undefined) currentDefaults.pity = normalizePity(next.pity)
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
      // Rebuild the flags from whatever the file holds: a conversation that had
      // sampling on for any model keeps it on.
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
          // Only an existing record is refreshed: using a model must not create a
          // conversation override out of thin air.
          sessions: session === undefined
            ? node.sessions
            : { ...node.sessions, [sessionId]: { ...session, updatedAt: stamp } },
        },
      }
    },
  }
}
