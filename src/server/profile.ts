/**
 * Profile resolution: which stored profile a (conversation, model) pair sees, and
 * what a model with nothing stored starts from.
 *
 * Pure functions over plain data — no I/O, no clock, no store — so the read order
 * can be tested on its own and the store stays a thin holder of the model nodes.
 */

import { normalizeWeights } from '../shared/math.ts'
import type {
  EffortWeights,
  ModelNode,
  ProfileSource,
  TierId,
  WeightInitMode,
} from '../shared/types.ts'

/** Whether a value is a usable tier id. */
export function isTier(value: unknown): value is TierId {
  return typeof value === 'string' && value !== ''
}

/** The `provider/model` key of a selection; '' when either half is missing. */
export function modelKeyOf(provider: string | undefined, model: string | undefined): string {
  if (!isTier(provider) || !isTier(model)) return ''
  return `${provider}/${model}`
}

/** The plugin-wide defaults a model profile falls back to. */
export interface StoreDefaults {
  stochasticActive?: boolean
  weights?: EffortWeights
  /** The tier a first step of a human message runs at. */
  firstTurnEffort?: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort?: TierId
  /** How a model with no stored profile is initialized. */
  weightInitMode?: WeightInitMode
}

/** What a resolution may consult. */
export interface ResolveContext {
  /** Tiers the model advertises, least first; empty when unknown. */
  offered?: ReadonlyArray<TierId>
  /** A uniform [0,1) source, for `weightInitMode: 'random'`. Injectable for tests. */
  random?: () => number
}

/** The resolved view of one (session, model) pair. */
export interface ResolvedProfile {
  stochasticActive: boolean
  weights: EffortWeights
  firstTurnEffort: TierId
  toolErrorEffort: TierId
  source: ProfileSource
}

/**
 * The weight table a model with no stored profile starts from.
 *
 * `equal` — an empty table, which the sampler resolves as "every advertised tier
 * the same share"; `random` — a table over the advertised tiers with independent
 * weights, so a model's first conversation is not biased toward one tier.
 * @param defaults - the plugin defaults.
 * @param context - advertised tiers and a random source.
 * @returns the initial table.
 */
export function initWeights(defaults: Required<StoreDefaults>, context: ResolveContext): EffortWeights {
  const offered = (context.offered ?? []).filter((tier): tier is TierId => isTier(tier))
  if (defaults.weightInitMode !== 'random') return {}
  if (offered.length === 0) return {}
  const random = context.random ?? Math.random
  return Object.fromEntries(offered.map((tier) => [tier, 0.5 + random()]))
}

/**
 * Resolve one stored profile into an effective one, falling through the layers.
 *
 * A stored profile is the user's decision and is honored as written; only the
 * plugin defaults may be replaced by the dynamic initialization, which is never
 * stored — that is what lets an untouched conversation keep following the model
 * default as it changes.
 * @param layers - the model node, this conversation's record, and the
 *   conversation's own sampling flag (which outlives any single model record).
 * @param defaults - the plugin defaults, read only when both layers are absent.
 * @param context - advertised tiers and a random source.
 * @returns the effective profile and where it came from.
 */
export function resolveProfile(
  layers: { node?: ModelNode; sessionId?: string; stochasticActive?: boolean },
  defaults: Required<StoreDefaults>,
  context: ResolveContext = {},
): ResolvedProfile {
  const node = layers.node
  const sessionStochastic = layers.stochasticActive
  const session = node !== undefined && layers.sessionId !== undefined
    ? node.sessions[layers.sessionId]
    : undefined
  const source: ProfileSource = session !== undefined ? 'session' : node !== undefined ? 'model' : 'init'
  const from = session ?? node
  const storedWeights = from?.weights
  return {
    // A conversation that is sampling keeps sampling when the model changes: the
    // mode is a property of the CONVERSATION, not of one model's stored record.
    // Without this, switching models silently dropped the user back to manual
    // tiers and the new model's entry only appeared after they re-enabled it.
    stochasticActive: source === 'init'
      ? sessionStochastic ?? defaults.stochasticActive
      : typeof from?.stochasticActive === 'boolean' ? from.stochasticActive : sessionStochastic ?? false,
    weights: storedWeights === undefined
      ? source === 'init' ? initWeights(defaults, context) : { ...defaults.weights }
      : normalizeWeights(storedWeights),
    firstTurnEffort: isTier(from?.firstTurnEffort) ? from.firstTurnEffort : defaults.firstTurnEffort,
    toolErrorEffort: isTier(from?.toolErrorEffort) ? from.toolErrorEffort : defaults.toolErrorEffort,
    source,
  }
}
