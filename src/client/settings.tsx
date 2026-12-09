/**
 * Plugin settings card (`plugins.item`): the stochastic controller's form,
 * with a compact statistics block fed by `GET /stats`.
 */

import * as React from 'react'
import { pct, reasonLabel, type Translate } from './display.ts'
import { useStats } from './hooks.ts'
import type { TierId } from '../shared/types.ts'

/**
 * Equal weights for the given tiers.
 *
 * The default distribution is "every tier the same share", not a tuned table:
 * a four-tier route then draws 25% each, a three-tier route 33% each.
 * @param tiers - the tier ids to weigh equally.
 * @returns a weight table with one equal weight per tier.
 */
export function evenWeights(tiers: ReadonlyArray<string>): Record<string, number> {
  return Object.fromEntries(tiers.map((tier) => [tier, 1]))
}

/**
 * The tier ids the settings form offers a slider for.
 *
 * A weight table is keyed by whatever tier vocabulary the model declares, and
 * that vocabulary is not known here — this form has no session, so it cannot ask
 * the catalog. The list is therefore the union of the keys already configured and
 * whatever the live state payload reports as advertised, which covers both "the
 * user configured these" and "the current model offers these". An empty result
 * means the plugin has no opinion yet and samples every tier equally.
 * @param configured - the keys of the current weight table.
 * @param offered - tiers reported by the live state payload, when there is one.
 * @returns the tier ids to render, in a stable order.
 */
export function settingTiers(
  configured: Record<string, number>,
  offered: ReadonlyArray<string> | undefined,
): string[] {
  const seen = new Set<string>()
  for (const tier of Object.keys(configured)) seen.add(tier)
  for (const tier of Array.isArray(offered) ? offered : []) seen.add(tier)
  return [...seen]
}

/**
 * One tier's share of the whole table, for the caption beside its slider.
 * @param weights - the weight table.
 * @param tier - the tier to read.
 * @returns the 0..1 share, or 0 when the table is empty.
 */
export function shareOf(weights: Record<string, number>, tier: string): number {
  const total = Object.values(weights).reduce((sum, weight) => sum + (Number(weight) || 0), 0)
  return total <= 0 ? 0 : (Number(weights[tier]) || 0) / total
}

export const EFFORTS = ['low', 'high', 'max'] as const

/** Card props given by the host's plugin settings page. */
export interface CardProps {
  t: Translate
  /** Form scope of the namespace; undefined when the namespace is not served. */
  form?: FormScope
  view?: 'summary' | 'full' | string
  node?: NodeScope
}

/** Form scope of the plugin settings. */
export interface FormScope {
  state: { value: Record<string, unknown>; base: Record<string, unknown>; revision: number }
  mutate: (ops: Array<{ op: 'set'; path: string[]; value: unknown }>, revision: number) => Promise<unknown>
}

/** Plugin node metadata of the card. */
export interface NodeScope { name?: string; description?: string; enabled?: boolean }

function nodeMeta(node: NodeScope | undefined): { name: string; description: string } {
  return { name: node?.name ?? 'dsh-stochastic-thinking', description: node?.description ?? '' }
}

function Label(props: { text: string }): React.ReactElement {
  return <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 }}>{props.text}</span>
}

function Row(props: { label: string; hint?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <label className="dsh-st-row" style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 28 }}>
      <span style={{ width: 180, display: 'flex', flexDirection: 'column' }}>
        <Label text={props.label} />
        {props.hint ? <Label text={props.hint} /> : null}
      </span>
      {props.children}
    </label>
  )
}

/**
 * Live counters: the draws, the hit rate and the last decision of the store.
 * @param props - the bound translate.
 * @returns the chip row, or null before the first answer.
 */
function StatsBlock(props: { t: Translate }): React.ReactElement | null {
  const { t } = props
  const entry = useStats(true)
  const data = entry.data
  if (!data) return null
  const stats = data.stats
  const rate = stats.draws === 0 ? 0 : stats.think / stats.draws
  const tiers = Object.entries(stats.tiers ?? {}).map(([tier, count]) => `${tier} ${count}`).join(' \u00B7 ')
  const last = data.lastDecision
  const sessions = data.sessions.length
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '8px 0' }}>
      <span className="dsh-st-chip">{`${t('card.draws')} ${stats.draws}`}</span>
      <span className="dsh-st-chip">{`${t('card.think')} ${stats.think}`}</span>
      <span className="dsh-st-chip">{`${t('card.skip')} ${stats.skip}`}</span>
      <span className="dsh-st-chip">{`${t('card.rate')} ${pct(rate)}`}</span>
      <span className="dsh-st-chip">{`${t('card.sessions')} ${sessions}`}</span>
      {tiers !== '' ? <span className="dsh-st-chip">{tiers}</span> : null}
      <span className="dsh-st-chip">
        {`${t('card.last')}: ${last ? `${last.think ? last.effort : 'skip'} ${reasonLabel(t, last.reason)} r=${Number(last.roll).toFixed(3)}` : t('st.noDraw')}`}
      </span>
    </div>
  )
}

/**
 * The settings card.
 * @param props - form scope, node metadata, summary/full view and translate.
 * @returns the card.
 */
export function StochasticCard(props: CardProps): React.ReactElement {
  const { t, form, view, node } = props
  const meta = nodeMeta(node)
  if (!form) {
    return (
      <div className="dsh-st-card">
        <strong>{meta.name}</strong>
        <div className="dsh-st-sub">{t('card.pending')}</div>
      </div>
    )
  }
  const value = form.state.value
  const set = (key: string, next: unknown): void => {
    void form.mutate([{ op: 'set', path: [key], value: next }], form.state.revision)
  }
  const weights = (value.weights ?? {}) as Record<string, number>
  // The settings card has no session, so it cannot ask the catalog which tiers the
  // active model advertises. It renders the configured keys verbatim and lets the
  // user add a tier by name: the vocabulary belongs to the model, not to this form.
  const tiers = settingTiers(weights, undefined)
  const [draft, setDraft] = React.useState('')
  const addTier = (): void => {
    const tier = draft.trim()
    if (tier === '' || Object.prototype.hasOwnProperty.call(weights, tier)) return
    set('weights', { ...weights, [tier]: 1 })
    setDraft('')
  }
  /** One tier dropdown; the three effort fields differ only in key and default. */
  const effortRow = (key: string, fallback: TierId, label: string, hint: string): React.ReactElement => (
    <Row label={label} hint={hint}>
      <select value={String(value[key] ?? fallback)} onChange={(event) => set(key, event.target.value)}>
        {EFFORTS.map((effort) => <option key={effort} value={effort}>{t(`field.thinkEffort.${effort}`)}</option>)}
      </select>
    </Row>
  )
  return (
    <div className="dsh-st-card" style={{ border: '1px solid var(--dsw-alias-line-1, #ddd)', borderRadius: 10, padding: 12 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', marginBottom: 8 }}>
        <strong>{meta.name}</strong>
        <Label text={meta.description} />
        <Label text={t('card.enabled')} />
        <input type="checkbox" checked={value.enabled !== false} onChange={() => set('enabled', value.enabled === false)} />
      </div>
      {view === 'summary' ? <div className="dsh-st-sub">{t('st.subtitle')}</div> : null}
      <StatsBlock t={t} />
      {effortRow('firstTurnEffort', 'max', t('field.firstTurn'), t('field.firstTurn.hint'))}
      {effortRow('toolErrorEffort', 'high', t('field.toolError'), t('field.toolError.hint'))}
      <Row label={t('field.log')}>
        <input type="checkbox" checked={value.log !== false} onChange={() => set('log', value.log === false)} />
      </Row>
      <div style={{ margin: '8px 0 4px', display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <Label text={`${t('st.weights')} \u2014 ${t('st.normalized')}`} />
      </div>
      {tiers.length === 0 ? <div className="dsh-st-sub">{t('st.weightsEmpty')}</div> : null}
      {tiers.map((tier) => (
        <Row key={tier} label={tier}>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={Number(weights[tier] ?? 0)}
            onChange={(event) => set('weights', { ...weights, [tier]: Number(event.target.value) })}
          />
          <Label text={pct(shareOf(weights, tier))} />
        </Row>
      ))}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
        <input
          className="dsh-st-input"
          style={{ width: 120 }}
          value={draft}
          placeholder={t('st.tierPlaceholder')}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') addTier()
          }}
        />
        <button type="button" className="dsh-st-btn" onClick={addTier}>{t('st.addTier')}</button>
        <button type="button" className="dsh-st-btn" onClick={() => set('weights', evenWeights(tiers))}>
          {t('st.evenWeights')}
        </button>
        <Label text={t('st.evenWeights.hint')} />
      </div>
    </div>
  )
}
