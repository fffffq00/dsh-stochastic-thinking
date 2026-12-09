/**
 * Browser entry of dsh-stochastic-thinking.
 *
 * Only assembly lives here; the pieces are split by responsibility:
 *   - {@link file://./entries.tsx} the slot rows and their registration,
 *   - {@link file://./css.ts} and {@link file://./locale.ts} the styles and labels,
 *   - {@link file://./seat/ModelSeat.tsx} the model seat this plugin takes over,
 *   - {@link file://./ComposerDockBadge.tsx} the composer dock row,
 *   - {@link file://./settings.tsx} the settings card.
 */

import { NS, name } from '../shared/types.ts'
import { Mount, REGISTERED_SLOTS, type SlotName as MountName } from './entries.tsx'
import { injectCss } from './css.ts'
import { en, zh } from './locale.ts'
import { registerModelSeat } from './seat/register.ts'
import { installModelDirectories, modelDirectoriesOf, uninstallModelDirectories } from './seat/face.ts'
import { StochasticCard } from './settings.tsx'
import type { Translate } from './display.ts'

/**
 * Services the browser half depends on before it mounts.
 *
 * `modelDirectories` is NOT listed here: it is consumed through `ctx.inject`
 * below (see {@link SEAT_SERVICES}), because a hard dependency on the
 * model-selection plugin would refuse to load this one in a composition that does
 * not ship it. The seat then simply reports an empty catalog.
 */
export const inject = ['slots', 'locale', 'remote', 'configForms']

/**
 * Priority of the model-label contribution.
 *
 * `conversation.input.model.label` is a `single` slot the seat renders for its
 * trigger, the root-menu value and every model row. No shipped plugin occupies
 * it, so this contribution is what makes the model name appear at all; a slightly
 * negative rank keeps it ahead of any other label provider.
 */
export const LABEL_PRIORITY = -5

/**
 * Services the model seat needs before it may read the catalog.
 *
 * `modelDirectories` is the host-owned model-selection service. Reading
 * `ctx.modelDirectories` without declaring it here throws inside the Cordis
 * service proxy, and a `try` around that read is exactly how the seat ended up
 * with a permanently empty catalog ("正在读取模型目录"). The service is therefore
 * declared and consumed through `ctx.inject`, like the shipped `ModelSelect`.
 */
export const SEAT_SERVICES = ['slots', 'modelDirectories'] as const

/**
 * Register the model seat once the catalog service is available.
 * @param ctx - the client context.
 * @param t - the bound translate.
 */
function mountSeat(ctx: Record<string, any>, t: Translate): void {
  ctx.inject([...SEAT_SERVICES], (scope: Record<string, any>) => {
    // The injected scope answers `modelDirectories` through its proxy; the client
    // context is the fallback for hosts that only hang it off the context.
    const models = modelDirectoriesOf(scope) ?? modelDirectoriesOf(ctx)
    // Publish before the first render: the label slot and the dock read it.
    installModelDirectories(models)
    scope.effect(() => () => uninstallModelDirectories(models), 'stochastic-thinking model service')
    scope.effect(
      () => registerModelSeat({ slots: scope.slots, host: scope, models, t }),
      'stochastic-thinking model seat',
    )
  })
}

/**
 * Mount the browser half: stylesheet, locales, the model seat, the slot rows and
 * the settings card.
 * @param ctx - the client context.
 */
export function apply(ctx: Record<string, any>): void {
  injectCss()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }, { fallback: 'en' }), 'stochastic-thinking labels')
  const t: Translate = (key, params) => ctx.locale.bind(NS)(key, params)

  // The composer's named model seat: one `single` slot, taken over explicitly.
  mountSeat(ctx, t)

  for (const slot of REGISTERED_SLOTS) {
    // A `list` cell is addressed by a required `id`; the label is a `single`
    // cell and takes a `priority` instead.
    const isLabel = slot === 'conversation.input.model.label'
    const id = slot === 'conversation.composer.dock'
      ? 'stochastic-thinking-dock'
      : `stochastic-thinking-${slot.replaceAll('.', '-')}`
    ctx.effect(
      () => ctx.slots.inject(slot, () => ctx.slots.register(
        { name: slot, ...(isLabel ? { priority: LABEL_PRIORITY } : { id, order: 10 }), locale: NS },
        (props: Record<string, any>) => <Mount name={slot as MountName} {...props} t={t} />,
      )),
      `stochastic-thinking ${id}`,
    )
  }

  ctx.effect(
    () => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.item', () => ctx.slots.register(
      { name: 'plugins.item', id: 'stochastic-thinking', order: 60, locale: NS },
      (props: Record<string, any>) => <StochasticCard {...props} t={t} />,
    ))),
    'stochastic-thinking settings card',
  )
}

export default { name, inject, apply }

/** The bridge object `build.mjs` copies onto the factory's `module.exports`. */
export const __st_exports = { apply, inject, name }
