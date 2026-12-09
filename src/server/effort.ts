/**
 * The ONLY authoritative source of tiers is the adapter:
 * `llm.resolveModelInfo(provider, model).reasoning.efforts`. `llm.listModels()`
 * carries no reasoning metadata, so reading it (as an earlier version did) came
 * back empty and silently fell through to a hard-coded tier list — which is how
 * the sampler ended up selecting an effort the provider rejects:
 *
 *     provider "tianxun" model "deepseek-v4.1-flash-fastest"
 *     does not support reasoning effort "off"
 *
 * So: no invented tiers. An unresolved route yields `undefined` and the
 * controller leaves the selection untouched — a step with no rewrite is correct,
 * a step with an unsupported effort is a failed turn.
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
  refresh(): Promise<void>
  /**
   * The effort ids this exact route advertises, least first. `undefined` means
   * "not known yet" and must never be turned into a guess; an EMPTY ARRAY means
   * the adapter really exposes no selectable effort.
   */
  offered(provider: string | undefined, model: string | undefined): TierId[] | undefined
  /**
   * Awaits the adapter for one exact route, which `offered()` cannot do: it is
   * synchronous and cache-only, so a brand-new model has no entry yet.
   */
  resolve(provider: string | undefined, model: string | undefined): Promise<TierId[] | undefined>
}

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

/** @param getLlm - resolves the `llm` service at call time (it may not exist yet). */
export function createCapabilityTable(getLlm: () => LlmService | undefined): CapabilityTable {
  /** Route key -> advertised efforts (possibly an empty list). */
  const capabilities = new Map<string, TierId[]>()
  /** Routes being resolved, so one route is never resolved twice at once. */
  const resolving = new Set<string>()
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
            await Promise.all((models ?? []).map(async (entry) => {
              const id = (entry as { id?: string })?.id
              if (typeof id !== 'string' || id === '') return
              try {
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

  const llmResolves = (): boolean => typeof getLlm()?.resolveModelInfo === 'function'

  /** Cache the answer for one exact route (an empty list included). */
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
  }
}

export function isThinkingOff(effort: unknown): boolean {
  return typeof effort === 'string' && SKIP_EFFORTS.includes(effort)
}

/**
 * Every branch returns either a tier from `offered` or `undefined`, so this can
 * never hand the provider an effort it does not advertise.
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

function reasoningRank(tier: TierId): number {
  return ['low', 'medium', 'high', 'xhigh', 'max', 'highest'].indexOf(tier)
}

/**
 * Mirror a request's effort onto the DeepSeek `thinking` extension: pi-ai derives
 * both wire fields from the single `reasoningEffort` id, so that id is already
 * authoritative and this seam only mirrors it when the request carries the field.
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
