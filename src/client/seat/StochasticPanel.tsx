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
import { DEFAULT_PITY, PITY_STREAK_CHOICES, isConfigConsistent, resolveFirstTurnEffort, resolvePityFrom, resolvePityTo, resolveToolErrorEffort, type PityRule, type StatePayload } from '../../shared/types.ts'
import type { TierChoice } from './tiers.ts'

interface StochasticPanelProps {
  sessionId: string
  t: Translate
  /** Last payload of the session's state endpoint. */
  data: StatePayload | null
  /** Tiers this model advertises, least first. */
  efforts: readonly TierChoice[]
  /** The fixed tier currently in use, highlighted in the slider rows. */
  current?: string
}

export function StochasticPanel(props: StochasticPanelProps): React.ReactElement {
  const { sessionId, t, data, efforts, current } = props
  // The server resolves the profile (session → model → init) and reports where it
  // came from; the panel only projects it onto the tiers this model advertises.
  const weights = data?.weights ?? {}
  // One list of the tiers this route advertises: every control resolves against
  // it, so the panel and the host's fail-fast validation pick the same tier.
  const tierIds = efforts.map((effort) => effort.id)
  // A payload from a host that predates the guard has no `pity` at all.
  const pity: PityRule = data?.pity ?? DEFAULT_PITY
  // A table whose key set no longer matches the tiers on offer must never drive
  // a denominator: a removed tier would keep inflating every visible share.
  const consistent = data !== null && data !== undefined && isConfigConsistent({
    weights,
    firstTurnEffort: data.firstTurnEffort,
    toolErrorEffort: data.toolErrorEffort,
    pity,
  }, tierIds)
  // `{}` takes normalizeWeightsOver's even rule: equal shares over exactly the
  // current tiers, so the displayed percentages still sum to 100%.
  const normalized = consistent
    ? normalizeWeightsOver(weights, tierIds)
    : normalizeWeightsOver({}, tierIds)
  const labels = Object.fromEntries(efforts.map((effort) => [effort.id, effort.name]))
  // The host's own percentages win only while its table is still consistent.
  const hosted = new Map((data?.tiers ?? []).map((row) => [row.tier, row.percent]))
  const rows = normalized.entries.map((entry) => ({
    tier: entry.tier,
    label: labels[entry.tier] ?? entry.tier,
    weight: entry.weight,
    percent: consistent
      ? (hosted.get(entry.tier) ?? Math.round(entry.probability * 1000) / 10)
      : Math.round(entry.probability * 1000) / 10,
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
  // The forced steps may only pick a tier this model advertises; resolve against
  // the same dictionary the host's fail-fast validation uses.
  const firstTurn = resolveFirstTurnEffort(data?.firstTurnEffort ?? '', tierIds) ?? ''
  const toolError = resolveToolErrorEffort(data?.toolErrorEffort ?? '', tierIds) ?? ''
  // Tier ids differ per provider/model, so the guard names no tier of its own:
  // '' means "not chosen yet" and resolves against what THIS model advertises.
  // The same helpers the sampler uses, so the panel shows the tiers the guard
  // will actually act on — and they fall back to OPPOSITE ends, because a guard
  // that resolved both to the same tier would force what already ran.
  const resolvedFrom = resolvePityFrom(pity.fromEffort, tierIds) ?? ''
  const resolvedTo = resolvePityTo(pity.toEffort, tierIds) ?? ''
  // The host replaces the whole rule on every write, so each control sends the
  // full object and only overwrites its own field. A rule that was still
  // unresolved is frozen onto the resolved tier here, so it stops depending on
  // what the model happens to advertise later.
  const writePity = (change: Partial<PityRule>): void => {
    void stateStore.patch(sessionId, {
      pity: { enabled: pity.enabled, fromEffort: resolvedFrom, maxStreak: pity.maxStreak, toEffort: resolvedTo, ...change },
    })
  }
  const streakOptions = PITY_STREAK_CHOICES.includes(pity.maxStreak)
    ? PITY_STREAK_CHOICES
    : [...PITY_STREAK_CHOICES, pity.maxStreak].sort((left, right) => left - right)
  // A model that advertises no tier cannot be steered by the guard, and an
  // empty dropdown would only pretend otherwise.
  const pityShown = efforts.length > 0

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
              data-active={last?.effort === row.tier ? 'true' : 'false'}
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
      {pityShown
        ? (
          <div className="dsh-st-pity" data-pity="panel" data-enabled={pity.enabled ? 'true' : 'false'}>
            <label className="dsh-st-pityhead" title={t('st.pityHint')}>
              <span className="dsh-st-forcedlabel">{t('st.pity')}</span>
              <input
                type="checkbox"
                className="dsh-st-pitycheck"
                checked={pity.enabled}
                aria-label={t('st.pity')}
                title={t('st.pityHint')}
                onChange={(event) => writePity({ enabled: event.target.checked })}
              />
            </label>
            <div className="dsh-st-pityrule">
              <select
                className="dsh-st-forcedselect dsh-st-pitytier"
                value={resolvedFrom}
                disabled={!pity.enabled}
                aria-label={t('st.pityFrom')}
                onChange={(event) => writePity({ fromEffort: event.target.value })}
              >
                {efforts.map((effort) => (
                  <option key={effort.id} value={effort.id}>{effort.name}</option>
                ))}
              </select>
              <span className="dsh-st-forcedlabel">{t('st.pityFrom')}</span>
              <select
                className="dsh-st-forcedselect dsh-st-pitystreak"
                value={pity.maxStreak}
                disabled={!pity.enabled}
                aria-label={t('st.pitySteps')}
                onChange={(event) => writePity({ maxStreak: Number(event.target.value) })}
              >
                {streakOptions.map((steps) => (
                  <option key={steps} value={steps}>{steps}</option>
                ))}
              </select>
              <span className="dsh-st-forcedlabel">{t('st.pitySteps')}</span>
              <span className="dsh-st-pityarrow">{t('st.pityTo')}</span>
              <select
                className="dsh-st-forcedselect dsh-st-pitytier"
                value={resolvedTo}
                disabled={!pity.enabled}
                aria-label={t('st.pityTo')}
                onChange={(event) => writePity({ toEffort: event.target.value })}
              >
                {efforts.map((effort) => (
                  <option key={effort.id} value={effort.id}>{effort.name}</option>
                ))}
              </select>
            </div>
          </div>
        )
        : null}
      {/* No hint before the first payload arrives: an unloaded panel is not a stale one. */}
      {data !== null && data !== undefined && !consistent && tierIds.length > 0
        ? <div className="dsh-st-stale" data-stale="true">{t('st.changed')}</div>
        : null}
    </div>
  )
}
