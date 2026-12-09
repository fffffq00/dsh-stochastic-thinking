/**
 * The injected face of the model seat.
 *
 * A slot registration's `inject` factory is the only way a component receives
 * plugin-private capabilities: for a `session`-scoped slot it is called with the
 * bound `sessionId`, and it may close over the client context.
 *
 * The one rule this module exists to enforce: `ctx.modelDirectories` may only be
 * READ from a context that declares it. Cordis resolves services through a
 * proxy that throws `cannot get property "modelDirectories" without inject` for
 * an undeclared read, so a bare `ctx.modelDirectories` inside a plugin that does
 * not list the service is always an exception — and catching it silently leaves
 * the seat with an empty catalog forever (the "正在读取模型目录" spinner). The
 * service therefore arrives through `ctx.inject(['slots', 'modelDirectories'], …)`
 * (see `index.tsx`) and is INSTALLED here, which is what the seat, the label and
 * the dock badge all read afterwards.
 *
 * The directory itself is resolved lazily: the session scope is registered by
 * the Session plugin, and a render that happens one tick earlier must not pin an
 * empty directory for the rest of the page's life.
 */

import type { DirectoryState, ModelDirectory, ModelSelection } from './types.ts'
import { EMPTY_DIRECTORY } from './types.ts'

/** The `ctx.modelDirectories` service, as far as this plugin reads it. */
export interface ModelDirectories {
  directoryFor?: (sessionId: string) => ModelDirectory | undefined
}

/** Anything that may carry the service (the client context, or an injected scope). */
export interface FaceHost {
  modelDirectories?: ModelDirectories
}

/**
 * The service installed by the deferred injection.
 *
 * Module scope on purpose: the label slot, the dock badge and the seat are
 * separate registrations whose owner props never include the client context, so
 * they cannot reach `ctx` themselves. One installation point serves them all.
 */
let installed: ModelDirectories | undefined

/**
 * Remember the resolved `modelDirectories` service.
 * @param models - the service from an injected scope; ignored when absent.
 */
export function installModelDirectories(models: ModelDirectories | undefined): void {
  if (models === undefined || models === null) return
  installed = models
}

/**
 * Forget the installed service (its owning scope unloaded).
 * @param models - the service that is going away; a later one is kept.
 */
export function uninstallModelDirectories(models?: ModelDirectories | undefined): void {
  if (models !== undefined && models !== installed) return
  installed = undefined
}

/**
 * The service installed so far.
 * @returns the service, or undefined before the deferred injection fired.
 */
export function installedModelDirectories(): ModelDirectories | undefined {
  return installed
}

/**
 * Pick the service from a host context, falling back to the installed one.
 *
 * The host read stays inside a `try`: a context that did not declare
 * `modelDirectories` throws, and that must degrade to "no catalog" rather than
 * crash the composer.
 * @param host - the client context or an injected scope.
 * @returns the service, when one is reachable.
 */
export function modelDirectoriesOf(host: FaceHost | undefined): ModelDirectories | undefined {
  if (host !== undefined && host !== null) {
    try {
      const models = host.modelDirectories
      if (models !== undefined && models !== null) return models
    } catch {
      // Undeclared service: the installed one (if any) is the answer.
    }
  }
  return installed
}

/**
 * Resolve one session's directory without throwing.
 * @param host - the client context (or anything carrying `modelDirectories`).
 * @param sessionId - the bound session.
 * @returns the directory, when the host serves one.
 */
export function directoryFor(host: FaceHost | undefined, sessionId: string): ModelDirectory | undefined {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  const models = modelDirectoriesOf(host)
  if (models?.directoryFor === undefined) return undefined
  try {
    return models.directoryFor(sessionId)
  } catch {
    // The session scope is not registered yet; the lazy wrapper retries.
    return undefined
  }
}

/**
 * Read one directory snapshot.
 * @param directory - the session's directory.
 * @returns the snapshot, or an empty one before the catalog arrives.
 */
export function snapshotOf(directory: ModelDirectory | undefined): DirectoryState {
  try {
    return directory?.store?.getSnapshot?.() ?? EMPTY_DIRECTORY
  } catch {
    return EMPTY_DIRECTORY
  }
}

/**
 * A directory that re-resolves its target on every call.
 *
 * The store handle is stable (so React keeps one subscription) while the
 * delegate behind it is looked up again each time, which is what lets a seat
 * rendered before the session scope existed start working without a remount.
 * `load` and `select` delegate on every call for the same reason: a host that
 * appears after the first render must still be reachable.
 * @param resolve - the late lookup.
 * @returns a directory whose members delegate to the resolved one.
 */
export function createLazyDirectory(resolve: () => ModelDirectory | undefined): ModelDirectory {
  const store = {
    getSnapshot: (): DirectoryState => snapshotOf(resolve()),
    subscribe: (listener: () => void): (() => void) => {
      let bound: ModelDirectory | undefined
      let dispose: (() => void) | undefined
      let settled = false
      const bind = (): void => {
        const next = resolve()
        if (next === bound) return
        dispose?.()
        dispose = undefined
        bound = next
        const off = next?.store?.subscribe?.(listener)
        dispose = typeof off === 'function' ? off : undefined
        // A late binding is a real change: tell the subscriber so the seat
        // re-renders with the catalog it could not read a tick earlier.
        if (settled && next !== undefined) listener()
        settled = true
      }
      bind()
      const timer = setTimeout(bind, 0) as unknown as ReturnType<typeof setTimeout>
      return () => {
        clearTimeout(timer)
        dispose?.()
      }
    },
  }
  return {
    store,
    // Always defined, so a caller can tell "ask the host" apart from "there is
    // no host": the lookup happens when it is called, not when this was built.
    load: (): Promise<unknown> => {
      try {
        return Promise.resolve(resolve()?.load?.()).catch(() => undefined)
      } catch {
        return Promise.resolve(undefined)
      }
    },
    select: (selection: ModelSelection): Promise<unknown> => {
      try {
        const target = resolve()
        if (target?.select === undefined) return Promise.resolve({ ok: false })
        return Promise.resolve(target.select(selection))
      } catch {
        return Promise.resolve({ ok: false })
      }
    },
  }
}

/** What every registration of this plugin receives through `inject`. */
export interface SeatInjected {
  /** The session this occurrence is bound to (echoed for convenience). */
  sessionId: string
  /** The session's shared model directory (lazy until the scope exists). */
  directory: ModelDirectory
  /** Ensure the catalog is loaded (errors land on the directory's own status). */
  load: () => void
  /** Submit a complete provider/model/effort selection. */
  select: (selection: ModelSelection) => Promise<boolean>
}

/**
 * Build the `inject` factory every registration of this plugin shares.
 *
 * The host is whichever carrier of `modelDirectories` is reachable: the explicit
 * `models` service when the deferred injection produced one, otherwise the
 * injected scope itself. That order matters — passing a scope that does not
 * expose the service (or an explicit `undefined`) is what left the seat with a
 * permanently empty catalog while the rest of the composer worked.
 * @param host - the client context captured at mount time.
 * @param models - the service resolved by the deferred injection, when known.
 * @returns `(sessionId) => SeatInjected`.
 */
export function createSeatFace(
  host: FaceHost | undefined,
  models?: ModelDirectories | undefined,
): (sessionId: string) => SeatInjected {
  const carrier: FaceHost | undefined = models === undefined ? host : { modelDirectories: models }
  return (sessionId) => {
    // Always lazy: the session scope may not be registered yet at inject time.
    const directory = createLazyDirectory(() => directoryFor(carrier, sessionId))
    return {
      sessionId,
      directory,
      load: () => {
        try {
          void Promise.resolve(directory.load?.()).catch(() => {
            // The directory publishes its own failure; nothing to add here.
          })
        } catch {
          // A host without a catalog simply leaves the seat empty.
        }
      },
      select: async (selection: ModelSelection): Promise<boolean> => {
        try {
          const result = await Promise.resolve(directory.select?.(selection)) as { ok?: boolean } | undefined
          // The host answers a RemoteResult; only an explicit `ok: false` fails.
          return result === undefined ? true : result.ok !== false
        } catch {
          return false
        }
      },
    }
  }
}
