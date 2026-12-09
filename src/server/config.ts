/**
 * Plugin configuration, and the bridge into the settings form.
 *
 * Only MODEL-INDEPENDENT settings live here: which tier a model offers, and what
 * its weights are, is per-model state and belongs in the state file, not in a
 * plugin-wide config that would carry one model's tier names to another.
 */

import Schema from '@deepseek-ai/schemastery'

import { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL, type WeightInitMode } from '../shared/types.ts'

/** The plugin configuration after normalization. */
export interface PluginConfig {
  enabled: boolean
  /** How a model with no stored profile initializes its weights. */
  weightInitMode: WeightInitMode
  /** How many model records the state file keeps. */
  maxModels: number
  /** How many conversation overrides each model keeps. */
  maxSessionsPerModel: number
  log: boolean
}


/** Values used when a key is absent from the config. */
export { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL }

/** Values used when a key is absent from the config. */
export const DEFAULT_CONFIG: Readonly<PluginConfig> = Object.freeze({
  enabled: true,
  weightInitMode: 'equal',
  maxModels: DEFAULT_MAX_MODELS,
  maxSessionsPerModel: DEFAULT_MAX_SESSIONS_PER_MODEL,
  log: true,
})

/**
 * Coerce one capacity setting into a positive integer.
 * @param value - a candidate from the config.
 * @param fallback - the value used when it is not a usable number.
 * @returns a positive integer.
 */
export function positiveInt(value: unknown, fallback: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  const rounded = Math.floor(number)
  return rounded >= 1 ? rounded : fallback
}

/** Plugin configuration; also the settings-page form. */
export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .description('插件总开关；关闭后不介入任何请求。'),
  weightInitMode: Schema.union(['equal', 'random'])
    .default('equal')
    .description('某个模型还没有任何保存过的配置时，初始权重的算法：equal = 该模型支持的档位等权；random = 在该模型的档位里随机取权重。'),
  maxModels: Schema.number()
    .default(DEFAULT_MAX_MODELS)
    .min(1)
    .description('最多保留多少个模型的配置。超出时在启动加载后按最近使用时间淘汰最旧的模型（连带其名下所有对话记录）。'),
  maxSessionsPerModel: Schema.number()
    .default(DEFAULT_MAX_SESSIONS_PER_MODEL)
    .min(1)
    .description('每个模型名下最多保留多少个对话的覆盖记录。超出时在启动加载后按时间淘汰最旧的对话。'),
  log: Schema.boolean()
    .default(true)
    .description('打印每次抽签结果，便于观察实际命中率。'),
}).description('基于概率采样的动态思考控制器：每步按权重抽签决定推理档位。')

/**
 * Coerce partial or hand-edited config into a complete one.
 *
 * Tier ids and weight tables are gone from this schema on purpose: they are
 * per-model state, read from the state file. A leftover value from an older
 * `cordis.patch.yml` is simply ignored rather than half-honored.
 * @param raw - config from `cordis.patch.yml` or the settings page.
 * @returns a complete config.
 */
export function normalizeConfig(raw: unknown): PluginConfig {
  const value = (raw ?? {}) as Partial<Record<keyof PluginConfig, unknown>>
  const flag = (key: 'enabled' | 'log'): boolean => (typeof value[key] === 'boolean'
    ? value[key] as boolean
    : DEFAULT_CONFIG[key])
  const mode = value.weightInitMode
  return {
    enabled: flag('enabled'),
    log: flag('log'),
    weightInitMode: mode === 'equal' || mode === 'random'
      ? mode
      : DEFAULT_CONFIG.weightInitMode,
    // A capacity of 0 or a fraction would either disable storage or behave
    // unpredictably, so anything below 1 falls back to the documented default.
    maxModels: positiveInt(value.maxModels, DEFAULT_CONFIG.maxModels),
    maxSessionsPerModel: positiveInt(value.maxSessionsPerModel, DEFAULT_CONFIG.maxSessionsPerModel),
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
const WRITABLE = new Set(['enabled', 'weightInitMode', 'maxModels', 'maxSessionsPerModel', 'log'])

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
