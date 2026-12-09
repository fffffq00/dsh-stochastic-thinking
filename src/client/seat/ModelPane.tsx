/**
 * The model pane: every provider group and its models.
 *
 * This is the drilled list of the seat's root menu. Provider headings are
 * printed verbatim (`DeepSeek 账号` localized by the owner, `tianxun` as the
 * catalog spells it) and every row prints the model's own name — a row must
 * never render blank.
 *
 * The empty state distinguishes the two reasons the list can be empty: the
 * catalog is still loading, or its load failed. Printing "loading" forever for a
 * failed load is what made the seat look stuck at 「正在读取模型目录」.
 */

import * as React from 'react'
import type { Translate } from '../display.ts'
import { modelNameOf, providerNameOf, reasoningOf, selectionFor, type DirectoryState, type ModelSelection, type ProviderGroup } from './types.ts'

/** Props of the model list. */
export interface ModelPaneProps {
  state: DirectoryState
  t: Translate
  /** Name the owner uses for the account provider. */
  accountName: string
  /** The selection in use, highlighted with a check. */
  current: ModelSelection | null
  /** Selection is refused while a submit is in flight. */
  busy: boolean
  onChoose: (selection: ModelSelection) => void
}

/** Whether a snapshot says its load is still in flight. */
export function isLoading(state: DirectoryState): boolean {
  return state.status === 'loading' || state.status === 'idle' || state.status === undefined
}

/**
 * The provider-grouped model list.
 * @param props - directory snapshot, translate and the choose callback.
 * @returns the list.
 */
export function ModelPane(props: ModelPaneProps): React.ReactElement {
  const { state, t, accountName, current, busy, onChoose } = props
  const groups = state.groups ?? []
  if (groups.length === 0) {
    const failed = state.error !== null && state.error !== undefined
    return (
      <div className="dsh-st-seat-empty" role="status" data-status={state.status ?? 'idle'}>
        {failed
          ? `${t('seat.loadError')}: ${state.error}`
          : isLoading(state) ? t('seat.loading') : t('seat.loadEmpty')}
      </div>
    )
  }
  return (
    <div className="dsh-st-seat-list" role="group" aria-label={t('seat.models')}>
      {groups.map((group) => (
        <ModelGroup
          key={group.id}
          group={group}
          heading={providerNameOf(group, accountName)}
          state={state}
          current={current}
          busy={busy}
          onChoose={onChoose}
        />
      ))}
    </div>
  )
}

/** One provider heading plus its rows. */
function ModelGroup(props: {
  group: ProviderGroup
  heading: string
  state: DirectoryState
  current: ModelSelection | null
  busy: boolean
  onChoose: (selection: ModelSelection) => void
}): React.ReactElement {
  const { group, heading, state, current, busy, onChoose } = props
  return (
    <div className="dsh-st-seat-group" data-provider-id={group.id}>
      <div className="dsh-st-seat-groupname" data-stochastic-thinking="group">
        {heading}
      </div>
      {(group.models ?? []).map((model) => {
        const selected = current?.provider === group.id && current.model === model.id
        const reasoning = reasoningOf(model)
        return (
          <button
            key={`${group.id}/${model.id}`}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            className="dsh-st-seat-row"
            data-selected={selected ? 'true' : 'false'}
            data-model-id={model.id}
            disabled={busy}
            title={model.id}
            onClick={() => onChoose(selectionFor(state, group, model))}
          >
            <span className="dsh-st-seat-rownames">
              <span className="dsh-st-seat-modelname">{modelNameOf(model)}</span>
              {reasoning === undefined ? null : (
                <span className="dsh-st-seat-modelmeta">{reasoning.efforts.map((effort) => effort.name).join(' / ')}</span>
              )}
            </span>
            <span className="dsh-st-seat-check" aria-hidden="true">{selected ? '\u2713' : ''}</span>
          </button>
        )
      })}
    </div>
  )
}
