/**
 * Catalog and directory shapes the seat reads.
 *
 * These mirror the host's own model-selection contract
 * (`@deepseek-ai/dsh-client-ui-model-selection`):
 *   - `ModelDirectoryState` is what `ctx.modelDirectories.directoryFor(id).store`
 *     holds: `{ current, groups, status, pending, error, ... }`;
 *   - `ModelProviderGroup` is `{ id, name, models }`, `deepseek-account` being
 *     the account provider whose display name is localized by the owner;
 *   - `ModelCatalogModel.reasoning.efforts[]` are the effort ids this exact
 *     model advertises, least first.
 *
 * Every reader tolerates a partial snapshot, because the catalog streams in
 * after the composer has already painted.
 */

/** One reasoning effort as a catalog entry spells it. */
export interface CatalogEffort {
  id: string
  name: string
}

/** `ModelCatalogModel.reasoning`, narrowed. */
export interface CatalogReasoning {
  efforts: CatalogEffort[]
  defaultEffort?: string
}

/** One catalog model. */
export interface CatalogModel {
  id: string
  name: string
  reasoning?: CatalogReasoning
}

/** One provider's models. */
export interface ProviderGroup {
  id: string
  name: string
  models: CatalogModel[]
}

/** A complete provider/model/effort selection. */
export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

/** The per-session directory snapshot. */
export interface DirectoryState {
  current: ModelSelection | null
  groups: readonly ProviderGroup[]
  status?: string
  pending?: ModelSelection | null
  error?: string | null
}

/** The per-session directory the host owns. */
export interface ModelDirectory {
  store?: {
    getSnapshot?: () => DirectoryState | undefined
    subscribe?: (listener: () => void) => (() => void) | void
  }
  load?: () => Promise<unknown> | unknown
  select?: (selection: ModelSelection) => Promise<unknown> | unknown
}

/** An empty directory, used before the host answers. */
export const EMPTY_DIRECTORY: DirectoryState = Object.freeze({
  current: null,
  groups: Object.freeze([]) as readonly ProviderGroup[],
}) as DirectoryState

/** The account provider id whose display name the owner localizes. */
export const ACCOUNT_PROVIDER = 'deepseek-account'

/**
 * Display name of one model.
 *
 * A row must never render blank: `name` is the catalog's own display name and
 * `id` the fallback, exactly like the host's label slot.
 * @param model - the catalog entry.
 * @returns the text to print.
 */
export function modelNameOf(model: CatalogModel | undefined): string {
  const name = typeof model?.name === 'string' ? model.name.trim() : ''
  if (name !== '') return name
  return typeof model?.id === 'string' ? model.id.trim() : ''
}

/**
 * Normalize a catalog model's reasoning metadata.
 * @param model - the catalog entry.
 * @returns `{ efforts, defaultEffort }`, or undefined when it advertises none.
 */
export function reasoningOf(model: CatalogModel | undefined): CatalogReasoning | undefined {
  const reasoning = model?.reasoning
  if (reasoning === null || typeof reasoning !== 'object') return undefined
  const efforts = Array.isArray(reasoning.efforts)
    ? reasoning.efforts
      .filter((effort) => typeof effort?.id === 'string' && effort.id !== '')
      .map((effort) => ({ id: effort.id, name: effort.name !== '' ? effort.name : effort.id }))
    : []
  if (efforts.length === 0) return undefined
  return {
    efforts,
    ...(typeof reasoning.defaultEffort === 'string' ? { defaultEffort: reasoning.defaultEffort } : {}),
  }
}

/**
 * Find the model behind a selection.
 * @param state - the directory snapshot.
 * @param selection - the current selection.
 * @returns the catalog model, when both the group and the entry exist.
 */
export function modelOf(
  state: DirectoryState,
  selection: ModelSelection | null | undefined,
): { group: ProviderGroup; model: CatalogModel } | undefined {
  if (selection === null || selection === undefined) return undefined
  const group = (state.groups ?? []).find((entry) => entry.id === selection.provider)
  const model = (group?.models ?? []).find((entry) => entry.id === selection.model)
  return group === undefined || model === undefined ? undefined : { group, model }
}

/**
 * Display name of a provider group.
 * @param group - the provider group.
 * @param accountName - the localized name of the account provider.
 * @returns the heading text.
 */
export function providerNameOf(group: ProviderGroup, accountName: string): string {
  if (group.id === ACCOUNT_PROVIDER) return accountName
  const name = typeof group.name === 'string' ? group.name.trim() : ''
  return name !== '' ? name : group.id
}

/**
 * The selection that picking one model row submits.
 *
 * The effort follows the host's own rule: a same-route pick keeps the effort in
 * use, a cross-route pick takes the target model's provider default.
 * @param state - the directory snapshot.
 * @param group - the target provider.
 * @param model - the target model.
 * @returns the complete selection.
 */
export function selectionFor(
  state: DirectoryState,
  group: ProviderGroup,
  model: CatalogModel,
): ModelSelection {
  const sameRoute = state.current?.provider === group.id && state.current.model === model.id
  const reasoning = reasoningOf(model)
  const effort = sameRoute ? state.current?.reasoningEffort ?? reasoning?.defaultEffort : reasoning?.defaultEffort
  return {
    provider: group.id,
    model: model.id,
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
  }
}

/**
 * The selection that picking one fixed reasoning tier submits.
 *
 * Unlike {@link selectionFor}, the effort is explicit: the user just named the
 * tier, so neither the effort in use nor the provider default may override it.
 * @param group - the target provider.
 * @param model - the target model.
 * @param effort - the tier the user picked.
 * @returns the complete selection.
 */
export function selectionForEffort(
  group: ProviderGroup,
  model: CatalogModel,
  effort: string,
): ModelSelection {
  return { provider: group.id, model: model.id, reasoningEffort: effort }
}
