/**
 * Browser-side HTTP access to the host's endpoints, plus the one piece of
 * request bookkeeping that spans components: the slider debounce timers.
 *
 * Nothing here knows about the stores — the payload types are only borrowed for
 * the `postJson` signature, so the transport can be reasoned about (and tested)
 * without the reactive layer on top of it.
 */

import type { StatePayload, StatsPayload } from '../shared/types.ts'
import { STATE_PATH } from '../shared/types.ts'

/**
 * Query parameter the host routes read the session from.
 *
 * `src/server/routes.ts#sessionOf` resolves `?session=`, so the browser half
 * must send exactly that name — any other key reaches the host as `''` and the
 * state endpoint answers for a phantom session.
 */
export const SESSION_QUERY = 'session'

/**
 * Append the session to a plugin endpoint.
 * @param path - the endpoint path.
 * @param sessionId - the bound session (may be empty for plugin-wide calls).
 * @returns the URL the host reads the session from.
 */
export function withSession(path: string, sessionId: string): string {
  if (sessionId === '') return path
  return `${path}?${SESSION_QUERY}=${encodeURIComponent(sessionId)}`
}

/**
 * Pending slider debounce timers, one per session.
 *
 * A slider drag must not fire one request per pixel, but a "clear everything"
 * action must never be followed by a queued write that resurrects the state it
 * just deleted — so every timer is tracked here and can be cancelled wholesale.
 */
export const pendingWrites = new Map<string, number>()
/** How long a slider drag is coalesced before it reaches the host. */
export const WRITE_DEBOUNCE_MS = 150

/**
 * Cancel every queued slider write.
 *
 * The tracker lives here rather than inside the panel so the settings card can
 * cancel writes queued by a panel it does not own.
 */
export function cancelPendingWrites(): void {
  for (const timer of pendingWrites.values()) clearTimeout(timer)
  pendingWrites.clear()
}

/** An error as text, for the slots to print. */
export function errorText(error: unknown): string {
  return String((error as Error)?.message ?? error)
}

/**
 * GET one JSON document.
 * @param path - endpoint path.
 * @returns the parsed body.
 */
export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as T
}

/**
 * POST one JSON patch to the state endpoint.
 * @param body - request body.
 * @param sessionId - the session the patch belongs to ('' for plugin-wide).
 * @returns the payload the host answered with.
 */
export async function postJson(body: unknown, sessionId = ''): Promise<StatePayload | StatsPayload> {
  const response = await fetch(withSession(STATE_PATH, sessionId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as StatePayload | StatsPayload
}
