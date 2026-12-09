/**
 * Browser-side HTTP access: the host's state/stats endpoints, plus the small
 * observable stores the slots subscribe to.
 *
 * Every store method closes over the store value itself (`statsStore`,
 * `stateStore`), so a detached helper reference keeps working and TypeScript
 * keeps the exact signature — `Object.assign` with `this` typing would drop it.
 */

import type { StatePayload, StatsPayload } from '../shared/types.ts'
import { STATE_PATH, STATS_PATH } from '../shared/types.ts'
import { previewPatch, type StatePatch } from './display.ts'

/** A value with subscribers. */
export interface Store<T> {
  snapshot(): T
  subscribe(listener: () => void): () => void
  emit(next: T): void
}

/**
 * Create a store around one value.
 * @param initial - the starting value.
 * @returns the store.
 */
export function createStore<T>(initial: T): Store<T> {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    snapshot() {
      return state
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(next: T) {
      state = next
      for (const listener of listeners) listener()
    },
  }
}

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

/** One session's state, as the slots read it. */
export interface SessionEntry {
  status: 'idle' | 'loading' | 'ready' | 'error'
  loading?: boolean
  data?: StatePayload | null
  error?: string | null
}

/** The statistics snapshot of `GET /stats`, as the slots read it. */
export interface StatsEntry {
  status: 'idle' | 'ready' | 'error'
  data: StatsPayload | null
  error: string | null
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
async function getJson<T>(path: string): Promise<T> {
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
async function postJson(body: unknown, sessionId = ''): Promise<StatePayload | StatsPayload> {
  const response = await fetch(withSession(STATE_PATH, sessionId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as StatePayload | StatsPayload
}

/** The draw statistics of every session, refreshed by the shared poller. */
export const statsStore = createStore<StatsEntry>({ status: 'idle', data: null, error: null })

/**
 * Refresh the counters from the host.
 * @returns resolves once the store holds the answer (or the error).
 */
export async function refreshStats(): Promise<void> {
  try {
    statsStore.emit({ status: 'ready', data: await getJson<StatsPayload>(STATS_PATH), error: null })
  } catch (error) {
    statsStore.emit({ status: 'error', data: statsStore.snapshot().data, error: errorText(error) })
  }
}

/** Per-session Stochastic state: session id → the last host payload. */
export const stateStore: Store<Record<string, SessionEntry>> & {
  of(sessionId: string): SessionEntry | undefined
  set(sessionId: string, patch: Partial<SessionEntry>): void
  load(sessionId: string, options?: { force?: boolean }): Promise<StatePayload | undefined>
  patch(sessionId: string, patch: StatePatch): Promise<StatePayload | undefined>
  setDefaults(patch: Record<string, unknown>): Promise<void>
} = Object.assign(createStore<Record<string, SessionEntry>>({}), {
  /** The stored entry of one session. */
  of(sessionId: string): SessionEntry | undefined {
    return stateStore.snapshot()[sessionId]
  },
  /** Merge one entry, keeping its siblings untouched. */
  set(sessionId: string, patch: Partial<SessionEntry>): void {
    const next = { ...stateStore.snapshot() }
    next[sessionId] = { ...(next[sessionId] ?? { status: 'idle' }), ...patch }
    stateStore.emit(next)
  },
  /** Load one session's state; a `ready` entry is reused unless `force` is set. */
  async load(sessionId: string, options: { force?: boolean } = {}): Promise<StatePayload | undefined> {
    if (!sessionId) return undefined
    const current = stateStore.of(sessionId)
    if (options.force !== true && current?.status === 'ready') return current.data ?? undefined
    if (current?.loading === true) return undefined
    stateStore.set(sessionId, { loading: true })
    try {
      const data = await getJson<StatePayload>(withSession(STATE_PATH, sessionId))
      stateStore.set(sessionId, { status: 'ready', loading: false, data, error: null })
      return data
    } catch (error) {
      stateStore.set(sessionId, { status: 'error', loading: false, error: errorText(error) })
      return undefined
    }
  },
  /** Apply one patch optimistically, then adopt the host's authoritative payload. */
  async patch(sessionId: string, patch: StatePatch): Promise<StatePayload | undefined> {
    if (!sessionId) return undefined
    const known = stateStore.of(sessionId)?.data
    if (known !== null && known !== undefined) stateStore.set(sessionId, { data: previewPatch(known, patch) })
    try {
      const data = await postJson({ sessionId, ...patch }, sessionId) as StatePayload
      stateStore.set(sessionId, { status: 'ready', data, error: null })
      return data
    } catch (error) {
      stateStore.set(sessionId, { error: errorText(error) })
      void stateStore.load(sessionId, { force: true })
      return undefined
    }
  },
  /**
   * Change a plugin-wide default. The host answers with the payload of the
   * session that asked, so every other mounted session is refreshed afterwards.
   */
  async setDefaults(patch: Record<string, unknown>): Promise<void> {
    try {
      await postJson({ sessionId: '', defaults: patch }, '')
    } catch {
      // The refresh below restores whatever the host really holds.
    }
    for (const id of Object.keys(stateStore.snapshot())) {
      void stateStore.load(id, { force: true })
    }
  },
})

/** Poll cadence of the statistics store. */
const STATS_INTERVAL_MS = 5000
/** Poll cadence of one mounted session. */
const SESSION_INTERVAL_MS = 8000

/** One shared statistics timer, however many slots are mounted. */
let statsTimer: number | undefined
let statsRefs = 0

/**
 * Subscribe to the shared statistics poller.
 * @returns the unsubscribe function.
 */
export function pollStats(): () => void {
  statsRefs += 1
  if (statsRefs === 1) {
    void refreshStats()
    statsTimer = setInterval(() => void refreshStats(), STATS_INTERVAL_MS) as unknown as number
  }
  return () => {
    statsRefs -= 1
    if (statsRefs === 0 && statsTimer !== undefined) {
      clearInterval(statsTimer)
      statsTimer = undefined
    }
  }
}

/**
 * Poll one session's state while a slot is mounted.
 * @param sessionId - the session to follow.
 * @returns the unsubscribe function.
 */
export function pollSession(sessionId: string): () => void {
  void stateStore.load(sessionId)
  const timer = setInterval(() => void stateStore.load(sessionId, { force: true }), SESSION_INTERVAL_MS)
  return () => clearInterval(timer)
}
