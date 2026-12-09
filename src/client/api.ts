/**
 * The two observable stores the slots subscribe to — the per-session state and
 * the shared draw statistics — plus the pollers that keep them fresh.
 *
 * The transport lives in `./http.ts` and the bare observable in `./store.ts`;
 * this file only layers the state machine on top of them. Every store method
 * closes over the store value itself (`statsStore`, `stateStore`), so a detached
 * helper reference keeps working and TypeScript keeps the exact signature —
 * `Object.assign` with `this` typing would drop it.
 *
 * The helpers that used to live here are re-exported unchanged, so importers
 * keep reading everything from `./api.ts`.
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

/** The draw statistics of every session, refreshed by the shared poller. */
export const statsStore = createStore<StatsEntry>({ status: 'idle', data: null, error: null })

/**
 * Refresh the counters from the host.
 * @returns resolves once the store holds the answer (or the error).
 */
async function refreshStats(): Promise<void> {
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
  patchDebounced(sessionId: string, patch: StatePatch): void
  setDefaults(patch: Record<string, unknown>): Promise<void>
  clearStorage(): Promise<void>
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
   * Queue a patch behind a short debounce, so a slider drag sends one request.
   *
   * The optimistic preview is applied immediately, so the UI never lags the drag;
   * only the round trip is coalesced. A later `cancelPendingWrites()` drops it.
   * @param sessionId - the session being edited.
   * @param patch - what the user just changed.
   */
  patchDebounced(sessionId: string, patch: StatePatch): void {
    if (!sessionId) return
    const known = stateStore.of(sessionId)?.data
    if (known !== null && known !== undefined) stateStore.set(sessionId, { data: previewPatch(known, patch) })
    const previous = pendingWrites.get(sessionId)
    if (previous !== undefined) clearTimeout(previous)
    const timer = setTimeout(() => {
      pendingWrites.delete(sessionId)
      void stateStore.patch(sessionId, patch)
    }, WRITE_DEBOUNCE_MS) as unknown as number
    pendingWrites.set(sessionId, timer)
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
  /**
   * Delete every saved model and conversation record.
   *
   * Order matters: the queued slider writes are cancelled FIRST (they would
   * otherwise land after the delete and recreate what was just removed), then the
   * local cache is emptied, then every mounted session is re-fetched with
   * `force: true` so the panel, the trigger and the dock all show the initial
   * state instead of a stale snapshot.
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
