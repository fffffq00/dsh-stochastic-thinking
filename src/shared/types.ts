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
 * the model selection was left exactly as the user had it. `pity` is a forced
 * draw that broke a long run of one tier, not a weighted sample.
 */
export type DecisionReason = 'sample' | 'first-step' | 'tool-error' | 'pity' | 'unsupported'

/**
 * "After A has run for X steps in a row, force one step at B."
 *
 * Neither tier is ever spelled out here. Adapters do not share a tier
 * vocabulary (`none/low/high/max` vs `minimal/low/high/max` vs
 * `off/none/minimal/...`), so a stored name would mean nothing on the next
 * model. An empty string means "not chosen yet": the runtime resolves it
 * against the tiers the current model actually advertises, exactly like the
 * first-step and tool-error tiers already do.
 *
 * The streak lives in memory only: it describes the conversation's current run,
 * not a preference, so it is never written to the state file or the session log.
 */
export interface PityRule {
  enabled: boolean
  /** The tier whose streak is watched; '' resolves to the model's first tier. */
  fromEffort: TierId
  /** How many consecutive steps at `fromEffort` trigger the forced step. */
  maxStreak: number
  /** The tier forced once the streak is reached; '' resolves the same way. */
  toEffort: TierId
}

export const DEFAULT_PITY: Readonly<PityRule> = Object.freeze({
  enabled: false,
  fromEffort: '',
  maxStreak: 3,
  toEffort: '',
})

/** The streak lengths the settings panel offers; any integer in range is accepted. */
export const PITY_STREAK_CHOICES: ReadonlyArray<number> = Object.freeze([2, 3, 4, 5, 6, 8, 10])

export const PITY_MIN_STREAK = 1
export const PITY_MAX_STREAK = 20

/** A whole number of steps within the accepted range, or `fallback`. */
export function normalizePity(raw: unknown): PityRule {
  const source = (raw ?? {}) as Partial<Record<keyof PityRule, unknown>>
  // An absent or unusable tier stays EMPTY rather than becoming a default name:
  // only the live model can say which tier that would be.
  const tier = (value: unknown): TierId => (typeof value === 'string' ? value : '')
  const streak = Number(source.maxStreak)
  return {
    enabled: source.enabled === true,
    fromEffort: tier(source.fromEffort),
    maxStreak: Number.isInteger(streak) && streak >= PITY_MIN_STREAK && streak <= PITY_MAX_STREAK
      ? streak
      : DEFAULT_PITY.maxStreak,
    toEffort: tier(source.toEffort),
  }
}

/**
 * The one invariant a saved profile must satisfy before it can drive a step:
 * its tier SET equals the model's advertised tier SET — same size, every
 * advertised tier present, no extra or missing names. Plus every explicitly
 * named control tier must belong to that set.
 *
 * This is the ONLY consistency check in the plugin. The server blocks a draw
 * on it and the client refuses to divide by a stale weight table on it, so the
 * two can never disagree about whether a configuration is usable. Comparing
 * SETS (not sums, not "at least one live weight") is what catches the nasty
 * case where a tier was REMOVED from the model: the leftover weight would
 * still be counted in a percentage denominator and skew every visible share.
 */
export interface ConfigShape {
  weights: EffortWeights
  firstTurnEffort?: TierId
  toolErrorEffort?: TierId
  pity: PityRule
}

export function isConfigConsistent(config: ConfigShape, offered: ReadonlyArray<TierId>): boolean {
  const keys = new Set(Object.keys(config.weights))
  const live = new Set(offered)
  if (keys.size !== live.size) return false
  for (const tier of offered) {
    if (!keys.has(tier)) return false
  }
  const known = (tier: TierId | undefined): boolean => tier === undefined || tier === '' || live.has(tier)
  if (!known(config.firstTurnEffort) || !known(config.toolErrorEffort)) return false
  if (config.pity.enabled && (!known(config.pity.fromEffort) || !known(config.pity.toEffort))) return false
  return true
}

/**
 * Which end of the model's tier list a stale or absent tier falls back to.
 *
 * The direction is a REQUIRED argument, never a default: the guard's two ends
 * deliberately fall back to opposite ends of the list (watch the lowest tier,
 * escalate to the highest), and a silently defaulted direction is how both ends
 * end up on the same tier and the rule becomes a no-op.
 */
export type TierFallback = 'lowest' | 'highest'

/**
 * Resolve one stored tier id against the tiers the live model advertises.
 *
 * A stored name is only meaningful on the model it was chosen for: adapters do
 * not share a vocabulary, and a record can outlive the tier it names. A name the
 * model still offers is used verbatim; an empty or unknown one falls back to the
 * model's own list, so no unsupported tier is ever handed to the host.
 * `undefined` means the model advertises nothing and the caller must skip.
 *
 * Shared by the sampler (which acts on the value) and the panel and payload
 * (which show the value that will actually be used), so they cannot disagree.
 */
export function resolveOfferedTier(
  configured: TierId | undefined,
  offered: ReadonlyArray<TierId>,
  fallback: TierFallback,
): TierId | undefined {
  if (offered.length === 0) return undefined
  if (typeof configured === 'string' && offered.includes(configured)) return configured
  return fallback === 'lowest' ? offered[0] : offered[offered.length - 1]
}

/**
 * The three controls that ask for MORE thinking all fall back to the model's
 * strong end (the last tier it advertises), and the guard's watch point falls
 * back to its cheap end. That asymmetry is the contract, not an accident: a
 * "think on the first step" rule that resolved to the cheapest tier would
 * silently do the opposite of what it is for.
 */
export function resolveFirstTurnEffort(configured: TierId, offered: ReadonlyArray<TierId>): TierId | undefined {
  return resolveOfferedTier(configured, offered, 'highest')
}

export function resolveToolErrorEffort(configured: TierId, offered: ReadonlyArray<TierId>): TierId | undefined {
  return resolveOfferedTier(configured, offered, 'highest')
}

/** The tier the guard watches: the low end, because a long cheap run is what it breaks. */
export function resolvePityFrom(configured: TierId, offered: ReadonlyArray<TierId>): TierId | undefined {
  return resolveOfferedTier(configured, offered, 'lowest')
}

/** The tier the guard escalates to: the high end, or it would force what already ran. */
export function resolvePityTo(configured: TierId, offered: ReadonlyArray<TierId>): TierId | undefined {
  return resolveOfferedTier(configured, offered, 'highest')
}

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
  pity: PityRule
}

/** The draw a conversation last made, as the badge and the dock print it. */
export interface LastDraw {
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
  pity: PityRule
  /** The session holds an explicit override instead of the config defaults. */
  overridden: boolean
  source: ProfileSource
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
  /** The consecutive-run guard; absent in a file written before it existed. */
  pity?: PityRule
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
  pity: PityRule
  model: string | null
  provider: string | null
  reasoningEffort: string | null
  offered: TierId[]
  fallback: boolean
  tiers: TierRow[]
  /** The draw this conversation last made; null when it has not drawn yet. */
  last: LastDraw | null
  stats: StatsSnapshot
  lastDecision: LastDecision | null
}

export interface StatsPayload {
  enabled: boolean
  stats: StatsSnapshot
  lastDecision: LastDecision | null
  sessions: SessionEntry[]
}
