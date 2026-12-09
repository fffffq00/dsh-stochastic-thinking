/**
 * Catalog and directory shapes the seat reads, mirroring the host's own
 * model-selection contract. Every reader tolerates a partial snapshot, because
 * the catalog streams in after the composer has already painted.
 */

/** The catalog vocabulary lives in `../catalog.ts`; re-exported for this import path. */
import { reasoningOf, type CatalogModel } from '../catalog.ts'

export { modelNameOf, reasoningOf } from '../catalog.ts'
export type { CatalogEffort, CatalogReasoning, CatalogModel } from '../catalog.ts'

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

export function modelOf(
  state: DirectoryState,
  selection: ModelSelection | null | undefined,
): { group: ProviderGroup; model: CatalogModel } | undefined {
  if (selection === null || selection === undefined) return undefined
  const group = (state.groups ?? []).find((entry) => entry.id === selection.provider)
  const model = (group?.models ?? []).find((entry) => entry.id === selection.model)
  return group === undefined || model === undefined ? undefined : { group, model }
}

export function providerNameOf(group: ProviderGroup, accountName: string): string {
  if (group.id === ACCOUNT_PROVIDER) return accountName
  const name = typeof group.name === 'string' ? group.name.trim() : ''
  return name !== '' ? name : group.id
}

/**
 * The effort follows the host's own rule: a same-route pick keeps the effort in
 * use, a cross-route pick takes the target model's provider default.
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
 * Unlike {@link selectionFor}, the effort is explicit: the user just named the
 * tier, so neither the effort in use nor the provider default may override it.
 */
export function selectionForEffort(
  group: ProviderGroup,
  model: CatalogModel,
  effort: string,
): ModelSelection {
  return { provider: group.id, model: model.id, reasoningEffort: effort }
}
