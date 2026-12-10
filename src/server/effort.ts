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
 *
 * The BROWSER reads the same adapter through `session/modelCatalog`
 * (`dsh-client-ui-model-selection/src/client/catalog.ts` → `buildModelCatalog` →
 * `llm.resolveModelInfo`), and the composer pane takes its tiers from there
 * (`dsh-client-ui-conversation` catalog → `src/client/seat/tiers.ts`). There is
 * no second data source to read: `modelDirectories` is a `platform: web` client
 * service the host cannot see.
 *
 * This module therefore keeps NO cache at all. The adapter's `resolveModel` is a
 * pure in-memory read of the current configuration (no IO, no network), so every
 * call can ask it directly. A cache was tried here and was the bug: the host
 * publishes no event when a user edits `reasoningEfforts` (pi-ai's
 * `registrationFacts` omits models and efforts, so it never re-registers), which
 * left a stale row advertising a tier the user had just deleted while the
 * browser — which repulls on `settings/document-updated` — already showed three.
 * Asking the adapter every time makes that disagreement impossible by
 * construction, with no refresh signal and no race window.
 */

import { SKIP_EFFORTS, type TierId } from '../shared/types.ts'

/** The part of the `llm` service this module reads. */
export interface LlmService {
  /** Where `reasoning` lives; `listModels` does not carry it. */
  resolveModelInfo?: (provider: string, model: string) => Promise<unknown> | unknown
}

/** Effort ids per provider/model route. */
export interface CapabilityTable {
  /**
   * The effort ids this exact route advertises, least first, read from the
   * adapter right now.
   *
   * `undefined` means the adapter could not answer (no service, unknown route,
   * or a failed call) and must never be turned into a guess; an EMPTY ARRAY
   * means the adapter really exposes no selectable effort.
   */
  offered(provider: string | undefined, model: string | undefined): Promise<TierId[] | undefined>
  /** Whether this route exposes at least one selectable effort. */
  supportsReasoning(provider: string | undefined, model: string | undefined): Promise<boolean>
}

/**
 * Effort ids a resolved model advertises, `{ id }` objects or plain strings.
 *
 * A row whose `efforts` is present but EMPTY answers `[]`, which is a real
 * "this route offers nothing selectable" rather than the `undefined` of "no
 * reasoning block at all".
 */
function effortsOf(resolved: unknown): TierId[] | undefined {
  const efforts = (resolved as { reasoning?: { efforts?: unknown } } | null)?.reasoning?.efforts
  if (!Array.isArray(efforts)) return undefined
  return efforts
    .map((effort: unknown) => (typeof effort === 'string' ? effort : (effort as { id?: unknown })?.id))
    .filter((id: unknown): id is TierId => typeof id === 'string' && id !== '')
}

/**
 * @param getLlm - resolves the `llm` service at call time (it may not exist yet).
 */
export function createCapabilityTable(getLlm: () => LlmService | undefined): CapabilityTable {
  const offered = async (
    provider: string | undefined,
    model: string | undefined,
  ): Promise<TierId[] | undefined> => {
    if (typeof provider !== 'string' || typeof model !== 'string') return undefined
    const llm = getLlm()
    if (llm?.resolveModelInfo === undefined) return undefined
    try {
      // The one source, asked fresh: the adapter answers from the configuration
      // in force at this instant.
      return effortsOf(await llm.resolveModelInfo(provider, model))
    } catch {
      // An adapter that cannot answer leaves the route unknown, which every
      // caller already treats as "do not touch the selection".
      return undefined
    }
  }

  return {
    offered,
    async supportsReasoning(provider, model) {
      const tiers = await offered(provider, model)
      return tiers !== undefined && tiers.length > 0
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
