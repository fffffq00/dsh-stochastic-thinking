/**
 * `conversation.input.model.label` — the model name the composer's model seat
 * prints for its trigger, the root-menu value cell and every model row.
 *
 * This contribution is what makes the model name appear at all, so it must always
 * print the model's own name (`ModelCatalogModel.name`, falling back to `id`).
 *
 * It prints the NAME ONLY, exactly like the shipped label: the reasoning tier is
 * the seat's own `triggerEffort` element, because these owner props carry no
 * session id (`useSessionState('')` never loads) and therefore cannot resolve the
 * live effort. Putting the tier here is what made the trigger lose its caption.
 */

import * as React from 'react'
import { modelNameOf, type CatalogModel, type Translate } from './display.ts'
import type { SlotProps } from './hooks.ts'

/** Owner props of `conversation.input.model.label`. */
export interface LabelOwnerProps extends SlotProps {
  provider?: { id?: string; name?: string }
  model?: CatalogModel
  placement?: 'trigger' | 'menu' | 'option'
  selected?: boolean
  t: Translate
}

/**
 * The model name, with the provider as its tooltip.
 * @param props - owner props plus the bound translate.
 * @returns the label.
 */
export function ModelLabel(props: LabelOwnerProps): React.ReactElement {
  const { provider, model, placement, selected } = props
  const name = modelNameOf(model)
  // A cell with no catalog entry must render nothing rather than an empty frame;
  // the owner falls back to its own text when this contribution is absent.
  if (name === '') return <></>
  return (
    <span
      className="dsh-st-label"
      data-placement={placement ?? 'trigger'}
      data-selected={selected === true ? 'true' : undefined}
      title={provider?.name}
    >
      {name}
    </span>
  )
}
