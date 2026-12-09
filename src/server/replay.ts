/**
 * Replaying a session log into the in-memory hit counters.
 *
 * `draw-log.ts` writes each draw into the log so the breakdown survives a
 * restart. This is the other half: when a session enters the store, its log is
 * already complete, so the draws can be folded back in once and the counters look
 * exactly as they did before the restart.
 *
 * Replay is deliberately one-shot per session and never overwrites counters the
 * live process accumulated: a resumed session keeps whatever it drew after the
 * restart, and the restored history is only the starting point.
 */

import type { SessionStore } from './store.ts'
import { drawsOf, foldDraws } from './draw-log.ts'

/** The session shape a replay reads. */
export interface ReplayableSession {
  /** Current reader. Preferred over the deprecated synchronous readers. */
  snapshotEvents?: () => ReadonlyArray<unknown>
  /** Legacy reader, still present on older hosts. */
  events?: () => ReadonlyArray<unknown>
  /** A plain array of events, as a test double may carry. */
  log?: ReadonlyArray<unknown>
}

/**
 * Read a session's events, whichever reader the host exposes.
 * @param session - the session to read.
 * @returns its events oldest-first, or undefined when it cannot be read.
 */
export function eventsOf(session: unknown): ReadonlyArray<unknown> | undefined {
  const candidate = session as ReplayableSession | undefined
  if (candidate === null || typeof candidate !== 'object') return undefined
  for (const reader of [candidate.snapshotEvents, candidate.events]) {
    if (typeof reader !== 'function') continue
    try {
      const events = reader.call(session)
      if (Array.isArray(events)) return events
    } catch {
      // A session that refuses a synchronous read simply restores nothing.
    }
  }
  return Array.isArray(candidate.log) ? candidate.log : undefined
}

/**
 * Replay one session's draws into the store.
 *
 * Every failure is contained: restoring a counter must never block a session from
 * entering the store.
 * @param store - the session store to fill.
 * @param sessionId - the session's id.
 * @param session - the session whose log to fold.
 * @returns how many draws were restored.
 */
export function replayDraws(store: SessionStore, sessionId: string, session: unknown): number {
  if (sessionId === '') return 0
  try {
    const events = eventsOf(session)
    if (events === undefined || events.length === 0) return 0
    const draws = drawsOf(events)
    if (draws.length === 0) return 0
    store.restoreHits(sessionId, foldDraws(sessionId, draws))
    return draws.length
  } catch {
    return 0
  }
}
