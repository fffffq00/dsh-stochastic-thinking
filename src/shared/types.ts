/** JSON-safe shapes: the same value survives a `fetch()` round trip unchanged. */

/** Must match the settings form and the client locale. */
export const NS = 'stochastic-thinking'

export const STATE_PATH = '/api/dsh-stochastic-thinking/state'
export const STATS_PATH = '/api/dsh-stochastic-thinking/stats'
export const RESET_PATH = '/api/dsh-stochastic-thinking/reset'
export const LOG_PREFIX = '[stochastic-thinking]'
export const name = 'stochastic-thinking'

/** One reasoning tier id as the adapters spell it. */
export type TierId = string

/** tier id → non-negative weight, unbounded scale. */
export type EffortWeights = Record<TierId, number>

/**
 * Default Stochastic weights: an EMPTY table means "no opinion", resolved per
 * model over the tiers the route actually advertises (equal shares). Fixed keys
 * would be wrong: adapters do not share a tier vocabulary (`none/medium/high`
 * vs `none/low/high/max` vs `minimal/low/high/max`), so a model missing from
 * the table would draw 0 everywhere.
 *
 * A non-empty table is honored as written, including an explicit `0`.
 */
export const DEFAULT_WEIGHTS: Readonly<EffortWeights> = Object.freeze({})

/** Effort ids that mean "do not reason", most explicit first. */
export const SKIP_EFFORTS: ReadonlyArray<TierId> = Object.freeze(['off', 'none', 'minimal', 'disabled'])

/**
 * `unsupported` is not a draw: the adapter advertised no selectable effort, so
 * the model selection was left exactly as the user had it.
 */
export type DecisionReason = 'sample' | 'first-step' | 'tool-error' | 'unsupported'

type DecisionMode = 'fixed' | 'stochastic'

export interface StepState {
  firstStep?: boolean
  toolError?: boolean
}

export interface WeightEntry {
  tier: TierId
  weight: number
  probability: number
}

export interface NormalizedWeights {
  entries: WeightEntry[]
  total: number
  /** Every relevant weight was 0, so the least tier holds 100%. */
  fallback: boolean
  /** The table named none of this model's tiers, so every tier was weighted equally. */
  even: boolean
}

export interface ThinkingDecision {
  think: boolean
  reason: DecisionReason
  roll: number
  /**
   * `undefined` when nothing may be selected: the adapter advertised no tier for
   * this route, so the plugin must not invent one.
   */
  effort: TierId | undefined
  mode?: DecisionMode
  /** The drawn tier's share of the weight table, when the draw had one. */
  probability?: number
}

export interface WeightedDecision extends ThinkingDecision {
  forced?: boolean
  sampled?: TierId
  probability?: number
  entries?: WeightEntry[]
  fallback?: boolean
}

/**
 * The two forced tiers are ordinary tier ids and always name a tier the current
 * model advertises — there is no on/off switch for them.
 */
export interface SessionMode {
  stochasticActive: boolean
  weights: EffortWeights
  /** The tier a first step of a human message runs at. */
  firstTurnEffort: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort: TierId
}

interface LastDraw {
  effort: TierId | null
  reason: DecisionReason | null
  roll: number | null
}

export interface DrawRecord {
  effort: TierId | null
  reason: DecisionReason | null
  roll: number | null
}

export interface SessionEntry {
  id: string
  stochasticActive: boolean
  weights: EffortWeights
  firstTurnEffort: TierId
  toolErrorEffort: TierId
  /** The session holds an explicit override instead of the config defaults. */
  overridden: boolean
  source: ProfileSource
  lastEffort: TierId | null
  lastReason: DecisionReason | null
  lastRoll: number | null
  draws: number
}

/**
 * `init` means neither a session nor a model record exists, so the value is a
 * preview computed from the model's own tiers and `weightInitMode` (never stored).
 */
export type ProfileSource = 'session' | 'model' | 'init'

export const DEFAULT_MAX_MODELS = 10
export const DEFAULT_MAX_SESSIONS_PER_MODEL = 100

/**
 * Only two strategies on purpose. A "reuse the last model's weights" strategy was
 * removed: it mapped one model's tier vocabulary onto another's, the bug class
 * this plugin keeps having to fix.
 */
export type WeightInitMode = 'equal' | 'random'

export interface ModelProfile {
  stochasticActive?: boolean
  weights?: EffortWeights
  firstTurnEffort?: TierId
  toolErrorEffort?: TierId
  /** Last write or use; drives the size caps. */
  updatedAt?: number
}

export interface SessionModelEntry extends ModelProfile {}

export interface ModelNode extends ModelProfile {
  updatedAt?: number
  /** `sessionId → profile`. Absent/empty means no conversation customized it. */
  sessions: Record<string, SessionModelEntry>
}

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

/**
 * Per model because tier vocabularies differ: a `max` drawn on one model means
 * nothing on another, and a merged histogram would report tiers the current
 * model cannot offer.
 */
interface ModelTierHits {
  /** `provider/model`. */
  modelKey: string
  tiers: Record<string, number>
  /** The sum of `tiers` plus any tier the model no longer advertises. */
  draws: number
}

export interface SessionTierHits {
  sessionId: string
  models: ModelTierHits[]
}

export interface StatsSnapshot {
  draws: number
  think: number
  skip: number
  hitRate: number | null
  reasons: Record<string, number>
  tiers: Record<string, number>
}

export interface TierRow {
  tier: TierId
  weight: number
  probability: number
  percent: number
}

export interface StatePayload {
  enabled: boolean
  sessionId: string
  /** `provider/model` of the route this payload describes; '' when none is known. */
  modelKey: string
  stochasticActive: boolean
  overridden: boolean
  /** This session, the model default, or a live preview. */
  source: ProfileSource
  weights: EffortWeights
  /** The plugin-wide tier weights, when the config still carries them. */
  defaultWeights: EffortWeights
  firstTurnEffort: TierId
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
  /**
   * Ordered most recently used first, so the badge's popover shows the current
   * model on top and can stop there when the conversation only ever used one.
   */
  hits: SessionTierHits
}

export interface StatsPayload {
  enabled: boolean
  stats: StatsSnapshot
  lastDecision: LastDecision | null
  sessions: SessionEntry[]
}
