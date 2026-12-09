/**
 * `conversation.composer.dock` — the row under the composer and the badge in it.
 *
 * This is the ONLY surface the plugin owns under the composer: Stochastic is
 * chosen inside the model seat's thinking mode, and this row only reports what
 * the last step drew. In fixed-tier mode the badge renders nothing, so the row
 * leaves no empty frame behind.
 */

import * as React from 'react'
import type { StatePayload } from '../shared/types.ts'
import { dockText, identityText, type Translate } from './display.ts'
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
 * The tier of the step that just ran, shown only while the session samples.
 *
 * The badge is the composer's only always-visible proof of what the sampler did:
 * it names the drawn tier, the share it was drawn with and why (first step / tool
 * error / plain sample).
 * @param props - `{ sessionId, data }` or `{ sessionId }` plus `t`.
 * @returns the pill, or null in fixed-tier mode.
 */
export function StochasticBadge(props: BadgeProps): React.ReactElement | null {
  const sessionId = sessionIdOf(props)
  const entry = useSessionState(sessionId, props.data === undefined)
  const data = props.data ?? entry?.data ?? null
  const t = props.t ?? identityText
  if (data?.stochasticActive !== true) return null
  const last = data.last
  return (
    <span
      className="dsh-st-pill"
      data-think={last?.reason === 'first-step' || last?.reason === 'tool-error' ? 'true' : 'sampled'}
      data-mode="stochastic"
      data-tier={last?.effort ?? undefined}
      data-reason={last?.reason ?? undefined}
      role="status"
      title={t('st.subtitle')}
    >
      <span>{dockText(t, data)}</span>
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
