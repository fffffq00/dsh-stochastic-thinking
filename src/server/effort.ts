/**
 * Model capabilities and effort resolution.
 *
 * The ONLY authoritative source of tiers is the adapter itself:
 * `llm.resolveModelInfo(provider, model).reasoning.efforts` is exactly the list a
 * user can pick from. `llm.listModels()` carries no reasoning metadata at all, so
 * reading it (as an earlier version did) always came back empty and silently fell
 * through to a hard-coded tier list — which is how the sampler ended up selecting
 * an effort the provider rejects:
 *
 *     provider "tianxun" model "deepseek-v4.1-flash-fastest"
 *     does not support reasoning effort "off"
 *
 * So: no invented tiers anywhere. A route whose capabilities are not known yet
 * yields `undefined`, and the controller then leaves the model selection untouched
 * instead of guessing — a step with no rewrite is correct, a step with an
 * unsupported effort is a failed turn.
 */

import { SKIP_EFFORTS, type TierId } from '../shared/types.ts'

/** The part of the `llm` service the table reads. */
export interface LlmService {
  listProviders?: () => ReadonlyArray<unknown>
  listModels?: (route: string) => Promise<ReadonlyArray<unknown>> | ReadonlyArray<unknown>
  /** Where `reasoning` lives; `listModels` does not carry it. */
  resolveModelInfo?: (provider: string, model: string) => Promise<unknown> | unknown
}

/** Effort ids per provider/model route. */
export interface CapabilityTable {
  /** Prime the table from the `llm` service; resolves when done. */
  refresh(): Promise<void>
  /**
   * The effort ids this exact route advertises, least first.
   *
   * `undefined` means "not known yet" and must never be turned into a guess; an
   * EMPTY ARRAY means the adapter really exposes no selectable effort.
   */
  offered(provider: string | undefined, model: string | undefined): TierId[] | undefined
  /**
   * Resolve one exact route and return what it advertises.
   *
   * `offered()` is synchronous and only answers from the cache, which is why a
   * brand-new model (never listed, never sampled) has no entry yet. This awaits
   * the adapter so a model switch can be taken over on the spot instead of
   * leaving the host's default tier in place.
   * @param provider - provider route.
   * @param model - provider-owned model id.
   * @returns the advertised tiers, or `undefined` when the adapter cannot answer.
   */
  resolve(provider: string | undefined, model: string | undefined): Promise<TierId[] | undefined>
  /** @returns true once at least one route was resolved. */
  primed(): boolean
}

/**
 * Key one provider/model pair in the capability cache.
 * @param provider - provider route.
 * @param model - provider-owned model id.
 * @returns a stable cache key.
 */
export function capabilityKey(provider: string | undefined, model: string | undefined): string {
  return `${provider}\u0000${model}`
}

/** Effort ids a resolved model advertises, `{ id }` objects or plain strings. */
function effortsOf(resolved: unknown): TierId[] | undefined {
  const efforts = (resolved as { reasoning?: { efforts?: unknown } } | null)?.reasoning?.efforts
  if (!Array.isArray(efforts)) return undefined
  return efforts
    .map((effort: unknown) => (typeof effort === 'string' ? effort : (effort as { id?: unknown })?.id))
    .filter((id: unknown): id is TierId => typeof id === 'string' && id !== '')
}

/**
 * Build a capability table.
 * @param getLlm - resolves the `llm` service at call time (it may not exist yet).
 * @returns the table, primed lazily through `refresh()`.
 */
export function createCapabilityTable(getLlm: () => LlmService | undefined): CapabilityTable {
  /** Route key -> the efforts its adapter advertises (possibly an empty list). */
  const capabilities = new Map<string, TierId[]>()
  /** Routes currently being resolved, so one route is never resolved twice at once. */
  const resolving = new Set<string>()
  /** Providers that answered `listModels`; used only to know the table is warm. */
  const listedRoutes = new Set<string>()
  let inflight: Promise<void> | undefined

  const refresh = async (): Promise<void> => {
    const llm = getLlm()
    if (llm?.listProviders === undefined || llm.listModels === undefined) return
    if (inflight !== undefined) {
      await inflight
      return
    }
    inflight = (async () => {
      try {
        for (const provider of [...(llm.listProviders?.() ?? [])] as ReadonlyArray<unknown>) {
          const route: string = (provider as { id?: string; name?: string })?.id
            ?? (provider as { name?: string })?.name
            ?? String(provider as unknown)
          try {
            const models = await llm.listModels?.(route)
            // Only a provider that actually answered marks its route as listed.
            listedRoutes.add(route)
            await Promise.all((models ?? []).map(async (entry) => {
              const id = (entry as { id?: string })?.id
              if (typeof id !== 'string' || id === '') return
              try {
                // An adapter that cannot resolve a route stays UNKNOWN: no entry
                // is written, so a decision for it rewrites nothing.
                const resolved = await llm.resolveModelInfo?.(route, id)
                capabilities.set(capabilityKey(route, id), effortsOf(resolved) ?? [])
              } catch {
                capabilities.delete(capabilityKey(route, id))
              }
            }))
          } catch {
            // A provider that cannot be listed simply stays unknown.
          }
        }
      } finally {
        inflight = undefined
      }
    })()
    await inflight
  }

  const offered = (provider: string | undefined, model: string | undefined): TierId[] | undefined => {
    const key = capabilityKey(provider, model)
    const known = capabilities.get(key)
    if (known !== undefined) return known
    // `listModels` is a catalog convenience, not the source of truth: resolve the
    // exact route the step is about to run, which is what the adapter answers for.
    if (llmResolves() && resolving.has(key) === false) void resolveRoute(provider, model)
    return undefined
  }

  /** Whether the `llm` service can answer for an exact route. */
  const llmResolves = (): boolean => typeof getLlm()?.resolveModelInfo === 'function'

  /** Resolve one exact route and cache the answer (an empty list included). */
  async function resolveRoute(provider: string | undefined, model: string | undefined): Promise<TierId[] | undefined> {
    if (typeof provider !== 'string' || typeof model !== 'string') return undefined
    const key = capabilityKey(provider, model)
    const llm = getLlm()
    if (llm?.resolveModelInfo === undefined) return undefined
    resolving.add(key)
    try {
      const resolved = await llm.resolveModelInfo(provider, model)
      const efforts = effortsOf(resolved)
      if (efforts !== undefined) capabilities.set(key, efforts)
      return efforts
    } catch {
      // An adapter that cannot resolve this route leaves it UNKNOWN.
      return undefined
    } finally {
      resolving.delete(key)
    }
  }

  return {
    refresh,
    offered,
    async resolve(provider, model) {
      const key = capabilityKey(provider, model)
      const known = capabilities.get(key)
      if (known !== undefined) return known
      return resolveRoute(provider, model)
    },
    primed: () => capabilities.size > 0 || listedRoutes.size > 0,
  }
}

/**
 * Whether an effort id counts as "thinking is off" for the DeepSeek extension.
 * @param effort - an effort id.
 * @returns true for `off`/`none`/`minimal`/`disabled`.
 */
export function isThinkingOff(effort: unknown): boolean {
  return typeof effort === 'string' && SKIP_EFFORTS.includes(effort)
}

/**
 * Pick the effort id to select for one step, honoring what the model offers.
 *
 * Every branch returns either a tier from `offered` or `undefined`, so this can
 * never hand the provider an effort it does not advertise.
 *
 * A step that should think takes its requested tier when advertised, else the
 * nearest heavier-or-equal advertised tier, else the greatest advertised tier
 * that actually reasons. A step that should not think takes the model's own
 * least tier (the list is ordered least first).
 * @param wanted - the tier the decision asked for, or undefined for "no reasoning".
 * @param offered - effort ids the current model advertises.
 * @returns the effort id to select, or `undefined` to leave the selection untouched.
 */
export function resolveEffort(
  wanted: TierId | undefined,
  offered: ReadonlyArray<TierId> | undefined,
): TierId | undefined {
  if (offered === undefined || offered.length === 0) return undefined
  if (wanted === undefined) {
    for (const candidate of SKIP_EFFORTS) {
      if (offered.includes(candidate)) return candidate
    }
    return offered[0]
  }
  if (offered.includes(wanted)) return wanted
  // The advertised list is ordered least first, so the first reasoning tier
  // ranked at or above the requested one is the closest thing on offer.
  const wantedRank = reasoningRank(wanted)
  const candidates = offered.filter(tier => !SKIP_EFFORTS.includes(tier))
  const above = candidates.find(tier => reasoningRank(tier) >= wantedRank)
  if (above !== undefined) return above
  return candidates[candidates.length - 1] ?? undefined
}

/** Relative rank of a reasoning tier name; unknown names sort lowest. */
function reasoningRank(tier: TierId): number {
  return ['low', 'medium', 'high', 'xhigh', 'max', 'highest'].indexOf(tier)
}

/**
 * Keep the DeepSeek `thinking` extension in step with a request's effort.
 *
 * pi-ai derives both wire fields from the single `reasoningEffort` id, so the
 * effort selected for a step is already authoritative. This seam only mirrors it
 * onto a `thinking: { type }` field when the request carries one.
 * @param options - a `GenerateOptions` request.
 * @returns the effort the request carries, or undefined when it was left alone.
 */
export function syncThinkingExtension(options: unknown): string | undefined {
  if (options === null || typeof options !== 'object') return undefined
  // A frozen request (the loop builds those) and a stream are left untouched.
  if (Object.isFrozen(options)) return undefined
  if (typeof (options as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') return undefined
  const request = options as { reasoningEffort?: unknown; thinking?: unknown }
  const effort = request.reasoningEffort
  if (typeof effort !== 'string') return undefined
  try {
    // Only a request that already speaks the extension is mirrored; inventing
    // the field would change the wire shape of adapters that do not use it.
    if ('thinking' in request) request.thinking = { type: isThinkingOff(effort) ? 'disabled' : 'enabled' }
  } catch {
    return undefined
  }
  return effort
}
