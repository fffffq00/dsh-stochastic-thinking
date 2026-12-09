/**
 * The state document's shape, and the size limits applied to it.
 *
 * One file, two levels, both keyed by `provider/model`:
 *
 *     models: {
 *       "provider/model": {
 *         ...the model's global default profile,
 *         updatedAt: number,
 *         sessions: { "<sessionId>": { ...profile, updatedAt } }
 *       }
 *     }
 *
 * A model node carries the profile every new conversation starts from, plus the
 * overrides of the conversations that customized it. The limits are applied ONCE,
 * at startup, right after the file is loaded — never on the hot path, and never
 * against the live model catalog (a flaky provider list must not delete state).
 */

import type { ModelNode, ModelProfile, SessionModelEntry } from '../shared/types.ts'

/** The document on disk. */
export interface StateFile {
  version: number
  models: Record<string, ModelNode>
}

/** An empty document, used when nothing was ever written. */
export function emptyState(): StateFile {
  return { version: 1, models: {} }
}

/** The two capacity limits the config carries. */
export interface StateLimits {
  maxModels: number
  maxSessionsPerModel: number
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A finite timestamp, or 0 for anything unusable (so it sorts as oldest). */
function timestampOf(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
}

/** Keep only the recognized profile fields, dropping everything else. */
function profileOf(raw: Record<string, unknown>): ModelProfile {
  const profile: ModelProfile = {}
  if (typeof raw.stochasticActive === 'boolean') profile.stochasticActive = raw.stochasticActive
  if (isRecord(raw.weights)) {
    const weights: Record<string, number> = {}
    for (const [tier, weight] of Object.entries(raw.weights)) {
      const number = Number(weight)
      if (Number.isFinite(number) && number >= 0) weights[tier] = number
    }
    profile.weights = weights
  }
  if (typeof raw.firstTurnEffort === 'string' && raw.firstTurnEffort !== '') profile.firstTurnEffort = raw.firstTurnEffort
  if (typeof raw.toolErrorEffort === 'string' && raw.toolErrorEffort !== '') profile.toolErrorEffort = raw.toolErrorEffort
  if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) profile.updatedAt = raw.updatedAt
  return profile
}

/** One model node: its default profile plus the per-conversation records. */
function nodeOf(raw: unknown): ModelNode | undefined {
  if (!isRecord(raw)) return undefined
  const node: ModelNode = { ...profileOf(raw), sessions: {} }
  if (isRecord(raw.sessions)) {
    for (const [sessionId, value] of Object.entries(raw.sessions)) {
      if (!isRecord(value)) continue
      const entry: SessionModelEntry = profileOf(value)
      entry.updatedAt = timestampOf(value.updatedAt)
      node.sessions[sessionId] = entry
    }
  }
  // A node with no profile field and no conversation record carries nothing.
  const hasProfile = node.stochasticActive !== undefined || node.weights !== undefined
    || node.firstTurnEffort !== undefined || node.toolErrorEffort !== undefined
  if (!hasProfile && Object.keys(node.sessions).length === 0) return undefined
  return node
}

/**
 * Parse one state document, tolerating anything a hand edit may have left.
 * @param text - the file contents.
 * @returns the sanitized document.
 * @throws when the text is not a JSON object at all (the caller backs it up).
 */
export function parseState(text: string): StateFile {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed)) throw new Error('state file is not a JSON object')
  const models: Record<string, ModelNode> = {}
  if (isRecord(parsed.models)) {
    for (const [key, value] of Object.entries(parsed.models)) {
      const node = nodeOf(value)
      if (node !== undefined) models[key] = node
    }
  }
  return { version: 1, models }
}

/**
 * Apply the size limits to one document, oldest first.
 *
 * Called exactly once per startup, on the freshly loaded state:
 *  1. more than `maxModels` models → the least recently used models are dropped,
 *     together with every conversation record under them;
 *  2. within each surviving model, more than `maxSessionsPerModel` conversations
 *     → the least recently used ones are dropped;
 *  3. nothing over the limit → the document is returned untouched.
 *
 * A node without a timestamp sorts as oldest, which is what an old file written
 * before timestamps existed looks like.
 * @param state - the loaded document (mutated in place and returned).
 * @param limits - the configured caps.
 * @returns the trimmed document, and what was dropped.
 */
export function applyLimits(state: StateFile, limits: StateLimits): { state: StateFile; droppedModels: string[]; droppedSessions: number } {
  const droppedModels: string[] = []
  const entries = Object.entries(state.models)
  if (entries.length > limits.maxModels) {
    // Oldest first: everything past the cap is the least recently used tail.
    const ordered = [...entries].sort((a, b) => timestampOf(a[1].updatedAt) - timestampOf(b[1].updatedAt))
    for (const [key] of ordered.slice(0, entries.length - limits.maxModels)) {
      delete state.models[key]
      droppedModels.push(key)
    }
  }
  let droppedSessions = 0
  for (const node of Object.values(state.models)) {
    const sessions = Object.entries(node.sessions)
    if (sessions.length <= limits.maxSessionsPerModel) continue
    const ordered = [...sessions].sort((a, b) => timestampOf(a[1].updatedAt) - timestampOf(b[1].updatedAt))
    for (const [sessionId] of ordered.slice(0, sessions.length - limits.maxSessionsPerModel)) {
      delete node.sessions[sessionId]
      droppedSessions += 1
    }
  }
  return { state, droppedModels, droppedSessions }
}
