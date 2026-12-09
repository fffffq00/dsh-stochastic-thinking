/**
 * Plugin configuration, and the bridge into the settings form.
 *
 * The same schema is the `cordis.patch.yml` row's `config`, the settings form the
 * host renders, and the record the composer panel writes through — so one object
 * defines every tunable exactly once.
 */

import Schema from '@deepseek-ai/schemastery'

import { normalizeWeights } from '../shared/math.ts'
import { DEFAULT_WEIGHTS, type EffortWeights, type TierId } from '../shared/types.ts'

/** The plugin configuration after normalization. */
export interface PluginConfig {
  enabled: boolean
  /** The tier a first step of a human message runs at. */
  firstTurnEffort: TierId
  /** The tier a step after a failed tool runs at. */
  toolErrorEffort: TierId
  log: boolean
  stochasticActive: boolean
  weights: EffortWeights
}

/** Values used when a key is absent from the config. */
export const DEFAULT_CONFIG: Readonly<PluginConfig> = Object.freeze({
  enabled: true,
  firstTurnEffort: 'max',
  toolErrorEffort: 'high',
  log: true,
  // OFF by default: the mode belongs to a SESSION, and a session that never
  // asked for sampling must keep the user's own tier. Defaulting this to `true`
  // turned every pre-existing conversation into a sampling one.
  stochasticActive: false,
  weights: DEFAULT_WEIGHTS,
})

/** Plugin configuration; also the settings-page form. */
export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .description('插件总开关；关闭后不介入任何请求。'),
  firstTurnEffort: Schema.string()
    .default('max')
    .description('用户新消息的第 1 步使用的推理档位（定方向、拆解任务）。'),
  toolErrorEffort: Schema.string()
    .default('high')
    .description('上一条工具调用报错或返回非 0 退出码时，下一步使用的推理档位。'),
  log: Schema.boolean()
    .default(true)
    .description('打印每次抽签结果，便于观察实际命中率。'),
  stochasticActive: Schema.boolean()
    .default(false)
    .description('新建会话是否默认进入 Stochastic 多档位采样（各会话可单独开关）。'),
  weights: Schema.dict(Schema.number().min(0))
    .default({ ...DEFAULT_WEIGHTS })
    .description('各档位权重，键名即模型声明的档位 ID（如 none / medium / high）。留空时对当前模型声明的全部档位自动等权；填写时按所填档位归一化，显式 0 表示该档位不参与抽签。'),
}).description('基于概率采样的动态思考控制器：每步按权重抽签决定推理档位。')

/**
 * Coerce partial or hand-edited config into a complete one.
 *
 * Tier ids are kept verbatim: the only real constraint is what the current model
 * advertises, and that list is not known here. A tier this model lacks is simply
 * resolved to the nearest one it does offer, or the selection is left alone.
 * @param raw - config from `cordis.patch.yml` or the settings page.
 * @returns a complete config.
 */
export function normalizeConfig(raw: unknown): PluginConfig {
  const value = (raw ?? {}) as Partial<Record<keyof PluginConfig, unknown>>
  const flag = (key: 'enabled' | 'log' | 'stochasticActive'): boolean => (typeof value[key] === 'boolean'
    ? value[key] as boolean
    : DEFAULT_CONFIG[key])
  const tier = (key: 'firstTurnEffort' | 'toolErrorEffort'): TierId => (typeof value[key] === 'string' && value[key] !== ''
    ? value[key] as string
    : DEFAULT_CONFIG[key])
  return {
    enabled: flag('enabled'),
    firstTurnEffort: tier('firstTurnEffort'),
    toolErrorEffort: tier('toolErrorEffort'),
    log: flag('log'),
    stochasticActive: flag('stochasticActive'),
    // A weight table is a WHOLE distribution: merging it into anything would
    // silently dilute `<tier>: 1` into `<tier>: 1 of 1.95`. Keys are kept verbatim
    // because a tier vocabulary belongs to the model, not to this plugin; an empty
    // table is meaningful ("no opinion" → equal weights over whatever the current
    // model advertises), so it is NOT replaced by invented tier names.
    weights: normalizeWeights(value.weights),
  }
}

/** The settings-form surface this bridge writes through. */
export interface ConfigForm {
  value?: Record<string, unknown>
  set?: (key: string, value: unknown) => void
}

/** The `configForms` service, as far as this plugin reads it. */
export interface ConfigForms {
  get?: (name: string) => ConfigForm | undefined
}

/** The parts of a plugin context the settings bridge reads. */
export interface SettingsHost {
  get?: (service: string) => unknown
  inject?: (deps: string[], callback: (scoped: SettingsHost) => unknown) => unknown
}

/** A writer that mirrors plugin-wide defaults into the settings form. */
export type ConfigWriter = (patch: Record<string, unknown>) => void

/** The keys the panel may write through the form. */
const WRITABLE = new Set(['enabled', 'firstTurnEffort', 'toolErrorEffort', 'log', 'stochasticActive', 'weights'])

/**
 * Mount the settings-form bridge and return its writer.
 *
 * The writer re-normalizes `{ ...config, ...form.value, ...patch }` and forwards
 * only the keys the patch names, so a hand-edited form value can never leak an
 * out-of-range weight into the settings row.
 * @param host - the plugin context.
 * @param config - the config this fiber was applied with.
 * @returns `(patch)` — writes the given keys to the form, ignoring the rest.
 */
export function mountSettingsBridge(host: SettingsHost, config: PluginConfig): ConfigWriter {
  const ns = (config as { ns?: string }).ns ?? 'stochastic-thinking'
  return (patch: Record<string, unknown>): void => {
    const form = (host.get?.('configForms') as ConfigForms | undefined)?.get?.(ns)
    if (form?.set === undefined) return
    const merged = normalizeConfig({ ...config, ...(form.value ?? {}), ...patch })
    for (const key of Object.keys(patch)) {
      if (!WRITABLE.has(key)) continue
      try {
        form.set(key, (merged as unknown as Record<string, unknown>)[key])
      } catch {
        // A closed form simply ignores the write.
      }
    }
  }
}
