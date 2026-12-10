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
import type { SessionTierHits } from '../shared/types.ts'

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

/** The projection reader the host injects into a session-scoped slot. */
export type UseProjectionLike = (key: string, selector?: (value: unknown) => unknown) => unknown

/**
 * Must match the key the server registers. A literal, because the client bundle
 * may not import the host's projection map; `cursor` never reaches this view.
 */
const HITS_PROJECTION = 'dshStochasticThinking'

interface ProjectedModel {
  modelKey?: unknown
  tiers?: unknown
}

interface ProjectedHits {
  models?: ReadonlyArray<ProjectedModel> | null
}

/**
 * Stands in when the host injects no reader (tests, an older host), so the read
 * below stays unconditional. The host fixes that prop for the mount's whole
 * life, so the fallback and the real reader are never swapped mid-life — which
 * is what would otherwise change the hook count this component calls.
 */
const NO_PROJECTION: UseProjectionLike = () => undefined

function tierCountsOf(model: ProjectedModel): Record<string, number> {
  const raw = model.tiers
  if (typeof raw !== 'object' || raw === null) return {}
  const counts: Record<string, number> = {}
  for (const [tier, count] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof count === 'number' && Number.isFinite(count)) counts[tier] = count
  }
  return counts
}

/**
 * The hit breakdown the dock popover prints, from the host projection.
 *
 * The projection is the only source that survives a cold open: `/state` needs a
 * live agent to read the same fold, and a historical session opened cold has none.
 * `undefined` therefore means "no capability yet", not "no draws", and both are
 * printed the same way — the popover has no third state to show.
 *
 * The memo keys on the projection value, so a render that changed nothing hands
 * downstream consumers the same object and cannot jitter their effects.
 */
export function useHits(useProjection: UseProjectionLike | undefined, sessionId: string): SessionTierHits {
  const read = useProjection ?? NO_PROJECTION
  const projected = read(HITS_PROJECTION) as ProjectedHits | undefined
  return React.useMemo(() => {
    const models = (Array.isArray(projected?.models) ? projected.models : [])
      .filter((model) => typeof model?.modelKey === 'string')
      .map((model) => {
        const tiers = tierCountsOf(model)
        let draws = 0
        for (const count of Object.values(tiers)) draws += count
        return { modelKey: model.modelKey as string, tiers, draws }
      })
    return { sessionId, models }
  }, [sessionId, projected])
}
