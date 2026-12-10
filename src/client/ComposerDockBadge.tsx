/**
 * `conversation.composer.dock` — the row under the composer and the badge in it.
 * The only surface this plugin owns under the composer: the tier is chosen in the
 * seat's thinking mode, this row only reports what the last step drew.
 */

import * as React from 'react'
import type { SessionTierHits, StatePayload } from '../shared/types.ts'
import { dockText, identityText, tierHitRows, type Translate } from './display.ts'
import { useHits, useSessionState, sessionIdOf, type SlotProps, type UseProjectionLike } from './hooks.ts'

interface BadgeProps extends SlotProps {
  data?: StatePayload | null
  t?: Translate
  /** The host's projection reader; the hit breakdown comes from it, not `/state`. */
  useProjection?: UseProjectionLike
}

interface DockProps extends BadgeProps {
  renderSlot?: (name: string, owner?: Record<string, unknown>) => React.ReactNode
}

/** One block per model, most recently used first — never one for an unused model. */
export function HitBreakdown(props: {
  hits: SessionTierHits
  t: Translate
  /** Lets the badge treat the popover as "inside" when deciding to dismiss. */
  panelRef?: React.MutableRefObject<HTMLDivElement | null>
}): React.ReactElement {
  const { hits, t, panelRef } = props
  const groups = tierHitRows(hits)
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
 * Outside-click / Escape dismissal, matching the host's own composer pills: an
 * outside `click` matters as well as `pointerdown`, because a keyboard activation
 * of a sibling trigger fires `click` without any `pointerdown`; the capture phase
 * lets that click close this popover before the sibling opens its own.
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
 * The composer's only always-visible proof of what the sampler did.
 */
export function StochasticBadge(props: BadgeProps): React.ReactElement | null {
  const sessionId = sessionIdOf(props)
  const entry = useSessionState(sessionId, props.data === undefined)
  const data = props.data ?? entry?.data ?? null
  // Above the early return: the hooks must run in the same order on every render.
  const hits = useHits(props.useProjection, sessionId)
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
        data-think={last?.reason === 'first-step' || last?.reason === 'tool-error' || last?.reason === 'pity' ? 'true' : 'sampled'}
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
      {open ? <HitBreakdown hits={hits} t={t} panelRef={panelRef} /> : null}
    </span>
  )
}

/** The dock row: the host's own dock entries, then the badge. */
export function StochasticDock(props: DockProps): React.ReactElement {
  const t = props.t ?? identityText
  return (
    <div className="dsh-st-dockrow" data-stochastic-thinking="dock-row">
      {typeof props.renderSlot === 'function'
        ? (props.renderSlot('conversation.composer.dock') as React.ReactNode)
        : null}
      <StochasticBadge sessionId={props.sessionId} session={props.session} ctx={props.ctx} useProjection={props.useProjection} t={t} />
    </div>
  )
}
