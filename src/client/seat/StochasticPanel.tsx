/**
 * The second-level Stochastic panel inside the model menu: one slider per tier
 * the current model advertises, plus the two forced-reason switches. Weights go
 * through the plugin's own state endpoint (the host is the single source of
 * truth), so the settings card and the composer badge render the same numbers.
 */

import * as React from 'react'
import { stateStore } from '../api.ts'
import { percentLabel, type Translate } from '../display.ts'
import { normalizeWeightsOver } from '../../shared/math.ts'
import type { StatePayload } from '../../shared/types.ts'
import type { TierChoice } from './tiers.ts'

interface StochasticPanelProps {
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

export function StochasticPanel(props: StochasticPanelProps): React.ReactElement {
  const { sessionId, t, data, efforts, fallbackLabel, current } = props
  // The server resolves the profile (session → model → init) and reports where it
  // came from; the panel only projects it onto the tiers this model advertises.
  const weights = data?.weights ?? {}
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
  // Write the whole tier list on every drag: one key would leave the other tiers
  // of a never-configured session unweighted. The slider share (0..1) is a fine
  // weight — only ratios matter.
  const writeWeights = (tier: string, share: number): void => {
    const next: Record<string, number> = {}
    for (const row of rows) next[row.tier] = row.tier === tier ? share : row.weight
    // Debounced: a drag emits dozens of changes, and only the last one matters.
    stateStore.patchDebounced(sessionId, { weights: next })
  }
  const last = data?.last
  const lastText = last === undefined || last === null
    ? t('st.noDraw')
    : `${last.effort ?? '?'}${fallbackLabel === undefined ? '' : ` \u00B7 ${fallbackLabel}`}`
  // The forced steps may only pick a tier this model advertises.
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
      </div>
    </div>
  )
}
