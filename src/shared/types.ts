/**
 * Shared data structures of dsh-stochastic-thinking.
 *
 * Server and browser code both read the shapes below: the per-session state, the
 * draw statistics, and the decision record the composer badge renders. They are
 * plain, JSON-safe objects so the same value survives a `fetch()` round trip
 * unchanged.
 */

/** Namespace of the plugin, the settings form and the client locale. */
export const NS = 'stochastic-thinking'

/** Route serving the live per-session state. */
export const STATE_PATH = '/api/dsh-stochastic-thinking/state'

/** Route serving the running draw statistics. */
export const STATS_PATH = '/api/dsh-stochastic-thinking/stats'

/** Route dropping every per-session override. */
export const RESET_PATH = '/api/dsh-stochastic-thinking/reset'

/** Prefix of every log line the server prints. */
export const LOG_PREFIX = '[stochastic-thinking]'

/** Display name used for fiber diagnostics and loader logs. */
export const name = 'stochastic-thinking'

/** One reasoning tier id as the adapters spell it. */
export type TierId = string

/** A tier weight table: tier id → non-negative weight (unbounded scale). */
export type EffortWeights = Record<TierId, number>

/**
 * Default per-tier weights of the Stochastic mode: every tier equally likely.
 *
 * The table is a starting point for a session that has never been configured —
 * "each tier the same share" — not a tuning of the four DeepSeek tiers. A route
 * that advertises a different set (`off/low/high/max`, or `minimal/low/high/max`)
 * is normalized over its own tiers, so equal weights stay equal whatever the
 * model offers.
 */
export const DEFAULT_WEIGHTS: Readonly<EffortWeights> = Object.freeze({ minimal: 1, low: 1, high: 1, max: 1 })

/** Effort ids that mean "do not reason", most explicit first. */
export const SKIP_EFFORTS: ReadonlyArray<TierId> = Object.freeze(['off', 'none', 'minimal', 'disabled'])

/**
 * Why a step was decided.
 *
 * `unsupported` is not a draw: it means the adapter advertised no selectable
 * reasoning effort for the current route, so the plugin left the model selection
 * exactly as the user had it.
 */
export type DecisionReason = 'sample' | 'first-step' | 'tool-error' | 'unsupported'

/** The sampling mode a decision was taken in. */
export type DecisionMode = 'fixed' | 'stochastic'

/** Per-step facts feeding one decision. */
export interface StepState {
  /** The step opens a turn with a human prompt. */
  firstStep?: boolean
  /** The previous tool call failed. */
  toolError?: boolean
}

/** One tier row of a normalized weight table. */
export interface WeightEntry {
  tier: TierId
  weight: number
  probability: number
}

/** A weight table normalized over the tiers a model advertises. */
export interface NormalizedWeights {
  entries: WeightEntry[]
  total: number
  /** Every relevant weight was 0, so the least tier holds 100%. */
  fallback: boolean
}

/** One step's decision. */
export interface ThinkingDecision {
  think: boolean
  reason: DecisionReason
  roll: number
  /**
   * The effort to select, or `undefined` when nothing may be selected: the
   * adapter advertised no tier for this route, so the plugin must not invent one.
   */
  effort: TierId | undefined
  mode?: DecisionMode
  /** The drawn tier's share of the weight table, when the draw had one. */
  probability?: number
}

/** The weighted (Stochastic) decision. */
export interface WeightedDecision extends ThinkingDecision {
  forced?: boolean
  sampled?: TierId
  probability?: number
  entries?: WeightEntry[]
  fallback?: boolean
}

/**
 * The mode settings one session samples with.
 *
 * The two forced tiers are ordinary tier ids: a first step and a step after a
 * failed tool each run at exactly that tier. There is no on/off switch — the
 * value is always one of the tiers the current model advertises.
 */
export interface SessionMode {
  stochasticActive: boolean
  weights: EffortWeights
  /** The tier a first step of a human message runs at. */
  firstTurnEffort: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort: TierId
}

/** The last draw recorded for one session. */
export interface LastDraw {
  effort: TierId | null
  reason: DecisionReason | null
  roll: number | null
}

/** The decision record written on every step. */
export interface DrawRecord {
  effort: TierId | null
  reason: DecisionReason | null
  roll: number | null
}

/** The effective state of one session. */
export interface SessionEntry {
  id: string
  stochasticActive: boolean
  weights: EffortWeights
  /** The tier a first step of a human message runs at. */
  firstTurnEffort: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort: TierId
  /** The session holds an explicit override instead of the config defaults. */
  overridden: boolean
  lastEffort: TierId | null
  lastReason: DecisionReason | null
  lastRoll: number | null
  draws: number
}

/** The last decision applied anywhere, for the stats card. */
export interface LastDecision {
  mode: DecisionMode
  sessionId: string
  think: boolean
  reason: DecisionReason
  roll: number
  effort: TierId | null
  sampled?: TierId | null
  probability?: number | null
}

/** Running draw counters behind both the log and the browser card. */
export interface StatsSnapshot {
  draws: number
  think: number
  skip: number
  hitRate: number | null
  reasons: Record<string, number>
  tiers: Record<string, number>
}

/** One row of the tier panel, percentages already rounded for display. */
export interface TierRow {
  tier: TierId
  weight: number
  probability: number
  percent: number
}

/** The payload served on `GET /api/dsh-stochastic-thinking/state`. */
export interface StatePayload {
  enabled: boolean
  sessionId: string
  stochasticActive: boolean
  overridden: boolean
  weights: EffortWeights
  defaultWeights: EffortWeights
  /** The tier a first step runs at. */
  firstTurnEffort: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort: TierId
  model: string | null
  provider: string | null
  reasoningEffort: string | null
  offered: TierId[]
  fallback: boolean
  tiers: TierRow[]
  last: LastDraw | null
  draws: number
  stats: StatsSnapshot
  lastDecision: LastDecision | null
}

/** The payload served on `GET /api/dsh-stochastic-thinking/stats`. */
export interface StatsPayload {
  enabled: boolean
  stats: StatsSnapshot
  lastDecision: LastDecision | null
  sessions: SessionEntry[]
}
