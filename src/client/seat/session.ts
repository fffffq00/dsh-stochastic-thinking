/**
 * Session and directory access for the model seat.
 *
 * The seat must read the SAME per-session directory the host's own selector
 * reads, so a choice made here is what the host shows next. Sources, in order:
 * the registration's `inject` face, `props.ctx.modelDirectories`, then the
 * service installed by the deferred injection (see `face.ts`).
 *
 * The session id arrives as the standard `sessionId` prop, never from the
 * registration's own `id` — that is the slot cell key, not a session.
 */

import * as React from 'react'
import type { DirectoryState, ModelDirectory, ModelSelection } from './types.ts'
import { EMPTY_DIRECTORY } from './types.ts'
import { createLazyDirectory, directoryFor, snapshotOf } from './face.ts'
import type { SessionIdProps } from '../../shared/ids.ts'
import { slotSessionIdOf } from '../../shared/ids.ts'

interface SeatContext {
  modelDirectories?: { directoryFor?: (sessionId: string) => ModelDirectory | undefined }
}

/** The slot props the seat and its rows read. */
export interface SeatProps extends SessionIdProps {
  /** The client context, when the host passes it (tests, older hosts). */
  ctx?: SeatContext
  directory?: ModelDirectory
  load?: () => void
  select?: (selection: ModelSelection) => Promise<boolean>
  /** Owner prop of the named model seat. */
  locked?: boolean
  t?: (key: string, params?: Record<string, unknown>) => string
}

/** Re-exported so this module's importers keep reading the id here. */
export const sessionIdOf = slotSessionIdOf

/** A stable directory for one session, re-resolving its target on demand. */
function useDirectoryHandle(props: SeatProps, sessionId: string): ModelDirectory {
  const injected = props.directory
  return React.useMemo(() => {
    if (injected !== undefined) return injected
    return createLazyDirectory(() => directoryFor(props.ctx, sessionId))
  }, [injected, props.ctx, sessionId])
}

/**
 * A not-yet-registered session scope yields the empty snapshot, and the lazy
 * handle notifies the subscriber once the real directory appears, so the seat
 * paints its catalog without a remount.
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
 * The host's own seat calls `load()` when the menu opens; this plugin also calls
 * it on mount so the trigger can print a model name before the first click. The
 * retry covers the window in which the session scope does not exist yet.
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

/** Resolves to true when the host accepted the selection. */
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

export { snapshotOf }
