/**
 * The composer's named model seat (`conversation.input.model`), shadowing the
 * shipped `ModelSelect` at a lower `priority` and declaring the same two child
 * slots so other plugins' contributions keep mounting. Every read comes from the
 * host's per-session directory, so a choice here is exactly what the shipped
 * selector and `/model` show next.
 */

import * as React from 'react'
import { identityText, type Translate } from '../display.ts'
import { useSessionState } from '../hooks.ts'
import { EffortPane } from './EffortPane.tsx'
import { ModelPane } from './ModelPane.tsx'
import { useDirectory, useDirectoryLoad, useSelect, sessionIdOf, type SeatProps } from './session.ts'
import { tierChoicesOf, choiceOf } from './tiers.ts'
import {
  modelNameOf,
  modelOf,
  providerNameOf,
  reasoningOf,
  type ModelSelection,
} from './types.ts'

type Pane = 'root' | 'model' | 'effort'

/** Props the host hands this slot, plus the bound translate. */
interface ModelSeatProps extends SeatProps {
  /** Child slot renderer for `conversation.input.model.label` / `.options`. */
  renderSlot?: (name: string, owner?: Record<string, unknown>) => React.ReactNode
  t?: Translate
}

export function ModelSeat(props: ModelSeatProps): React.ReactElement | null {
  const t = props.t ?? identityText
  const sessionId = sessionIdOf(props)
  const directory = useDirectory(props, sessionId)
  useDirectoryLoad(props, sessionId, directory)
  const select = useSelect(props, sessionId)
  // Every hook runs before the unbound early return below: a seat that becomes
  // bound between renders must not change its hook count.
  const state = useSessionState(sessionId)

  const [open, setOpen] = React.useState(false)
  const [pane, setPane] = React.useState<Pane>('root')
  const [busy, setBusy] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement | null>(null)

  // Close on an outside click, like the shipped seat.
  React.useEffect(() => {
    if (!open) return undefined
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
      setPane('root')
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  if (sessionId === '') return null

  const current = directory.current
  const route = modelOf(directory, current)
  const accountName = t('seat.account')
  const reasoning = reasoningOf(route?.model)
  const data = state?.data ?? null
  const stochastic = data?.stochasticActive === true
  // The trigger must print a tier name even before the catalog has arrived.
  const choices = tierChoicesOf(t, reasoning, data)
  const effectiveEffort = current?.reasoningEffort ?? reasoning?.defaultEffort
  const effortName = stochastic
    ? t('st.title')
    : choiceOf(choices, effectiveEffort)?.name ?? effectiveEffort
  const modelLabel = route === undefined ? t('seat.modelFallback') : modelNameOf(route.model)
  // The slot renders `model.name` from its props, so an undefined model would
  // print an EMPTY trigger and swallow the fallback above.
  const labelSlot = route === undefined || typeof props.renderSlot !== 'function'
    ? undefined
    : props.renderSlot('conversation.input.model.label', {
      provider: { id: route.group.id, name: providerNameOf(route.group, accountName) },
      model: route.model,
      placement: 'trigger',
      selected: true,
    })

  const choose = (selection: ModelSelection): void => {
    setBusy(true)
    void select(selection)
      .then((accepted) => {
        if (accepted) {
          setOpen(false)
          setPane('root')
        }
      })
      .finally(() => setBusy(false))
  }

  const trigger = (
    <button
      type="button"
      className="dsh-st-seat-trigger"
      data-stochastic-thinking="model-seat"
      data-status={directory.status ?? 'idle'}
      aria-haspopup="menu"
      aria-expanded={open}
      title={effortName === undefined ? modelLabel : `${modelLabel} \u00B7 ${effortName}`}
      disabled={props.locked === true}
      onClick={() => {
        setOpen((value) => !value)
        setPane('root')
      }}
    >
      <span className="dsh-st-seat-triggerlabel">{labelSlot ?? modelLabel}</span>
      {effortName !== undefined
        ? <span className="dsh-st-seat-triggereffort">{effortName}</span>
        : null}
      <span aria-hidden="true">{'\u25BE'}</span>
    </button>
  )

  return (
    <div className="dsh-st-seat-root" ref={rootRef}>
      {trigger}
      {open
        ? (
          <div className="dsh-st-seat-menu" role="menu" aria-label={t('seat.menu')}>
            {pane === 'root'
              ? (
                <>
                  <button type="button" role="menuitem" className="dsh-st-seat-cell" onClick={() => setPane('model')}>
                    <span className="dsh-st-seat-celllabel">{t('seat.model')}</span>
                    <span className="dsh-st-seat-cellvalue">{modelLabel}</span>
                    <span aria-hidden="true">{'\u203A'}</span>
                  </button>
                  <button type="button" role="menuitem" className="dsh-st-seat-cell" onClick={() => setPane('effort')}>
                    <span className="dsh-st-seat-celllabel">{t('seat.effort')}</span>
                    <span className="dsh-st-seat-cellvalue">{effortName ?? t('seat.effortDefault')}</span>
                    <span aria-hidden="true">{'\u203A'}</span>
                  </button>
                  {typeof props.renderSlot === 'function'
                    ? props.renderSlot('conversation.input.model.options', {
                      locked: props.locked === true || busy,
                      dismiss: () => {
                        setOpen(false)
                        setPane('root')
                      },
                      reportFailure: (message: string) => {
                        // The menu owner's toast is not ours; the directory
                        // publishes its own error for the next render.
                        void message
                      },
                    })
                    : null}
                </>
              )
              : null}

            {pane === 'model'
              ? (
                <>
                  <button type="button" role="menuitem" className="dsh-st-seat-back" onClick={() => setPane('root')}>
                    {`\u2039 ${t('seat.model')}`}
                  </button>
                  <ModelPane
                    state={directory}
                    t={t}
                    accountName={accountName}
                    current={current}
                    busy={busy}
                    onChoose={choose}
                  />
                </>
              )
              : null}

            {pane === 'effort'
              ? (
                <>
                  <button type="button" role="menuitem" className="dsh-st-seat-back" onClick={() => setPane('root')}>
                    {`\u2039 ${t('seat.effort')}`}
                  </button>
                  <EffortPane
                    sessionId={sessionId}
                    t={t}
                    state={directory}
                    route={route}
                    current={current}
                    busy={busy}
                    onChoose={choose}
                  />
                </>
              )
              : null}
          </div>
        )
        : null}
    </div>
  )
}

/** Lower than every shipped registration (0), so this seat shadows it. */
export const MODEL_SEAT_PRIORITY = -20
