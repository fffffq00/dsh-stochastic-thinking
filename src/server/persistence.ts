/**
 * Durable state in ONE json file: `<DSH_HOME>/dsh-stochastic-thinking.json`
 * (`DSH_HOME`, else `~/.dsh`).
 *
 * Writes are debounced (200 ms) and published by writing a temporary file and
 * renaming it over the target, so a crash never leaves a half-written document.
 * A corrupt file is moved aside and rebuilt — losing state is bad, failing to
 * start is worse. The file is never deleted: `clear()` publishes an empty
 * document, so reconfiguring never has to recreate the directory.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { SessionStore } from './store.ts'
import { applyLimits, emptyState, parseState, type StateFile, type StateLimits } from './state-file.ts'

export { applyLimits, emptyState, parseState }
export type { StateFile, StateLimits }

export const FILE_NAME = 'dsh-stochastic-thinking.json'

/** How long a burst of writes is collapsed into one file publication. */
export const DEBOUNCE_MS = 200

/** `$DSH_HOME`, or `~/.dsh` when it is not set. */
export function dshHome(): string {
  const configured = process.env.DSH_HOME
  return configured !== undefined && configured !== '' ? configured : join(homedir(), '.dsh')
}

export function statePath(home?: string): string {
  return join(home ?? dshHome(), FILE_NAME)
}

/** What a load found. */
export interface LoadResult {
  state: StateFile
  /** True when the file was absent: a normal first run, not an error. */
  created: boolean
  /** Where the corrupt file was moved, when it had to be replaced. */
  backup?: string
  droppedModels: string[]
  droppedSessions: number
}

/**
 * A corrupt document is renamed to `<file>.corrupt-<timestamp>` and replaced by
 * an empty one: the plugin must always start, and the user keeps the bytes.
 */
export function loadState(home?: string, now: number = Date.now()): Omit<LoadResult, 'droppedModels' | 'droppedSessions'> {
  const path = statePath(home)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error
    return { state: emptyState(), created: true }
  }
  try {
    return { state: parseState(text), created: false }
  } catch {
    const backup = `${path}.corrupt-${now}`
    try {
      renameSync(path, backup)
      return { state: emptyState(), created: true, backup }
    } catch {
      // Renaming failed (locked file, read-only directory): still start clean.
      return { state: emptyState(), created: true }
    }
  }
}

/**
 * Publish one document atomically: the new bytes go to a sibling temporary file
 * and are renamed over the target, so a reader (or a crash) sees either the old
 * document or the new one.
 */
export function writeStateNow(path: string, state: StateFile): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

export interface Persistence {
  path: string
  save(): void
  flush(): void
  /** Publish an empty document, in memory and on disk (the "clear" action). */
  clear(): void
  dispose(): void
}

/**
 * Bind a store to its document.
 *
 * The size limits are applied on EVERY publication, not at startup: the file is
 * the bounded artifact, and trimming the moment it is written keeps it bounded
 * without ever running a cleanup pass over a document the user did not touch.
 */
export function createPersistence(
  store: SessionStore,
  options: { home?: string; debounceMs?: number; limits?: StateLimits; log?: (line: string) => void } = {},
): Persistence {
  const path = statePath(options.home)
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS
  const limits = options.limits ?? { maxModels: Number.POSITIVE_INFINITY, maxSessionsPerModel: Number.POSITIVE_INFINITY }
  let timer: ReturnType<typeof setTimeout> | undefined

  const publish = (state: StateFile): void => {
    try {
      writeStateNow(path, state)
    } catch (error) {
      options.log?.(`could not write ${path}: ${String((error as Error)?.message ?? error)}`)
    }
  }

  /**
   * When the trim actually dropped something, the store is reloaded from the
   * trimmed document, so memory and disk agree instead of the next read
   * resurrecting a record that was just written away.
   */
  const flush = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const snapshot: StateFile = { version: 1, models: store.modelNodes() }
    const { state, droppedModels, droppedSessions } = applyLimits(snapshot, limits)
    if (droppedModels.length > 0 || droppedSessions > 0) {
      store.loadModels(state.models)
      options.log?.(`state trimmed to ${limits.maxModels} models / ${limits.maxSessionsPerModel} sessions each: dropped ${droppedModels.length} model(s), ${droppedSessions} session record(s)`)
    }
    publish(state)
  }

  return {
    path,
    save() {
      if (timer !== undefined) clearTimeout(timer)
      const handle = setTimeout(flush, debounceMs)
      // A pending flush must not keep the process alive.
      ;(handle as unknown as NodeTimer).unref?.()
      timer = handle
    },
    flush,
    clear() {
      // REPLACED by an empty document, never unlinked: this handle must stay able
      // to save again, and a deleted directory would break it.
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      store.clear()
      publish(emptyState())
    },
    dispose() {
      // Stops the timer only: the file on disk is never touched here.
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    },
  }
}

/**
 * Loading does NOT trim: the caps are enforced when the file is written, so a
 * plugin start never rewrites (or shrinks) a document on its own.
 */
export function restorePersistence(
  store: SessionStore,
  options: { home?: string; log?: (line: string) => void } = {},
): LoadResult {
  const loaded = loadState(options.home)
  store.loadModels(loaded.state.models)
  if (loaded.backup !== undefined) {
    options.log?.(`state file was corrupt, moved to ${loaded.backup} and rebuilt`)
  }
  return { ...loaded, droppedModels: [], droppedSessions: 0 }
}
