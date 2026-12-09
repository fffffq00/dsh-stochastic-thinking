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
 * Default per-tier weights of the Stochastic mode: an EMPTY table.
 *
 * An empty table means "no opinion", and it is resolved per model: the tiers the
 * current route actually advertises are weighted equally (three tiers → 33.3%
 * each, four → 25% each). Writing fixed keys here would be wrong, because
 * adapters do not share a tier vocabulary (`none/medium/high`,
 * `none/low/high/max`, `minimal/low/high/max`, …): a model whose tiers were
 * absent from the table would get weight 0 for every tier.
 *
 * A non-empty table is a real configuration and is honored as written, including
 * an explicit `0` for a tier the user wants never to draw.
 */
export const DEFAULT_WEIGHTS: Readonly<EffortWeights> = Object.freeze({})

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
  /** The table named none of this model's tiers, so every tier was weighted equally. */
  even: boolean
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
  /** Where the effective profile came from. */
  source: ProfileSource
  lastEffort: TierId | null
  lastReason: DecisionReason | null
  lastRoll: number | null
  draws: number
}

/**
 * Where a resolved profile came from.
 *
 * `session` — this conversation customized it; `model` — the provider/model's
 * global default; `init` — neither exists, so the value is a preview computed
 * from the model's own tier list and the plugin's `weightInitMode` (never stored).
 */
export type ProfileSource = 'session' | 'model' | 'init'

/** The default cap on stored model records. */
export const DEFAULT_MAX_MODELS = 10
/** The default cap on conversation overrides per model. */
export const DEFAULT_MAX_SESSIONS_PER_MODEL = 100

/**
 * How a profile with no stored record is initialized, per model.
 *
 * Only two strategies exist on purpose: `equal` (the tiers the model advertises
 * split evenly) and `random`. A "reuse the last model's weights" strategy was
 * removed — it mapped one model's tier vocabulary onto another's, which is the
 * bug class this plugin keeps having to fix.
 */
export type WeightInitMode = 'equal' | 'random'

/** The stored settings of one model, for one conversation or globally. */
export interface ModelProfile {
  stochasticActive?: boolean
  weights?: EffortWeights
  firstTurnEffort?: TierId
  toolErrorEffort?: TierId
  /** When this record was last written or used; drives the size limits. */
  updatedAt?: number
}

/** One conversation's record under one model. */
export interface SessionModelEntry extends ModelProfile {}

/**
 * One model's node in the state document: its global default, its own recency,
 * and the per-conversation overrides created lazily under it.
 */
export interface ModelNode extends ModelProfile {
  /** When this model was last configured or used; the model cap reads it. */
  updatedAt?: number
  /** `sessionId → profile`. Absent/empty means no conversation customized it. */
  sessions: Record<string, SessionModelEntry>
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

/**
 * How often each tier was actually hit, for one model in one conversation.
 *
 * The breakdown is per model because the tier vocabularies differ: a `max` drawn
 * on one model means nothing on another, so a single merged histogram would
 * report tiers the current model cannot even offer.
 */
export interface ModelTierHits {
  /** `provider/model`. */
  modelKey: string
  /** Tier id → how many times a step ran at exactly that tier. */
  tiers: Record<string, number>
  /** Total draws for this model, which is the sum of `tiers` plus any unknown. */
  draws: number
}

/** The per-model hit breakdown of one conversation, most recently used first. */
export interface SessionTierHits {
  sessionId: string
  models: ModelTierHits[]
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
  /** `provider/model` of the route this payload describes; '' when none is known. */
  modelKey: string
  stochasticActive: boolean
  overridden: boolean
  /** Where the effective profile came from: this session, the model default, or a live preview. */
  source: ProfileSource
  weights: EffortWeights
  /** The plugin-wide tier weights, when the config still carries them. */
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
  /**
   * Which tier this conversation actually landed on, per model.
   *
   * Ordered most recently used first, so the badge's popover can show the current
   * model on top and stop there when the conversation only ever used one.
   */
  hits: SessionTierHits
}

/** The payload served on `GET /api/dsh-stochastic-thinking/stats`. */
export interface StatsPayload {
  enabled: boolean
  stats: StatsSnapshot
  lastDecision: LastDecision | null
  sessions: SessionEntry[]
}
