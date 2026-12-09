/**
 * Plugin settings card (`plugins.item`): the stochastic controller's form,
 * with a compact statistics block fed by `GET /stats`.
 *
 * Only model-independent settings appear here. A model's tiers, weights and
 * forced steps are per-model state, edited in the composer's own panel where the
 * model is actually known.
 */

import * as React from 'react'
import { pct, reasonLabel, type Translate } from './display.ts'
import { useStats } from './hooks.ts'
import { stateStore } from './api.ts'
import { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL } from '../shared/types.ts'
import type { WeightInitMode } from '../shared/types.ts'

/** The initialization strategies a model without stored state may use. */
export const WEIGHT_INIT_MODES: ReadonlyArray<WeightInitMode> = Object.freeze(['equal', 'random'])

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
 * The "delete everything" control, with a two-step confirmation.
 *
 * Clearing is irreversible, so the button only arms itself on the first click and
 * performs the delete on the second. Once it runs, `stateStore.clearStorage()`
 * cancels every queued slider write, drops the local cache and re-fetches each
 * mounted session with `force: true`, so the panel, the trigger and the dock all
 * fall back to the initial state immediately.
 * @param props - the bound translate.
 * @returns the clear row.
 */
function ClearBlock(props: { t: Translate }): React.ReactElement {
  const { t } = props
  const [armed, setArmed] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [done, setDone] = React.useState(false)
  const run = async (): Promise<void> => {
    setBusy(true)
    try {
      await stateStore.clearStorage()
      setDone(true)
    } finally {
      setBusy(false)
      setArmed(false)
    }
  }
  return (
    <div style={{ marginTop: 12, paddingTop: 8, borderTop: '1px solid var(--dsw-alias-line-1, #eee)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      {armed
        ? (
          <>
            <button type="button" className="dsh-st-btn" disabled={busy} onClick={() => void run()}>
              {busy ? t('st.clearBusy') : t('st.clearConfirm')}
            </button>
            <button type="button" className="dsh-st-btn" disabled={busy} onClick={() => setArmed(false)}>
              {t('st.clearCancel')}
            </button>
          </>
        )
        : (
          <button type="button" className="dsh-st-btn" onClick={() => { setDone(false); setArmed(true) }}>
            {t('st.clear')}
          </button>
        )}
      <Label text={done ? t('st.clearDone') : t('st.clearHint')} />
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
  const mode = String(value.weightInitMode ?? 'equal')
  /**
   * One capacity field. The host's schema enforces `>= 1`; a cleared input must
   * not send `0`, so an unusable number is simply not written.
   */
  const capacityRow = (key: string, fallback: number, label: string, hint: string): React.ReactElement => (
    <Row label={label} hint={hint}>
      <input
        type="number"
        min={1}
        step={1}
        style={{ width: 100 }}
        value={Number(value[key] ?? fallback)}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next) && next >= 1) set(key, Math.floor(next))
        }}
      />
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
      <Row label={t('field.weightInitMode')} hint={t('field.weightInitMode.hint')}>
        <select value={mode} onChange={(event) => set('weightInitMode', event.target.value)}>
          {WEIGHT_INIT_MODES.map((option) => (
            <option key={option} value={option}>{t(`field.weightInitMode.${option}`)}</option>
          ))}
        </select>
      </Row>
      {capacityRow('maxModels', DEFAULT_MAX_MODELS, t('field.maxModels'), t('field.maxModels.hint'))}
      {capacityRow('maxSessionsPerModel', DEFAULT_MAX_SESSIONS_PER_MODEL, t('field.maxSessionsPerModel'), t('field.maxSessionsPerModel.hint'))}
      <Row label={t('field.log')}>
        <input type="checkbox" checked={value.log !== false} onChange={() => set('log', value.log === false)} />
      </Row>
      <div className="dsh-st-sub" style={{ marginTop: 8 }}>{t('st.perModelNote')}</div>
      <ClearBlock t={t} />
    </div>
  )
}
