/**
 * The thinking-mode pane: the model's fixed reasoning tiers plus `Stochastic`.
 *
 * Two kinds of row live here:
 *   - a fixed tier, which turns sampling OFF for the session and submits that
 *     exact `reasoningEffort` through the host's directory (the same call the
 *     shipped selector makes);
 *   - `Stochastic`, which turns the plugin's per-step sampling on for this
 *     session and expands into the second-level panel where every advertised
 *     tier gets a probability slider and the two forced-reason switches live.
 *
 * The tier list comes from {@link tierChoicesOf}: the catalog first, the host's
 * own `/state` payload second, so the pane is never `Stochastic` alone.
 */

import * as React from 'react'
import { stateStore } from '../api.ts'
import type { Translate } from '../display.ts'
import { useSessionState } from '../hooks.ts'
import { reasonLabel } from '../display.ts'
import { StochasticPanel } from './StochasticPanel.tsx'
import { tierChoicesOf, choiceOf } from './tiers.ts'
import { reasoningOf, selectionForEffort, type CatalogModel, type DirectoryState, type ModelSelection, type ProviderGroup } from './types.ts'

/** Props of the thinking pane. */
export interface EffortPaneProps {
  sessionId: string
  t: Translate
  state: DirectoryState
  /** The provider/model the rows belong to. */
  route: { group: ProviderGroup; model: CatalogModel } | undefined
  current: ModelSelection | null
  busy: boolean
  onChoose: (selection: ModelSelection) => void
}

/**
 * The fixed tiers, the Stochastic switch and its expandable panel.
 * @param props - session, directory snapshot, current route and callbacks.
 * @returns the pane.
 */
export function EffortPane(props: EffortPaneProps): React.ReactElement {
  const { sessionId, t, route, current, busy, onChoose } = props
  const [expanded, setExpanded] = React.useState(false)
  const entry = useSessionState(sessionId)
  const data = entry?.data ?? null
  const stochastic = data?.stochasticActive === true
  const reasoning = reasoningOf(route?.model)
  const choices = tierChoicesOf(t, reasoning, data)
  const effective = current?.reasoningEffort ?? reasoning?.defaultEffort
  const selected = choiceOf(choices, effective)

  /** Pin one fixed tier: sampling off, then the host's own selection call. */
  const chooseTier = (id: string): void => {
    setExpanded(false)
    if (route === undefined) return
    // The user named the tier, so it is submitted verbatim; turning sampling off
    // is what makes the drawn tier and the visible tier the same thing again.
    if (stochastic) void stateStore.patch(sessionId, { stochasticActive: false })
    onChoose(selectionForEffort(route.group, route.model, id))
  }

  const toggleStochastic = async (): Promise<void> => {
    const next = await stateStore.patch(sessionId, { stochasticActive: !stochastic })
    if (next === undefined) return
    // Selecting the mode opens its panel; leaving it closes the panel again.
    setExpanded(!stochastic)
  }

  return (
    <div className="dsh-st-seat-efforts" role="group" aria-label={t('seat.effort')}>
      {choices.map((choice) => {
        const isSelected = !stochastic && effective === choice.id
        return (
          <button
            key={choice.id}
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            className="dsh-st-seat-row"
            data-effort={choice.id}
            data-selected={isSelected ? 'true' : 'false'}
            disabled={busy}
            onClick={() => chooseTier(choice.id)}
          >
            <span className="dsh-st-seat-rownames">
              <span className="dsh-st-seat-modelname">{choice.name}</span>
            </span>
            <span className="dsh-st-seat-check" aria-hidden="true">{isSelected ? '\u2713' : ''}</span>
          </button>
        )
      })}

      {choices.length === 0 && !stochastic
        ? <div className="dsh-st-seat-empty" role="status">{t('st.unsupported')}</div>
        : null}

      <div className="dsh-st-seat-stochrow" data-selected={stochastic ? 'true' : 'false'}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={stochastic}
          className="dsh-st-seat-row"
          data-stochastic-thinking="mode-row"
          disabled={busy}
          onClick={() => void toggleStochastic()}
        >
          <span className="dsh-st-seat-rownames">
            <span aria-hidden="true">{'\u{1F3B2}'}</span>
            <span className="dsh-st-seat-modelname">{t('st.title')}</span>
          </span>
          <span className="dsh-st-seat-check" aria-hidden="true">{stochastic ? '\u2713' : ''}</span>
        </button>
        {stochastic ? (
          <button
            type="button"
            className="dsh-st-expand"
            aria-expanded={expanded}
            title={t('st.expand')}
            aria-label={t('st.expand')}
            onClick={() => setExpanded((value) => !value)}
          >
            {'\u2699'}
          </button>
        ) : null}
      </div>

      {stochastic && expanded
        ? (
          <StochasticPanel
            sessionId={sessionId}
            t={t}
            data={data}
            efforts={choices}
            fallbackLabel={data?.last ? reasonLabel(t, data.last.reason) : undefined}
            current={selected?.id}
          />
        )
        : null}
    </div>
  )
}
