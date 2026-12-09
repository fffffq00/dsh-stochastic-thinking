/**
 * The injected face of the model seat. `ctx.modelDirectories` may only be READ
 * from a context that declares it: Cordis throws
 * `cannot get property "modelDirectories" without inject` otherwise, and
 * catching that silently leaves the seat with an empty catalog forever (the
 * "正在读取模型目录" spinner). The service arrives through
 * `ctx.inject(['slots', 'modelDirectories'], …)` (see `index.tsx`) and is
 * INSTALLED here for the seat, the label and the dock badge.
 */

import type { DirectoryState, ModelDirectory, ModelSelection } from './types.ts'
import { EMPTY_DIRECTORY } from './types.ts'

/** The `ctx.modelDirectories` service, as far as this plugin reads it. */
export interface ModelDirectories {
  directoryFor?: (sessionId: string) => ModelDirectory | undefined
}

export interface FaceHost {
  modelDirectories?: ModelDirectories
}

/** Module scope on purpose: the seat, label and badge are separate registrations whose props never include `ctx`. */
let installed: ModelDirectories | undefined

export function installModelDirectories(models: ModelDirectories | undefined): void {
  if (models === undefined || models === null) return
  installed = models
}

export function uninstallModelDirectories(models?: ModelDirectories | undefined): void {
  if (models !== undefined && models !== installed) return
  installed = undefined
}

export function installedModelDirectories(): ModelDirectories | undefined {
  return installed
}

/**
 * The host read stays inside a `try`: a context that did not declare
 * `modelDirectories` throws, and that must degrade to "no catalog" rather than
 * crash the composer.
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

export function snapshotOf(directory: ModelDirectory | undefined): DirectoryState {
  try {
    return directory?.store?.getSnapshot?.() ?? EMPTY_DIRECTORY
  } catch {
    return EMPTY_DIRECTORY
  }
}

/**
 * A directory that re-resolves its target on every call: the store handle stays
 * stable (so React keeps one subscription) while the delegate is looked up each
 * time, which is what lets a seat rendered before the session scope existed
 * start working without a remount.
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
        // A late binding is a real change: re-render with the catalog that
        // could not be read a tick earlier.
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
interface SeatInjected {
  sessionId: string
  /** The session's shared model directory (lazy until the scope exists). */
  directory: ModelDirectory
  /** Ensure the catalog is loaded (errors land on the directory's own status). */
  load: () => void
  select: (selection: ModelSelection) => Promise<boolean>
}

/**
 * Build the `inject` factory every registration of this plugin shares. Passing a
 * scope that does not expose `modelDirectories` (or an explicit `undefined`) is
 * what once left the seat with a permanently empty catalog.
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
