/**
 * The one catalog vocabulary of the browser half, shared by `display.ts` and the
 * seat. This module is a leaf: it imports nothing from `src/client/`, which is
 * what keeps `display.ts` and `seat/types.ts` from importing each other.
 *
 * Two readers, two widths: {@link CatalogModel} is the strict directory row
 * (`id` and `name` always present), while {@link CatalogEntry} tolerates a
 * partial row because the composer's `model` prop and a streaming catalog may
 * omit either — and the catalog streams in after the composer has painted.
 */

import type { TierId } from '../shared/types.ts'

export interface CatalogEffort {
  id: TierId
  name: string
}

export interface CatalogReasoning {
  efforts: CatalogEffort[]
  defaultEffort?: TierId
}

/** A complete directory row. */
export interface CatalogModel {
  id: string
  name: string
  reasoning?: CatalogReasoning
}

/** A lenient row: `id` and `name` optional. */
export interface CatalogEntry {
  id?: string
  name?: string
  reasoning?: { efforts?: ReadonlyArray<{ id?: string; name?: string }>; defaultEffort?: string }
}

/** `name`, falling back to `id`, so a row never renders blank while the catalog loads. */
export function modelNameOf(model: CatalogEntry | undefined): string {
  const name = typeof model?.name === 'string' ? model.name.trim() : ''
  if (name !== '') return name
  return typeof model?.id === 'string' ? model.id.trim() : ''
}

/**
 * Reasoning metadata with the effort rows narrowed: every effort carries an `id`
 * and a `name`, so the seat may read the result directly. `undefined` when the
 * model advertises no effort.
 */
export function reasoningOf(model: CatalogEntry | undefined): CatalogReasoning | undefined {
  const reasoning = model?.reasoning
  if (reasoning === null || typeof reasoning !== 'object') return undefined
  const efforts = Array.isArray(reasoning.efforts)
    ? reasoning.efforts
      .filter((effort): effort is { id: string; name?: string } => typeof effort?.id === 'string' && effort.id !== '')
      .map((effort) => ({
        id: effort.id,
        name: typeof effort.name === 'string' && effort.name !== '' ? effort.name : effort.id,
      }))
    : []
  if (efforts.length === 0) return undefined
  return {
    efforts,
    ...(typeof reasoning.defaultEffort === 'string' ? { defaultEffort: reasoning.defaultEffort } : {}),
  }
}

/** Alias of {@link reasoningOf}, kept because the display half has always spelled it this way. */
export const modelReasoningOf = reasoningOf
