/**
 * Browser-side HTTP access to the host's endpoints, plus the slider debounce
 * timers. Nothing here knows about the stores, so the transport can be reasoned
 * about (and tested) without the reactive layer on top of it.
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

/** Append the session to a plugin endpoint; an empty id yields a plugin-wide URL. */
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
 * The tracker lives here rather than inside the panel so the settings card can
 * cancel writes queued by a panel it does not own.
 */
export function cancelPendingWrites(): void {
  for (const timer of pendingWrites.values()) clearTimeout(timer)
  pendingWrites.clear()
}

export function errorText(error: unknown): string {
  return String((error as Error)?.message ?? error)
}

/** The single place a non-2xx answer becomes an error; callers only differ in URL and init. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as T
}

export async function getJson<T>(path: string): Promise<T> {
  return await request<T>(path, { headers: { accept: 'application/json' } })
}

/** POST one JSON patch to the state endpoint and return the host's payload. */
export async function postJson(body: unknown, sessionId = ''): Promise<StatePayload | StatsPayload> {
  return await request<StatePayload | StatsPayload>(withSession(STATE_PATH, sessionId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
