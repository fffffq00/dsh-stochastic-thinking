/**
 * React hooks and prop readers shared by the composer slots. Slots receive their
 * session in several shapes depending on the host version, so every component
 * reads the id through {@link sessionIdOf}.
 */

import * as React from 'react'
import { pollSession, pollStats, statsStore, stateStore, type SessionStateEntry, type StatsEntry } from './api.ts'
import type { FaceHost } from './seat/face.ts'
import type { Store } from './api.ts'
import type { SessionIdProps } from '../shared/ids.ts'
import { slotSessionIdOf } from '../shared/ids.ts'

export interface SlotProps extends SessionIdProps {
  /** The client context; the model directory is read through `seat/face.ts`. */
  ctx?: FaceHost
  t?: (key: string, params?: Record<string, unknown>) => string
}

/**
 * The reader itself lives in `shared/ids.ts`, where the prop shapes every slot
 * accepts are declared once; this is the name the composer components import.
 */
export const sessionIdOf = slotSessionIdOf

function useStoreValue<T>(store: Store<T>): T {
  const [state, setState] = React.useState(store.snapshot())
  React.useEffect(() => store.subscribe(() => setState(store.snapshot())), [store])
  return state
}

/** Subscribe to the statistics store and keep its shared poller alive; `active: false` skips polling. */
export function useStats(active: boolean): StatsEntry {
  const state = useStoreValue(statsStore)
  React.useEffect(() => (active ? pollStats() : undefined), [active])
  return state
}

/** One session's state entry, loading it on mount and refreshing it on a timer. */
export function useSessionState(sessionId: string, load = true): SessionStateEntry | undefined {
  const all = useStoreValue(stateStore)
  React.useEffect(() => (load ? pollSession(sessionId) : undefined), [sessionId, load])
  return all[sessionId]
}
