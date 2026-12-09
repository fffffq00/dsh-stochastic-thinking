/**
 * The second-level Stochastic panel inside the model menu.
 *
 * One slider per reasoning tier the current model advertises, each showing the
 * host's normalized percentage once it has answered, plus the two forced-reason
 * switches and a restore button. Weights are written through the plugin's own
 * state endpoint (the host is the single source of truth), so the settings card
 * and the composer badge render the same numbers.
 *
 * The tier list is handed in by the pane (catalog first, host payload second);
 * the panel never derives it again, because a second derivation is how the
 * slider set and the row set drift apart.
 */

import * as React from 'react'
import { stateStore } from '../api.ts'
import { percentLabel, type Translate } from '../display.ts'
import { effectiveWeights, normalizeWeightsOver } from '../../shared/math.ts'
import type { StatePayload } from '../../shared/types.ts'
import type { TierChoice } from './tiers.ts'

/** Props of the panel. */
export interface StochasticPanelProps {
  sessionId: string
  t: Translate
  /** Last payload of the session's state endpoint. */
  data: StatePayload | null
  /** Tiers this model advertises, least first. */
  efforts: readonly TierChoice[]
  /** Why the last step drew what it drew, when known. */
  fallbackLabel?: string
  /** The fixed tier currently in use, highlighted in the slider rows. */
  current?: string
}

/**
 * Sliders, switches and the restore button.
 * @param props - session, translate, payload and the advertised tiers.
 * @returns the panel.
 */
export function StochasticPanel(props: StochasticPanelProps): React.ReactElement {
  const { sessionId, t, data, efforts, fallbackLabel, current } = props
  // A session with no table of its own follows the configured defaults; both may
  // be empty, which means "split equally over whatever this model advertises".
  const weights = effectiveWeights(data?.weights, data?.defaultWeights)
  const ids = efforts.map((effort) => effort.id)
  const normalized = normalizeWeightsOver(weights, ids)
  const labels = Object.fromEntries(efforts.map((effort) => [effort.id, effort.name]))
  // The host's own percentages win once it has answered for this session.
  const hosted = new Map((data?.tiers ?? []).map((row) => [row.tier, row.percent]))
  const rows = normalized.entries.map((entry) => ({
    tier: entry.tier,
    label: labels[entry.tier] ?? entry.tier,
    weight: entry.weight,
    percent: hosted.get(entry.tier) ?? Math.round(entry.probability * 1000) / 10,
  }))
  /**
   * Write the whole tier list on every drag.
   *
   * Sending one key would leave the other tiers of a never-configured session
   * unweighted; sending all of them makes the table this model's complete
   * vocabulary, so the drag means exactly what the sliders show. The slider is a
   * share (0..1), which is a fine weight — only ratios matter.
   */
  const writeWeights = (tier: string, share: number): void => {
    const next: Record<string, number> = {}
    for (const row of rows) next[row.tier] = row.tier === tier ? share : row.weight
    void stateStore.patch(sessionId, { weights: next })
  }
  const last = data?.last
  const lastText = last === undefined || last === null
    ? t('st.noDraw')
    : `${last.effort ?? '?'}${fallbackLabel === undefined ? '' : ` \u00B7 ${fallbackLabel}`}`
  // The two forced steps each pick a tier, and the only tiers on offer are the
  // ones this model advertises — the same list the sliders above use.
  const firstTurn = data?.firstTurnEffort ?? efforts[efforts.length - 1]?.id ?? ''
  const toolError = data?.toolErrorEffort ?? efforts[efforts.length - 1]?.id ?? ''

  return (
    <div className="dsh-st-seat-panel" data-stochastic-thinking="panel">
      <div className="dsh-st-seat-paneltitle">{t('st.normalized')}</div>
      <div className="dsh-st-seat-rows">
        {rows.length === 0
          ? <div className="dsh-st-seat-empty">{t('st.unsupported')}</div>
          : rows.map((row) => (
            <div
              className="dsh-st-rowline"
              key={row.tier}
              data-tier={row.tier}
              data-active={data?.last?.effort === row.tier ? 'true' : 'false'}
              data-current={current === row.tier ? 'true' : 'false'}
            >
              <span className="dsh-st-tiername">{row.label}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={Number(row.weight) || 0}
                aria-label={`${row.label} weight`}
                onChange={(event) => writeWeights(row.tier, Number(event.target.value))}
              />
              <span className="dsh-st-pct">{percentLabel(row.percent)}</span>
            </div>
          ))}
      </div>
      {data?.fallback === true || normalized.fallback === true ? <div className="dsh-st-seat-note">{t('st.fallback')}</div> : null}
      <label className="dsh-st-forced" data-forced="first-turn">
        <span className="dsh-st-forcedlabel">{t('st.first')}</span>
        <select
          className="dsh-st-forcedselect"
          value={firstTurn}
          disabled={efforts.length === 0}
          aria-label={t('st.first')}
          onChange={(event) => void stateStore.patch(sessionId, { firstTurnEffort: event.target.value })}
        >
          {efforts.map((effort) => (
            <option key={effort.id} value={effort.id}>{effort.name}</option>
          ))}
        </select>
      </label>
      <label className="dsh-st-forced" data-forced="tool-error">
        <span className="dsh-st-forcedlabel">{t('st.toolError')}</span>
        <select
          className="dsh-st-forcedselect"
          value={toolError}
          disabled={efforts.length === 0}
          aria-label={t('st.toolError')}
          onChange={(event) => void stateStore.patch(sessionId, { toolErrorEffort: event.target.value })}
        >
          {efforts.map((effort) => (
            <option key={effort.id} value={effort.id}>{effort.name}</option>
          ))}
        </select>
      </label>
      <div className="dsh-st-seat-foot">
        <span className="dsh-st-seat-note">{`${t('st.last')}: ${lastText}`}</span>
        <button type="button" className="dsh-st-btn" onClick={() => void stateStore.patch(sessionId, { reset: true })}>
          {t('st.restore')}
        </button>
      </div>
    </div>
  )
}
