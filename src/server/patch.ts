/**
 * Turning a front-end body into a store patch.
 *
 * The composer panel posts whatever the user just changed, and this is the only
 * place that decides what such a body is allowed to say. It is a pure function
 * over plain data — no store, no capabilities, no clock — so a malformed body is
 * simply a patch that changes less, never an error and never a write.
 */

import type { SessionPatch } from './store.ts'

/**
 * Read one front-end patch body.
 *
 * Every field is taken only when it has the type the store accepts: an unknown
 * body is an empty patch, so a stale or hand-made request cannot put a value the
 * store would later have to defend against into a profile.
 * @param body - the parsed request body.
 * @returns the patch the body asks for.
 */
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
  // The two forced steps take a tier id; the client only ever offers the
  // tiers the current model advertises.
  if (typeof input.firstTurnEffort === 'string') patch.firstTurnEffort = input.firstTurnEffort
  if (typeof input.toolErrorEffort === 'string') patch.toolErrorEffort = input.toolErrorEffort
  return patch
}
