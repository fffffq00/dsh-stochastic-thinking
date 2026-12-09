/**
 * React hooks and prop readers shared by the composer slots.
 *
 * Slots receive their session in three different shapes depending on the host
 * version (`sessionId`, `session.sessionId`, `session.id`, or the bare `id`), so
 * every component reads the id through {@link sessionIdOf}.
 */

import * as React from 'react'
import { pollSession, pollStats, statsStore, stateStore, type SessionEntry, type StatsEntry } from './api.ts'
import { modelReasoningOf, type CatalogModel, type CatalogReasoning } from './display.ts'
import { directoryFor, snapshotOf, type FaceHost } from './seat/face.ts'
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

/**
 * Current reasoning metadata of one session's model route.
 *
 * Read from the host-owned catalog exactly as the official model seat reads it:
 * `ctx.modelDirectories.directoryFor(sessionId).store` →
 * `ModelDirectoryState { current, groups }` → the selected model's
 * `ModelCatalogModel.reasoning`. The service is resolved through
 * {@link modelDirectoriesOf}, so a context that never declared it (and would
 * therefore throw on a bare read) still finds the installed one.
 * @param ctx - the client context.
 * @param sessionId - the session whose directory to read.
 * @returns `{ key, reasoning, model, selection }`; empty while nothing is known.
 */
export function useModelReasoning(
  ctx: SlotProps['ctx'],
  sessionId: string,
): {
  key: string
  reasoning?: CatalogReasoning
  model?: CatalogModel
  /** The provider/model/effort the host reports for this session right now. */
  selection?: { provider?: string; model?: string; reasoningEffort?: string }
} {
  const empty: {
    key: string
    reasoning?: CatalogReasoning
    model?: CatalogModel
    selection?: { provider?: string; model?: string; reasoningEffort?: string }
  } = { key: '' }
  const [value, setValue] = React.useState(empty)
  React.useEffect(() => {
    // Re-resolved on every read: a session scope that appears after this effect
    // ran must still be found, otherwise the label would stay on its default.
    const read = (): void => {
      const snapshot = snapshotOf(directoryFor(ctx, sessionId))
      const selection = snapshot?.current
      if (selection === null || selection === undefined) return
      const group = (snapshot?.groups ?? []).find((entry) => entry.id === selection.provider)
      const model = (group?.models ?? []).find((entry) => entry.id === selection.model)
      if (model === undefined) return
      setValue({
        key: `${selection.provider}/${selection.model}`,
        reasoning: modelReasoningOf(model),
        model,
        selection,
      })
    }
    read()
    const directory = directoryFor(ctx, sessionId)
    const dispose = directory?.store?.subscribe?.(read)
    // One deferred read covers a directory that did not exist yet; the
    // subscription above covers every later publish.
    const timer = setTimeout(read, 0)
    return () => {
      clearTimeout(timer)
      if (typeof dispose === 'function') dispose()
    }
  }, [ctx, sessionId])
  return value
}
