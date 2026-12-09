/**
 * `conversation.composer.dock` — the row under the composer and the badge in it.
 *
 * This is the ONLY surface the plugin owns under the composer: Stochastic is
 * chosen inside the model seat's thinking mode, and this row only reports what
 * the last step drew. In fixed-tier mode the badge renders nothing, so the row
 * leaves no empty frame behind.
 *
 * The badge is also the entry point to the hit breakdown: clicking it opens a
 * popover listing, per model, how many steps actually ran at each tier in this
 * conversation. That is the one thing the one-line summary cannot show.
 */

import * as React from 'react'
import type { StatePayload } from '../shared/types.ts'
import { dockText, identityText, tierHitRows, type Translate } from './display.ts'
import { useSessionState, sessionIdOf, type SlotProps } from './hooks.ts'

/** Props of the badge itself. */
export interface BadgeProps extends SlotProps {
  /** Last host payload; when absent it is read from the session store. */
  data?: StatePayload | null
  t?: Translate
}

/** Props of the dock row. */
export interface DockProps extends BadgeProps {
  /** The host's child renderer for this slot, when it offers one. */
  renderSlot?: (name: string, owner?: Record<string, unknown>) => React.ReactNode
}

/**
 * The per-model hit breakdown, opened by clicking the badge.
 *
 * One block per model, most recently used first. A conversation that only ever
 * ran on one model therefore shows exactly one block — no empty sections for
 * models it never touched.
 * @param props - the payload to render and the translate.
 * @returns the popover.
 */
export function HitBreakdown(props: { data: StatePayload; t: Translate }): React.ReactElement {
  const { data, t } = props
  const groups = tierHitRows(data.hits)
  if (groups.length === 0) {
    return <div className="dsh-st-hits" data-stochastic-thinking="hits"><div className="dsh-st-seat-empty">{t('st.noDraw')}</div></div>
  }
  return (
    <div className="dsh-st-hits" data-stochastic-thinking="hits">
      {groups.map((group) => (
        <div className="dsh-st-hitsgroup" key={group.modelKey} data-model={group.modelKey}>
          <div className="dsh-st-hitsmodel" title={group.modelKey}>{group.label}</div>
          {group.rows.map((row) => (
            <div className="dsh-st-hitsrow" key={row.tier} data-tier={row.tier}>
              <span className="dsh-st-hitstier">{row.tier}</span>
              <span className="dsh-st-hitscount">{row.count}</span>
            </div>
          ))}
          {group.rows.length === 0 ? <div className="dsh-st-seat-note">{t('st.noDraw')}</div> : null}
        </div>
      ))}
    </div>
  )
}

/**
 * The tier of the step that just ran, shown only while the session samples.
 *
 * The badge is the composer's only always-visible proof of what the sampler did:
 * it names the drawn tier, the share it was drawn with and why (first step / tool
 * error / plain sample). Clicking it reveals how often each tier was hit.
 * @param props - `{ sessionId, data }` or `{ sessionId }` plus `t`.
 * @returns the pill, or null in fixed-tier mode.
 */
export function StochasticBadge(props: BadgeProps): React.ReactElement | null {
  const sessionId = sessionIdOf(props)
  const entry = useSessionState(sessionId, props.data === undefined)
  const data = props.data ?? entry?.data ?? null
  const t = props.t ?? identityText
  const [open, setOpen] = React.useState(false)
  if (data?.stochasticActive !== true) return null
  const last = data.last
  return (
    <span className="dsh-st-badgewrap" data-stochastic-thinking="badge">
      <button
        type="button"
        className="dsh-st-pill"
        data-think={last?.reason === 'first-step' || last?.reason === 'tool-error' ? 'true' : 'sampled'}
        data-mode="stochastic"
        data-tier={last?.effort ?? undefined}
        data-reason={last?.reason ?? undefined}
        data-open={open ? 'true' : 'false'}
        aria-expanded={open}
        title={t('st.hitsHint')}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{dockText(t, data)}</span>
      </button>
      {open ? <HitBreakdown data={data} t={t} /> : null}
    </span>
  )
}

/**
 * The dock row: the host's own dock entries, then the badge.
 * @param props - slot props plus the bound translate.
 * @returns the row.
 */
export function StochasticDock(props: DockProps): React.ReactElement {
  const t = props.t ?? identityText
  return (
    <div className="dsh-st-dockrow" data-stochastic-thinking="dock-row">
      {typeof props.renderSlot === 'function'
        ? (props.renderSlot('conversation.composer.dock') as React.ReactNode)
        : null}
      <StochasticBadge sessionId={props.sessionId} session={props.session} ctx={props.ctx} t={t} />
    </div>
  )
}
