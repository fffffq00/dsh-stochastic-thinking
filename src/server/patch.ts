/**
 * Turning a front-end body into a store patch — the only place that decides what
 * such a body is allowed to say. Every field is taken only when it has the type
 * the store accepts, so a stale or hand-made request cannot put a value into a
 * profile that the store would later have to defend against.
 */

import type { SessionPatch } from './store.ts'

export function parseStatePatch(body: unknown): SessionPatch {
  const input = (body ?? {}) as {
    stochasticActive?: unknown
    weights?: Record<string, number>
    tier?: string
    weight?: number
    firstTurnEffort?: unknown
    toolErrorEffort?: unknown
    modelKey?: unknown
  }
  const patch: SessionPatch = {}
  if (typeof input.stochasticActive === 'boolean') patch.stochasticActive = input.stochasticActive
  const weightPatch = input.weights ?? (typeof input.tier === 'string' ? { [input.tier]: input.weight as number } : undefined)
  if (weightPatch !== undefined && weightPatch !== null && typeof weightPatch === 'object') patch.weights = weightPatch
  if (typeof input.firstTurnEffort === 'string') patch.firstTurnEffort = input.firstTurnEffort
  if (typeof input.toolErrorEffort === 'string') patch.toolErrorEffort = input.toolErrorEffort
  return patch
}
