/**
 * Session-scoped state: the Stochastic switch, the tier weights, the two forced
 * tiers, the last draw and the per-session draw counter.
 *
 * Config supplies the defaults; a session that has never been touched follows
 * those defaults (which is why editing the settings card still affects untouched
 * sessions), while an explicit per-session choice always wins over them.
 *
 * The forced tiers are plain tier ids, not switches: the first step of a human
 * message and the step after a failed tool each run at exactly the tier the user
 * picked, chosen from what the current model advertises.
 */

import { effectiveWeights, normalizeWeights } from '../shared/math.ts'
import {
  DEFAULT_WEIGHTS,
  type DrawRecord,
  type EffortWeights,
  type LastDecision,
  type SessionEntry,
  type SessionMode,
  type TierId,
} from '../shared/types.ts'

/** The defaults a config reload carries into untouched sessions. */
export interface StoreDefaults {
  stochasticActive?: boolean
  weights?: EffortWeights
  /** The tier a first step of a human message runs at. */
  firstTurnEffort?: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort?: TierId
}

/** One partial edit of a session's state. */
export interface SessionPatch {
  stochasticActive?: boolean
  weights?: EffortWeights
  /** Per-session tier for a first step. */
  firstTurnEffort?: TierId
  /** Per-session tier for a step after a failed tool. */
  toolErrorEffort?: TierId
  /** Count one draw and remember it as the session's last decision. */
  record?: DrawRecord
}

/** The config keys {@link SessionStore.mode} reads. */
export interface ModeConfig {
  firstTurnEffort: TierId
  toolErrorEffort: TierId
  /** The configured weight table, used when a session has none of its own. */
  weights?: EffortWeights
}

/** The plugin-owned session store. */
export interface SessionStore {
  /** @returns the effective state of one session. */
  read(id: string): SessionEntry
  /** @returns the sampling mode of one session. */
  mode(id: string, config: ModeConfig): SessionMode
  /** Merge a partial patch into one session's state. */
  patch(id: string, patch: SessionPatch): SessionEntry
  /** Forget every per-session override. */
  clear(): void
  /** @returns every session the store knows about. */
  entries(): SessionEntry[]
  /** Update the defaults a future config reload carries. */
  setDefaults(next: StoreDefaults): void
  /** The last decision applied anywhere, for the stats card. */
  lastDecision(): LastDecision | null
  /** Remember the decision that was just applied. */
  remember(decision: LastDecision | null): void
}

/** A stored override; every field optional so it can start empty. */
interface Override {
  stochasticActive?: boolean
  weights?: EffortWeights
  firstTurnEffort?: TierId
  toolErrorEffort?: TierId
  lastEffort?: string | null
  lastReason?: SessionEntry['lastReason']
  lastRoll?: number | null
  draws?: number
}

/** Whether a value is a usable tier id. */
function isTier(value: unknown): value is TierId {
  return typeof value === 'string' && value !== ''
}

/**
 * The plugin-owned session store.
 * @param defaults - the normalized config's per-session defaults.
 * @returns a store with `read`, `mode`, `patch`, `clear`, `entries`, `setDefaults`.
 */
export function createSessionStore(defaults: StoreDefaults = {}): SessionStore {
  const overrides = new Map<string, Override>()
  const currentDefaults: Required<StoreDefaults> = {
    // A session nobody configured is NOT sampling: it follows the config, and
    // the config starts at `false`, so an untouched conversation keeps the tier
    // the user picked. Only an explicit per-session switch turns sampling on.
    stochasticActive: defaults.stochasticActive ?? false,
    weights: { ...DEFAULT_WEIGHTS },
    firstTurnEffort: defaults.firstTurnEffort ?? 'max',
    toolErrorEffort: defaults.toolErrorEffort ?? 'high',
    ...defaults,
  }
  let last: LastDecision | null = null

  const entryOf = (id: string): SessionEntry => {
    const existing = overrides.get(id)
    return {
      id,
      stochasticActive: existing?.stochasticActive ?? currentDefaults.stochasticActive,
      weights: { ...(existing?.weights ?? currentDefaults.weights) },
      firstTurnEffort: existing?.firstTurnEffort ?? currentDefaults.firstTurnEffort,
      toolErrorEffort: existing?.toolErrorEffort ?? currentDefaults.toolErrorEffort,
      overridden: existing !== undefined,
      lastEffort: existing?.lastEffort ?? null,
      lastReason: existing?.lastReason ?? null,
      lastRoll: existing?.lastRoll ?? null,
      draws: existing?.draws ?? 0,
    }
  }

  return {
    read(id) {
      return entryOf(String(id ?? ''))
    },
    mode(id, config) {
      const entry = entryOf(String(id ?? ''))
      return {
        stochasticActive: entry.stochasticActive,
        // A session with no table of its own samples the configured defaults; an
        // empty table is "no opinion", resolved per model at draw time, so it is
        // never replaced by invented tier names here.
        weights: effectiveWeights(entry.weights, currentDefaults.weights),
        firstTurnEffort: config.firstTurnEffort,
        toolErrorEffort: config.toolErrorEffort,
      }
    },
    patch(id, patch) {
      const key = String(id ?? '')
      const existing: Override = { ...(overrides.get(key) ?? entryOf(key)) }
      if (typeof patch.stochasticActive === 'boolean') existing.stochasticActive = patch.stochasticActive
      if (patch.weights !== undefined) {
        // A patch REPLACES the table: the panel sends the model's complete tier
        // list on every drag, and merging would keep stale keys from a previous
        // model alive forever.
        existing.weights = normalizeWeights(patch.weights)
      }
      if (isTier(patch.firstTurnEffort)) existing.firstTurnEffort = patch.firstTurnEffort
      if (isTier(patch.toolErrorEffort)) existing.toolErrorEffort = patch.toolErrorEffort
      if (patch.record !== undefined) {
        existing.draws = (existing.draws ?? 0) + 1
        existing.lastEffort = patch.record.effort ?? null
        existing.lastReason = patch.record.reason ?? null
        existing.lastRoll = typeof patch.record.roll === 'number' ? patch.record.roll : null
      }
      overrides.set(key, existing)
      return entryOf(key)
    },
    clear() {
      overrides.clear()
    },
    entries() {
      return [...overrides.keys()].map(entryOf)
    },
    setDefaults(next) {
      if (typeof next?.stochasticActive === 'boolean') currentDefaults.stochasticActive = next.stochasticActive
      if (next?.weights !== undefined) currentDefaults.weights = normalizeWeights(next.weights)
      if (isTier(next?.firstTurnEffort)) currentDefaults.firstTurnEffort = next.firstTurnEffort
      if (isTier(next?.toolErrorEffort)) currentDefaults.toolErrorEffort = next.toolErrorEffort
    },
    lastDecision() {
      return last
    },
    remember(decision) {
      last = decision
    },
  }
}
