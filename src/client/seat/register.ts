/**
 * Register the model seat and its two child slots.
 *
 * A `single` slot renders the registration with the lowest `priority`, so the
 * seat declares `priority: MODEL_SEAT_PRIORITY` (-20) to shadow the shipped
 * `ModelSelect` (0); registering at 0 would throw "single slot ... already has a
 * registration". The two child slots must also be DECLARED here, because a child
 * slot only exists while its parent entry is mounted — otherwise this plugin's
 * `label` / `.options` contributions would print no model name.
 */

import { NS } from '../../shared/types.ts'
import { Mount } from '../entries.tsx'
import { identityText } from '../display.ts'
import type { SeatProps } from './session.ts'
import { MODEL_SEAT_PRIORITY } from './ModelSeat.tsx'
import { createSeatFace, installModelDirectories, type FaceHost, type ModelDirectories } from './face.ts'

interface SlotsService {
  inject(key: string, callback: () => unknown): unknown
  register(
    options: Record<string, unknown>,
    component: (props: Record<string, unknown>) => unknown,
  ): () => void
}

interface SeatMountDeps {
  slots: SlotsService
  /** The client context, for `ctx.modelDirectories`. */
  host: FaceHost | undefined
  /** The resolved `modelDirectories`; when absent the seat reports an empty catalog. */
  models?: ModelDirectories | undefined
  t?: (key: string, params?: Record<string, unknown>) => string
}

/** Returns a disposer releasing the registration. */
export function registerModelSeat(deps: SeatMountDeps): () => void {
  const { slots, host, models } = deps
  const t = deps.t ?? identityText
  // Publish the service BEFORE the first render: every child slot reads it.
  installModelDirectories(models)
  // Prefer the explicit service, else the injected scope itself, so the seat
  // reads exactly what the shipped selector reads.
  const face = createSeatFace(host ?? (models === undefined ? undefined : { modelDirectories: models }), models)
  return slots.inject('conversation.input.model', () => slots.register({
    name: 'conversation.input.model',
    priority: MODEL_SEAT_PRIORITY,
    locale: NS,
    children: {
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
      'conversation.input.model.options': { kind: 'list', scope: 'session' },
    },
    inject: (sessionId: string) => face(sessionId),
  }, (props: Record<string, unknown>) => {
    const seat = props as SeatProps
    return Mount({ ...seat, name: 'conversation.input.model', t })
  })) as () => void
}
