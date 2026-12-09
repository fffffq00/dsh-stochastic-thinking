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
export function HitBreakdown(props: {
  data: StatePayload
  t: Translate
  /** Lets the badge treat the popover as "inside" when deciding to dismiss. */
  panelRef?: React.MutableRefObject<HTMLDivElement | null>
}): React.ReactElement {
  const { data, t, panelRef } = props
  const groups = tierHitRows(data.hits)
  if (groups.length === 0) {
    return <div className="dsh-st-hits" data-stochastic-thinking="hits" ref={(node) => { if (panelRef !== undefined) panelRef.current = node }}><div className="dsh-st-seat-empty">{t('st.noDraw')}</div></div>
  }
  return (
    <div className="dsh-st-hits" data-stochastic-thinking="hits" ref={(node) => { if (panelRef !== undefined) panelRef.current = node }}>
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
 * Outside-click / Escape dismissal for the popover.
 *
 * Matches what the host's own composer pills do, so this one does not feel
 * foreign: a `pointerdown` outside closes it, `Escape` closes it, and an outside
 * `click` closes it too — a keyboard activation of a sibling trigger fires
 * `click` without any `pointerdown`, and the capture phase lets that click close
 * this popover before the sibling opens its own.
 * @param root - the trigger element.
 * @param panel - the popover element.
 * @param open - whether it is open.
 * @param close - called when the user dismisses it.
 */
function useDismiss(
  root: React.MutableRefObject<HTMLElement | null>,
  panel: React.MutableRefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
): void {
  React.useEffect(() => {
    if (!open) return
    const inside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false
      return root.current?.contains(target) === true || panel.current?.contains(target) === true
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!inside(event.target)) close()
    }
    const onClick = (event: MouseEvent): void => {
      if (!inside(event.target)) close()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('click', onClick, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, root, panel, close])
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
  const rootRef = React.useRef<HTMLSpanElement | null>(null) as React.MutableRefObject<HTMLSpanElement | null>
  const panelRef = React.useRef<HTMLDivElement | null>(null) as React.MutableRefObject<HTMLDivElement | null>
  const close = React.useCallback(() => setOpen(false), [])
  useDismiss(rootRef, panelRef, open, close)
  if (data?.stochasticActive !== true) return null
  const last = data.last
  return (
    <span className="dsh-st-badgewrap" data-stochastic-thinking="badge" ref={(node) => { rootRef.current = node }}>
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
      {open ? <HitBreakdown data={data} t={t} panelRef={panelRef} /> : null}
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
