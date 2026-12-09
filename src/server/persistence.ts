/**
 * Durable per-session state.
 *
 * The session store is synchronous on purpose (the step controller reads it
 * inside the hot path), so durability is a separate, write-through layer: every
 * patch is applied to memory first and then handed to `ctx.storage.domain`,
 * which queues it on its own write chain and only resolves after the medium
 * holds it. A restart re-opens the domain and replays the stored records into
 * the in-memory store, which is what makes a session keep its switch, its
 * weights and its two forced tiers across reloads.
 *
 * The domain is opened through `ctx.inject(['storageDomain'], …)` and is
 * OPTIONAL: a host without the storage hub (or a test context) keeps the plugin
 * working with in-memory state only.
 */

import type { EffortWeights } from '../shared/types.ts'
import type { SessionPatch, SessionStore } from './store.ts'

/**
 * Name of the storage domain holding this plugin's per-session records.
 *
 * Backends accept `^[a-z][a-z0-9_]*$` as a unit name (it doubles as a file name
 * and a SQL identifier segment), so the plugin's hyphenated name cannot be used
 * verbatim — `open()` would reject it before anything is stored.
 */
export const DOMAIN_NAME = 'dsh_stochastic_thinking'

/** Prefix of the persistence log lines, matching the plugin's own. */
const LOG_PREFIX_PERSIST = '[stochastic-thinking]'

/** One stored session record: only what the user chose, never a derived value. */
export interface StoredSession {
  stochasticActive?: boolean
  weights?: EffortWeights
  firstTurnEffort?: string
  toolErrorEffort?: string
}

/**
 * The domain declaration, built here rather than through `defineDomain`.
 *
 * `@deepseek-ai/dsh-storage-domain` belongs to the HOST, not to this bundle, and
 * the host does not install it next to a linked plugin — an `import` of it from
 * this package fails to resolve at runtime and the whole persistence layer used
 * to be skipped silently. `defineDomain` only validates the spec and returns it
 * unchanged (`src/spec.ts`), and `open()` reads exactly one member of a table
 * spec: `valueSchema.parse(raw)`. A plain object with a `parse` method is
 * therefore a complete, honest declaration, and no host package is imported.
 */
export const SESSIONS_DOMAIN = Object.freeze({
  name: DOMAIN_NAME,
  version: 1,
  tables: {
    sessions: {
      valueSchema: {
        /**
         * Validate one stored record.
         * @param raw - the record as the medium holds it.
         * @returns the record itself (the shape is already the stored shape).
         */
        parse(raw: unknown): StoredSession {
          if (raw === null || typeof raw !== 'object') {
            throw new Error(`${DOMAIN_NAME}: stored session record is not an object`)
          }
          const record = raw as Record<string, unknown>
          const optional = (key: string, ok: (value: unknown) => boolean): void => {
            if (record[key] !== undefined && !ok(record[key])) {
              throw new Error(`${DOMAIN_NAME}: stored session field "${key}" is invalid`)
            }
          }
          optional('stochasticActive', (value) => typeof value === 'boolean')
          optional('firstTurnEffort', (value) => typeof value === 'string' && value !== '')
          optional('toolErrorEffort', (value) => typeof value === 'string' && value !== '')
          optional('weights', (value) => {
            if (value === null || typeof value !== 'object') return false
            return Object.values(value as Record<string, unknown>)
              .every((weight) => typeof weight === 'number' && Number.isFinite(weight) && weight >= 0)
          })
          return record as StoredSession
        },
      },
    },
  },
})

/** The part of an opened domain this module uses. */
export interface SessionsTable {
  get(key: string): StoredSession | undefined
  put(key: string, value: StoredSession): Promise<void>
  delete(key: string): Promise<boolean>
  entries(): IterableIterator<[string, StoredSession]>
}

/** What a persistence bridge needs from the host. */
export interface PersistenceDeps {
  /** The in-memory store the records are replayed into and written from. */
  store: SessionStore
  /** Log one line; failures are reported, never thrown at the caller. */
  log(message: string): void
}

/** The persistence bridge. */
export interface SessionPersistence {
  /** Replay every stored record into the in-memory store. */
  restore(): void
  /** Write one session's current state durably (fire-and-forget). */
  save(sessionId: string): void
  /** Drop one session's stored record. */
  forget(sessionId: string): void
}

/** The subset of a `SessionPatch` worth persisting. */
function recordOf(patch: SessionPatch): StoredSession | undefined {
  const record: StoredSession = {}
  if (typeof patch.stochasticActive === 'boolean') record.stochasticActive = patch.stochasticActive
  if (patch.weights !== undefined) record.weights = { ...patch.weights }
  if (typeof patch.firstTurnEffort === 'string') record.firstTurnEffort = patch.firstTurnEffort
  if (typeof patch.toolErrorEffort === 'string') record.toolErrorEffort = patch.toolErrorEffort
  return Object.keys(record).length === 0 ? undefined : record
}

/**
 * Bind the in-memory store to a durable table.
 *
 * `restore()` must run before the first read so a session keeps what it had; the
 * caller owns the domain handle and closes it as its own effect disposer.
 * @param table - the opened `sessions` table.
 * @param deps - the store and the logger.
 * @returns the bridge.
 */
export function createPersistence(table: SessionsTable, deps: PersistenceDeps): SessionPersistence {
  const { store, log } = deps
  /** Session ids whose record is on disk; only those can be forgotten. */
  const known = new Set<string>()

  const save = (sessionId: string): void => {
    if (sessionId === '') return
    const entry = store.read(sessionId)
    // A session nobody configured has nothing worth writing; leaving it absent
    // is what lets it follow the settings-page defaults as they change.
    if (!entry.overridden) return
    const record: StoredSession = {
      stochasticActive: entry.stochasticActive,
      weights: { ...entry.weights },
      firstTurnEffort: entry.firstTurnEffort,
      toolErrorEffort: entry.toolErrorEffort,
    }
    known.add(sessionId)
    void table.put(sessionId, record).catch((error: unknown) => {
      log(`could not persist session ${sessionId}: ${String((error as Error)?.message ?? error)}`)
    })
  }

  return {
    restore() {
      try {
        for (const [sessionId, record] of table.entries()) {
          known.add(sessionId)
          // A record stores only what the user chose; replaying it through the
          // ordinary patch path keeps validation in one place.
          store.patch(sessionId, {
            ...(typeof record.stochasticActive === 'boolean' ? { stochasticActive: record.stochasticActive } : {}),
            ...(record.weights === undefined ? {} : { weights: record.weights }),
            ...(typeof record.firstTurnEffort === 'string' ? { firstTurnEffort: record.firstTurnEffort } : {}),
            ...(typeof record.toolErrorEffort === 'string' ? { toolErrorEffort: record.toolErrorEffort } : {}),
          })
        }
      } catch (error) {
        log(`could not restore sessions: ${String((error as Error)?.message ?? error)}`)
      }
    },
    save,
    forget(sessionId) {
      if (!known.delete(sessionId)) return
      void table.delete(sessionId).catch((error: unknown) => {
        log(`could not forget session ${sessionId}: ${String((error as Error)?.message ?? error)}`)
      })
    },
  }
}

/** The persistence surface the controller and the routes call after a patch. */
export interface SessionWriter {
  /** Persist the fields this patch touched. */
  after(sessionId: string, patch: SessionPatch): void
  /** Persist whatever the session now holds. */
  now(sessionId: string): void
  /** Drop one session's stored record (the reset path). */
  forget(sessionId: string): void
}

/**
 * Wrap a store so every patch is written through to the durable table.
 *
 * The controller and the routes keep calling `patch()`; this writer is the one
 * place that knows a change must also reach the medium, so no call site can
 * forget it.
 * @param persistence - the durable bridge, when the host provides storage.
 * @returns the writer to call after a patch.
 */
export function createWriter(persistence: SessionPersistence | undefined): SessionWriter {
  return {
    after(sessionId, patch) {
      if (persistence === undefined) return
      if (recordOf(patch) === undefined) return
      persistence.save(sessionId)
    },
    now(sessionId) {
      persistence?.save(sessionId)
    },
    forget(sessionId) {
      persistence?.forget(sessionId)
    },
  }
}

/** The host surface the mount needs (the plugin context, narrowed). */
export interface PersistenceHost {
  inject?: (deps: string[], callback: (scoped: PersistenceHost) => unknown) => unknown
  effect?: (callback: () => unknown, label?: string) => unknown
  storageDomain?: { open?: (spec: unknown) => Promise<unknown> }
}

/**
 * Open the domain when the storage hub appears and replay what it holds.
 *
 * Returns immediately: until the domain is open the writer is a no-op, which is
 * exactly the behaviour of a host without storage. Once open, every later write
 * is queued behind the same promise, so nothing is lost while it settles.
 * @param host - the plugin context.
 * @param store - the in-memory session store.
 * @param log - one line per failure; never throws.
 * @returns the writer to call after each patch.
 */
export function mountPersistence(host: PersistenceHost, store: SessionStore, log: (line: string) => void): SessionWriter {
  let persistence: SessionPersistence | undefined
  /** The opened handle, kept so the fiber can close it. */
  let opened: { close?: () => Promise<void> } | undefined
  /** Patches applied before the domain finished opening. */
  const pending = new Set<string>()

  const open = async (scoped: PersistenceHost): Promise<void> => {
    const domain = scoped.storageDomain
    if (domain?.open === undefined) return
    const handle = await domain.open(SESSIONS_DOMAIN)
    opened = handle as { close?: () => Promise<void> }
    // The handle exposes tables through `table(name)`, not a `tables` map: an
    // earlier version read `handle.tables.sessions` and silently got
    // `undefined`, so nothing was ever stored.
    const table = (handle as { table?: (name: string) => SessionsTable | undefined }).table?.('sessions')
    if (table === undefined) {
      log(`${LOG_PREFIX_PERSIST} storage domain opened without a "sessions" table`)
      return
    }
    const bridge = createPersistence(table, { store, log })
    bridge.restore()
    persistence = bridge
    // Anything configured while the domain was still opening is written now.
    for (const sessionId of pending) bridge.save(sessionId)
    pending.clear()
  }

  const mount = (scoped: PersistenceHost): (() => void) | undefined => {
    if (scoped.storageDomain?.open === undefined) return undefined
    void open(scoped).catch((error: unknown) => {
      log(`storage unavailable, sessions stay in memory: ${String((error as Error)?.message ?? error)}`)
    })
    // The fiber owns the handle: closing it is what flushes the write chain.
    return () => {
      persistence = undefined
      void opened?.close?.().catch(() => undefined)
      opened = undefined
    }
  }

  if (typeof host.inject === 'function') {
    host.inject(['storageDomain'], (scoped) => {
      const dispose = mount(scoped as PersistenceHost)
      if (dispose === undefined) return
      const effect = (scoped as PersistenceHost).effect
      if (typeof effect === 'function') effect(() => dispose, `${DOMAIN_NAME}: persistence`)
    })
  }

  return {
    after(sessionId, patch) {
      if (persistence !== undefined) persistence.save(sessionId)
      else if (recordOf(patch) !== undefined) pending.add(sessionId)
    },
    now(sessionId) {
      if (persistence !== undefined) persistence.save(sessionId)
      else pending.add(sessionId)
    },
    forget(sessionId) {
      pending.delete(sessionId)
      persistence?.forget(sessionId)
    },
  }
}
