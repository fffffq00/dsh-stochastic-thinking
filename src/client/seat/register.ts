/**
 * Register the model seat and its two child slots.
 *
 * A `single` slot renders the registration with the lowest `priority`, so the
 * seat declares `priority: MODEL_SEAT_PRIORITY` (-20) to shadow the shipped
 * `ModelSelect` (0). Registering at 0 would throw ("single slot ... already has a
 * registration"), which is why the takeover must be explicit.
 *
 * The registration also DECLARES the two child slots, because a child slot only
 * exists while its parent entry is mounted. Without that declaration the plugin's
 * own `conversation.input.model.label` / `.options` contributions would have
 * nothing to attach to and the seat would print no model name.
 *
 * The `modelDirectories` service is installed here rather than read: the seat,
 * the label slot and the overlay are separate registrations whose props never
 * carry the client context, so one installation point has to serve them all.
 */

import { NS } from '../../shared/types.ts'
import { Mount } from '../entries.tsx'
import { identityText } from '../display.ts'
import type { SeatProps } from './session.ts'
import { MODEL_SEAT_PRIORITY } from './ModelSeat.tsx'
import { createSeatFace, installModelDirectories, type FaceHost, type ModelDirectories } from './face.ts'

/** The minimal slot registry this module uses. */
export interface SlotsService {
  inject(key: string, callback: () => unknown): unknown
  register(
    options: Record<string, unknown>,
    component: (props: Record<string, unknown>) => unknown,
  ): () => void
}

/** What the seat registration needs from the mount. */
export interface SeatMountDeps {
  slots: SlotsService
  /** The client context, for `ctx.modelDirectories`. */
  host: FaceHost | undefined
  /**
   * The `modelDirectories` service resolved by the deferred injection. When it
   * is absent the seat still mounts and simply reports an empty catalog.
   */
  models?: ModelDirectories | undefined
  /** The bound translate for this plugin's namespace. */
  t?: (key: string, params?: Record<string, unknown>) => string
}

/**
 * Register `conversation.input.model` with this plugin's seat.
 * @param deps - slot registry, client context, the resolved service and translate.
 * @returns a disposer releasing the registration.
 */
export function registerModelSeat(deps: SeatMountDeps): () => void {
  const { slots, host, models } = deps
  const t = deps.t ?? identityText
  // Publish the service BEFORE the first render: every child slot reads it.
  installModelDirectories(models)
  // `createSeatFace` prefers the explicit service and otherwise falls back to the
  // injected scope itself, so the seat reads exactly what the shipped selector
  // reads even when the deferred injection resolved no named service.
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
