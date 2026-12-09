/**
 * The two observable stores the slots subscribe to — per-session state and the
 * shared draw statistics — plus the pollers that keep them fresh.
 *
 * Store methods close over the store value itself (`statsStore`, `stateStore`), so
 * a detached helper reference keeps working and TypeScript keeps the exact
 * signature; `Object.assign` with `this` typing would drop it.
 */

import type { StatePayload, StatsPayload } from '../shared/types.ts'
import { STATE_PATH, STATS_PATH, RESET_PATH } from '../shared/types.ts'
import { previewPatch, type StatePatch } from './display.ts'
import { createStore, type Store } from './store.ts'
import {
  cancelPendingWrites,
  errorText,
  getJson,
  pendingWrites,
  postJson,
  withSession,
  WRITE_DEBOUNCE_MS,
} from './http.ts'

export type { Store } from './store.ts'
export { SESSION_QUERY, WRITE_DEBOUNCE_MS, cancelPendingWrites, withSession } from './http.ts'

/**
 * One session's state as the slots read it. Deliberately NOT the `SessionEntry`
 * of `../shared/types.ts`, which is the host's persisted session record.
 */
export interface SessionStateEntry {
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

export const statsStore = createStore<StatsEntry>({ status: 'idle', data: null, error: null })

async function refreshStats(): Promise<void> {
  try {
    statsStore.emit({ status: 'ready', data: await getJson<StatsPayload>(STATS_PATH), error: null })
  } catch (error) {
    statsStore.emit({ status: 'error', data: statsStore.snapshot().data, error: errorText(error) })
  }
}

/**
 * Show a patch on screen before the host has confirmed it. Only a session that
 * already has a payload can be previewed; an unknown session is left to the load
 * path.
 */
function previewOptimistic(sessionId: string, patch: StatePatch): void {
  const known = stateStore.of(sessionId)?.data
  if (known !== null && known !== undefined) stateStore.set(sessionId, { data: previewPatch(known, patch) })
}

export const stateStore: Store<Record<string, SessionStateEntry>> & {
  of(sessionId: string): SessionStateEntry | undefined
  set(sessionId: string, patch: Partial<SessionStateEntry>): void
  load(sessionId: string, options?: { force?: boolean }): Promise<StatePayload | undefined>
  patch(sessionId: string, patch: StatePatch): Promise<StatePayload | undefined>
  patchDebounced(sessionId: string, patch: StatePatch): void
  setDefaults(patch: Record<string, unknown>): Promise<void>
  clearStorage(): Promise<void>
} = Object.assign(createStore<Record<string, SessionStateEntry>>({}), {
  of(sessionId: string): SessionStateEntry | undefined {
    return stateStore.snapshot()[sessionId]
  },
  set(sessionId: string, patch: Partial<SessionStateEntry>): void {
    const next = { ...stateStore.snapshot() }
    next[sessionId] = { ...(next[sessionId] ?? { status: 'idle' }), ...patch }
    stateStore.emit(next)
  },
  /** A `ready` entry is reused unless `force` is set. */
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
  async patch(sessionId: string, patch: StatePatch): Promise<StatePayload | undefined> {
    if (!sessionId) return undefined
    previewOptimistic(sessionId, patch)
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
   * The optimistic preview is applied immediately, so the UI never lags the drag;
   * only the round trip is coalesced. A later `cancelPendingWrites()` drops it.
   */
  patchDebounced(sessionId: string, patch: StatePatch): void {
    if (!sessionId) return
    previewOptimistic(sessionId, patch)
    const previous = pendingWrites.get(sessionId)
    if (previous !== undefined) clearTimeout(previous)
    const timer = setTimeout(() => {
      pendingWrites.delete(sessionId)
      void stateStore.patch(sessionId, patch)
    }, WRITE_DEBOUNCE_MS) as unknown as number
    pendingWrites.set(sessionId, timer)
  },
  /**
   * The host answers with the payload of the session that asked, so every other
   * mounted session is refreshed afterwards.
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
  /**
   * Delete every saved model and conversation record.
   *
   * Order matters: the queued slider writes are cancelled FIRST (they would
   * otherwise land after the delete and recreate what was just removed), then the
   * local cache is emptied, then every mounted session is re-fetched with
   * `force: true` so the panel, the trigger and the dock show the initial state
   * instead of a stale snapshot.
   */
  async clearStorage(): Promise<void> {
    cancelPendingWrites()
    try {
      await fetch(RESET_PATH, { method: 'DELETE', headers: { accept: 'application/json' } })
    } catch {
      // The forced reload below is what actually tells the truth.
    }
    // Remember WHICH sessions were mounted before dropping the cache: emptying it
    // first would leave nothing to re-fetch.
    const mounted = Object.keys(stateStore.snapshot())
    // Drop the cache so no consumer can render a pre-delete payload.
    stateStore.emit({})
    await Promise.all(mounted.map((id) => stateStore.load(id, { force: true })))
    void refreshStats()
  },
})

const STATS_INTERVAL_MS = 5000
const SESSION_INTERVAL_MS = 8000

/** One shared statistics timer, however many slots are mounted. */
let statsTimer: number | undefined
let statsRefs = 0

/** Subscribe to the shared statistics poller; returns the unsubscribe function. */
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

/** Poll one session's state while a slot is mounted; returns the unsubscribe function. */
export function pollSession(sessionId: string): () => void {
  void stateStore.load(sessionId)
  const timer = setInterval(() => void stateStore.load(sessionId, { force: true }), SESSION_INTERVAL_MS)
  return () => clearInterval(timer)
}
