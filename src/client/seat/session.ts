/**
 * Session and directory access for the model seat.
 *
 * The seat must read the SAME per-session directory the host's own selector
 * reads, so a model or effort chosen here is what the host shows next, and the
 * `/model` command and this menu can never disagree.
 *
 * Sources, in order:
 *   1. the registration's `inject` face (`directory`, `load`, `select`), which
 *      the host hands down as props for a `session`-scoped slot;
 *   2. `props.ctx.modelDirectories`, for tests and hosts that pass the context;
 *   3. the service installed by the deferred injection (see `face.ts`), which is
 *      what the label slot and the overlay read.
 *
 * The directory is resolved LAZILY: `directoryFor(sessionId)` throws until the
 * Session plugin has registered that session's scope, and a seat painted one
 * tick earlier must not pin an empty catalog forever.
 *
 * The session id arrives as the standard `sessionId` prop. It is never read from
 * the registration's own `id` — that is the slot cell key, not a session.
 */

import * as React from 'react'
import type { DirectoryState, ModelDirectory, ModelSelection } from './types.ts'
import { EMPTY_DIRECTORY } from './types.ts'
import { createLazyDirectory, directoryFor, installedModelDirectories, snapshotOf } from './face.ts'

/** The client context shape this module reads. */
export interface SeatContext {
  modelDirectories?: { directoryFor?: (sessionId: string) => ModelDirectory | undefined }
}

/** The slot props the seat and its rows read. */
export interface SeatProps {
  /** Standard `session` prop: the bound Session. */
  sessionId?: string
  /** Older/nested shapes some hosts hand down. */
  session?: { sessionId?: string; id?: string }
  /** The client context, when the host passes it (tests, older hosts). */
  ctx?: SeatContext
  /** Injected face: this session's shared model directory. */
  directory?: ModelDirectory
  /** Injected face: load the catalog. */
  load?: () => void
  /** Injected face: submit a selection. */
  select?: (selection: ModelSelection) => Promise<boolean>
  /** Owner prop of the named model seat. */
  locked?: boolean
  /** Locale translator bound to this plugin's namespace. */
  t?: (key: string, params?: Record<string, unknown>) => string
}

/**
 * The session this occurrence is bound to.
 * @param props - slot props.
 * @returns the id, or '' before the seat is bound.
 */
export function sessionIdOf(props: SeatProps | undefined): string {
  const candidate = props?.sessionId ?? props?.session?.sessionId ?? props?.session?.id
  return typeof candidate === 'string' ? candidate : ''
}

/** The directory of one session, resolved lazily and defensively. */
export function directoryOf(props: SeatProps, sessionId: string): ModelDirectory | undefined {
  if (props.directory !== undefined) return props.directory
  if (sessionId === '') return undefined
  return directoryFor(props.ctx, sessionId)
}

/**
 * A stable directory for one session, re-resolving its target on demand.
 * @param props - slot props (injected face or `ctx`).
 * @param sessionId - the bound session.
 * @returns the directory to subscribe to.
 */
export function useDirectoryHandle(props: SeatProps, sessionId: string): ModelDirectory {
  const injected = props.directory
  return React.useMemo(() => {
    if (injected !== undefined) return injected
    return createLazyDirectory(() => directoryFor(props.ctx, sessionId))
  }, [injected, props.ctx, sessionId])
}

/**
 * Subscribe to one session's directory snapshot.
 *
 * A session scope that is not registered yet yields the empty snapshot, and the
 * lazy handle notifies the subscriber as soon as the real directory appears, so
 * the seat paints its catalog without a remount.
 * @param props - slot props (injected face or `ctx`).
 * @param sessionId - the bound session.
 * @returns the current snapshot, re-rendering on every publish.
 */
export function useDirectory(props: SeatProps, sessionId: string): DirectoryState {
  const directory = useDirectoryHandle(props, sessionId)
  const store = directory.store
  const subscribe = React.useCallback(
    (listener: () => void): (() => void) => {
      const dispose = store?.subscribe?.(listener)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    [store],
  )
  const snapshot = React.useCallback((): DirectoryState => {
    try {
      return store?.getSnapshot?.() ?? EMPTY_DIRECTORY
    } catch {
      return EMPTY_DIRECTORY
    }
  }, [store])
  return React.useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** How often a still-empty directory retries its load. */
const LOAD_RETRY_MS = 400
/** How many times the mount-time load retries before giving up. */
const LOAD_RETRIES = 12

/**
 * Ask the host to load this session's catalog, retrying while it is empty.
 *
 * The host's own seat calls `load()` when the menu opens; this plugin also calls
 * it on mount so the trigger can print a model name before the first click. The
 * retry covers the window in which the session scope (and therefore the
 * directory) does not exist yet.
 * @param props - slot props (injected face or `ctx`).
 * @param sessionId - the bound session.
 * @param snapshot - the latest snapshot, used to stop retrying once it is filled.
 */
export function useDirectoryLoad(props: SeatProps, sessionId: string, snapshot?: DirectoryState): void {
  const injected = props.load
  const directory = useDirectoryHandle(props, sessionId)
  const ready = (snapshot?.groups?.length ?? 0) > 0
  const readyRef = React.useRef(ready)
  readyRef.current = ready
  React.useEffect(() => {
    if (sessionId === '' && injected === undefined) return undefined
    let cancelled = false
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = (): void => {
      if (cancelled || readyRef.current) return
      attempts += 1
      try {
        if (injected !== undefined) injected()
        else void Promise.resolve(directory.load?.()).catch(() => {
          // A failed load is surfaced by the directory's own status/error.
        })
      } catch {
        // A host without a catalog simply leaves the seat empty.
      }
      if (attempts < LOAD_RETRIES) timer = setTimeout(attempt, LOAD_RETRY_MS)
    }
    attempt()
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [directory, injected, sessionId])
}

/**
 * Submit one complete selection through the host directory.
 * @param props - slot props (injected face or `ctx`).
 * @param sessionId - the bound session.
 * @returns the submit function; resolves to true when the host accepted it.
 */
export function useSelect(props: SeatProps, sessionId: string): (selection: ModelSelection) => Promise<boolean> {
  const injected = props.select
  const directory = useDirectoryHandle(props, sessionId)
  return React.useCallback(async (selection: ModelSelection): Promise<boolean> => {
    if (injected !== undefined) {
      try {
        return await injected(selection)
      } catch {
        return false
      }
    }
    if (directory.select === undefined) return false
    try {
      const result = await Promise.resolve(directory.select(selection)) as { ok?: boolean } | undefined
      // The host answers a RemoteResult; `ok === false` is a rejected selection.
      return result === undefined ? true : result.ok !== false
    } catch {
      return false
    }
  }, [directory, injected])
}

/**
 * The installed `modelDirectories` service, once the deferred injection fired.
 * @returns the service, or undefined before the host provides it.
 */
export function useInstalledDirectories(): ReturnType<typeof installedModelDirectories> {
  return installedModelDirectories()
}

export { snapshotOf }
