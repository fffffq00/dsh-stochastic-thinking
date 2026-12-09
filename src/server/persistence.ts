/**
 * Durable state in ONE json file under the DSH home.
 *
 * The file holds two maps, both keyed by `provider/model`:
 *   - `models`   — the global default of every model, what a new conversation
 *                  starts from;
 *   - `sessions` — per-conversation records, created lazily, capped to the most
 *                  recently active conversations.
 *
 * Layout: `<DSH_HOME>/dsh-stochastic-thinking.json`, where `DSH_HOME` is
 * `process.env.DSH_HOME` or `~/.dsh`. Writes are debounced (200 ms) and published
 * by writing a temporary file and renaming it over the target, so a crash never
 * leaves a half-written document. A corrupt file is moved aside and rebuilt —
 * losing state is bad, failing to start is worse.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { ModelProfile } from '../shared/types.ts'
import type { SessionStore, StoredSessionRecord } from './store.ts'

/** File name of the state document. */
export const FILE_NAME = 'dsh-stochastic-thinking.json'

/** How long a burst of writes is collapsed into one file publication. */
export const DEBOUNCE_MS = 200

/** The document on disk. */
export interface StateFile {
  version: number
  models: Record<string, ModelProfile>
  sessions: Record<string, StoredSessionRecord>
}

/** An empty document, used when nothing was ever written. */
export function emptyState(): StateFile {
  return { version: 1, models: {}, sessions: {} }
}

/**
 * The DSH home directory.
 * @returns `$DSH_HOME`, or `~/.dsh` when it is not set.
 */
export function dshHome(): string {
  const configured = process.env.DSH_HOME
  return configured !== undefined && configured !== '' ? configured : join(homedir(), '.dsh')
}

/**
 * Absolute path of the state document.
 * @param home - overrides {@link dshHome} (tests, and hosts with their own home).
 * @returns the file path.
 */
export function statePath(home?: string): string {
  return join(home ?? dshHome(), FILE_NAME)
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Keep only the recognized fields of one profile, dropping everything else. */
function sanitizeProfile(raw: unknown): ModelProfile | undefined {
  if (!isRecord(raw)) return undefined
  const profile: ModelProfile = {}
  if (typeof raw.stochasticActive === 'boolean') profile.stochasticActive = raw.stochasticActive
  if (isRecord(raw.weights)) {
    const weights: Record<string, number> = {}
    for (const [tier, weight] of Object.entries(raw.weights)) {
      const number = Number(weight)
      if (Number.isFinite(number) && number >= 0) weights[tier] = number
    }
    profile.weights = weights
  }
  if (typeof raw.firstTurnEffort === 'string' && raw.firstTurnEffort !== '') profile.firstTurnEffort = raw.firstTurnEffort
  if (typeof raw.toolErrorEffort === 'string' && raw.toolErrorEffort !== '') profile.toolErrorEffort = raw.toolErrorEffort
  if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) profile.updatedAt = raw.updatedAt
  return Object.keys(profile).length === 0 ? undefined : profile
}

/** Keep only the recognized fields of every entry of a map. */
function sanitizeProfiles(raw: unknown): Record<string, ModelProfile> {
  const out: Record<string, ModelProfile> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    const profile = sanitizeProfile(value)
    if (profile !== undefined) out[key] = profile
  }
  return out
}

/** Keep only the recognized fields of every conversation record. */
function sanitizeSessions(raw: unknown): Record<string, StoredSessionRecord> {
  const out: Record<string, StoredSessionRecord> = {}
  if (!isRecord(raw)) return out
  for (const [sessionId, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue
    const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0
    out[sessionId] = { updatedAt, models: sanitizeProfiles(value.models) }
  }
  return out
}

/**
 * Parse one state document, tolerating anything a hand edit may have left.
 * @param text - the file contents.
 * @returns the sanitized document.
 * @throws when the text is not a JSON object at all (the caller backs it up).
 */
export function parseState(text: string): StateFile {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed)) throw new Error('state file is not a JSON object')
  return { version: 1, models: sanitizeProfiles(parsed.models), sessions: sanitizeSessions(parsed.sessions) }
}

/** What a load found. */
export interface LoadResult {
  state: StateFile
  /** True when the file was absent: a normal first run, not an error. */
  created: boolean
  /** The path the corrupt file was moved to, when it had to be replaced. */
  backup?: string
}

/**
 * Read the state document, creating an empty one on first run.
 *
 * A corrupt document is renamed to `<file>.corrupt-<timestamp>` and replaced by
 * an empty one: the plugin must always start, and the user keeps the bytes.
 * @param home - overrides {@link dshHome}.
 * @param now - timestamp used in the backup name (injectable for tests).
 * @returns the loaded state and what happened to the file.
 */
export function loadState(home?: string, now: number = Date.now()): LoadResult {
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
 * Publish one document atomically.
 *
 * The new bytes are written to a sibling temporary file and renamed over the
 * target, so a reader (or a crash) sees either the old document or the new one.
 * @param path - the target file.
 * @param state - the document.
 */
export function writeStateNow(path: string, state: StateFile): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
}

/** The persistence handle the plugin holds. */
export interface Persistence {
  /** The file this handle owns. */
  path: string
  /** Queue a debounced flush of the store's current state. */
  save(): void
  /** Flush immediately (shutdown, and tests). */
  flush(): void
  /** Stop the pending timer without writing. */
  dispose(): void
}

/**
 * Bind a store to its document.
 *
 * `flush` is serialized by the caller's own event loop: two saves never publish
 * concurrently, and a save that arrives while one is running simply replaces the
 * pending timer.
 * @param store - the live session store.
 * @param options - home directory, debounce override and a log sink.
 * @returns the handle.
 */
export function createPersistence(
  store: SessionStore,
  options: { home?: string; debounceMs?: number; log?: (line: string) => void } = {},
): Persistence {
  const path = statePath(options.home)
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    try {
      writeStateNow(path, { version: 1, models: store.modelProfiles(), sessions: store.sessionRecords() })
    } catch (error) {
      options.log?.(`could not write ${path}: ${String((error as Error)?.message ?? error)}`)
    }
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
    dispose() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    },
  }
}

/**
 * Load the document into a store.
 * @param store - the store to fill.
 * @param options - home directory and a log sink.
 * @returns what the load found.
 */
export function restorePersistence(
  store: SessionStore,
  options: { home?: string; log?: (line: string) => void } = {},
): LoadResult {
  const result = loadState(options.home)
  store.loadModels(result.state.models)
  store.loadSessions(result.state.sessions)
  if (result.backup !== undefined) {
    options.log?.(`state file was corrupt, moved to ${result.backup} and rebuilt`)
  }
  return result
}
