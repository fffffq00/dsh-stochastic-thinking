/**
 * React hooks and prop readers shared by the composer slots.
 *
 * Slots receive their session in three different shapes depending on the host
 * version (`sessionId`, `session.sessionId`, `session.id`, or the bare `id`), so
 * every component reads the id through {@link sessionIdOf}.
 */

import * as React from 'react'
import { pollSession, pollStats, statsStore, stateStore, type SessionEntry, type StatsEntry } from './api.ts'
import type { FaceHost } from './seat/face.ts'
import type { Store } from './api.ts'

/** The slot props every composer slot may carry. */
export interface SlotProps {
  /** Standard `session`-scoped prop: the bound Session id. */
  sessionId?: string
  /** Nested shapes some hosts hand down instead of `sessionId`. */
  session?: { sessionId?: string; id?: string }
  /** The client context; the model directory is read through `seat/face.ts`. */
  ctx?: FaceHost
  t?: (key: string, params?: Record<string, unknown>) => string
}

/**
 * Session id the composer is bound to.
 *
 * Only the session-bearing props count. The registration's own `id` is the slot
 * cell key, never a session, so it must not be read here — doing so produced
 * `?session=stochastic-thinking` requests for a session that does not exist.
 * @param props - slot props.
 * @returns the id, or '' when the slot was not bound yet.
 */
export function sessionIdOf(props: SlotProps | undefined): string {
  const candidate = props?.sessionId ?? props?.session?.sessionId ?? props?.session?.id
  return typeof candidate === 'string' ? candidate : ''
}

/**
 * Subscribe to one store.
 * @param store - the store.
 * @returns its current value, re-rendering on every emit.
 */
export function useStoreValue<T>(store: Store<T>): T {
  const [state, setState] = React.useState(store.snapshot())
  React.useEffect(() => store.subscribe(() => setState(store.snapshot())), [store])
  return state
}

/**
 * Subscribe to the statistics store and keep its shared poller alive.
 * @param active - false to skip polling (a hidden or summary view).
 * @returns the statistics entry.
 */
export function useStats(active: boolean): StatsEntry {
  const state = useStoreValue(statsStore)
  React.useEffect(() => (active ? pollStats() : undefined), [active])
  return state
}

/**
 * One session's state entry, loading it on mount and refreshing it on a timer.
 * @param sessionId - the session.
 * @param load - load and poll the session's payload (default true).
 * @returns the store entry, or undefined before the first answer.
 */
export function useSessionState(sessionId: string, load = true): SessionEntry | undefined {
  const all = useStoreValue(stateStore)
  React.useEffect(() => (load ? pollSession(sessionId) : undefined), [sessionId, load])
  return all[sessionId]
}

