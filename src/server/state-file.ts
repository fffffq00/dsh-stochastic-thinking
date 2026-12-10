/**
 * The state document's shape and the size limits applied to it.
 *
 * One file, two levels, both keyed by `provider/model`:
 *
 *     models: { "provider/model": { ...default profile, updatedAt,
 *               sessions: { "<sessionId>": { ...profile, updatedAt } } } }
 *
 * The limits are applied ONCE, at startup, right after the file is loaded — never
 * on the hot path, and never against the live model catalog (a flaky provider
 * list must not delete state).
 */

import type { ModelNode, ModelProfile, SessionModelEntry } from '../shared/types.ts'
import { normalizePity } from '../shared/types.ts'

export interface StateFile {
  version: number
  models: Record<string, ModelNode>
}

export function emptyState(): StateFile {
  return { version: 1, models: {} }
}

export interface StateLimits {
  maxModels: number
  maxSessionsPerModel: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A finite timestamp, or 0 for anything unusable (so it sorts as oldest). */
function timestampOf(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
}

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
  // Only an object is written back: materializing a default rule here would make
  // every old record look customized and flip `nodeOf()`'s `hasProfile` answer.
  if (isRecord(raw.pity)) profile.pity = normalizePity(raw.pity)
  if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) profile.updatedAt = raw.updatedAt
  return profile
}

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
    || node.pity !== undefined
  if (!hasProfile && Object.keys(node.sessions).length === 0) return undefined
  return node
}

/** Parse one state document, tolerating anything a hand edit may have left. */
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
 * Apply the size limits to one document, oldest first: models past `maxModels`
 * are dropped with every conversation under them, then each survivor keeps its
 * `maxSessionsPerModel` most recent conversations. A node without a timestamp
 * sorts as oldest — what an old file written before timestamps existed looks like.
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
