/**
 * Slot contributions: one router that mounts every row this plugin owns.
 *
 * Registration and rendering are deliberately separated: {@link REGISTERED_SLOTS}
 * is the list of keys the registrations cover, and {@link Mount} is the single
 * component they render, dispatching on the slot name. The router MUST dispatch,
 * otherwise a `single` label slot would render a dock row and the composer's
 * model name would come out blank.
 *
 * `conversation.input.model` is taken over by the seat (see `seat/register.ts`),
 * which also DECLARES its two children so other plugins' contributions keep
 * mounting. `conversation.input.right` is deliberately absent: the plugin has no
 * composer button of its own — Stochastic is chosen inside the seat's thinking
 * mode, and the dock row only reports the result.
 */

import * as React from 'react'
import { StochasticDock } from './ComposerDockBadge.tsx'
import { ModelLabel } from './ModelLabel.tsx'
import { ModelSeat } from './seat/ModelSeat.tsx'
import type { SeatProps } from './seat/session.ts'
import { identityText, type Translate } from './display.ts'

/** Every slot name this plugin renders, including the seat it takes over. */
export const SLOTS = [
  'conversation.input.model',
  'conversation.input.model.label',
  'conversation.composer.dock',
] as const

/**
 * The slots registered as fresh cells.
 *
 * `conversation.input.model` is excluded because the seat registers it itself at
 * a shadowing priority.
 */
export const REGISTERED_SLOTS = [
  'conversation.input.model.label',
  'conversation.composer.dock',
] as const

/** A slot id this plugin mounts. */
export type SlotName = typeof SLOTS[number]

/** Slot props plus the bound translate and the slot being routed. */
export type MountProps = SeatProps & {
  t?: Translate
  /** Router only: `renderSlot` when the host offers it. */
  renderSlot?: (name: string, owner?: Record<string, unknown>) => React.ReactNode
  /** Router only: the slot this occurrence renders. */
  name?: SlotName
}

/**
 * One mounted slot: the model seat, its label, or the dock row.
 * @param props - slot props plus the slot name.
 * @returns the row.
 */
export function Mount(props: MountProps): React.ReactElement | null {
  const t = props.t ?? identityText
  switch (props.name) {
    case 'conversation.input.model': return <ModelSeat {...props} t={t} />
    case 'conversation.input.model.label': return <ModelLabel {...props} t={t} />
    case 'conversation.composer.dock': return <StochasticDock {...props} t={t} />
    default: return null
  }
}
