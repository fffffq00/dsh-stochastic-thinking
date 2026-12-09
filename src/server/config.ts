/**
 * Plugin configuration, and the bridge into the settings form.
 *
 * Only MODEL-INDEPENDENT settings live here: which tiers a model offers and their
 * weights is per-model state and belongs in the state file, not in a plugin-wide
 * config that would carry one model's tier names to another.
 */

import Schema from '@deepseek-ai/schemastery'

import { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL, type WeightInitMode } from '../shared/types.ts'

export interface PluginConfig {
  enabled: boolean
  weightInitMode: WeightInitMode
  maxModels: number
  maxSessionsPerModel: number
  log: boolean
}


export { DEFAULT_MAX_MODELS, DEFAULT_MAX_SESSIONS_PER_MODEL }

export const DEFAULT_CONFIG: Readonly<PluginConfig> = Object.freeze({
  enabled: true,
  weightInitMode: 'equal',
  maxModels: DEFAULT_MAX_MODELS,
  maxSessionsPerModel: DEFAULT_MAX_SESSIONS_PER_MODEL,
  log: true,
})

export function positiveInt(value: unknown, fallback: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  const rounded = Math.floor(number)
  return rounded >= 1 ? rounded : fallback
}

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
 * Coerce partial or hand-edited config into a complete one. Tier ids and weight
 * tables are gone from this schema on purpose: they are per-model state, read from
 * the state file. A leftover value from an older `cordis.patch.yml` is simply
 * ignored rather than half-honored.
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
    maxModels: positiveInt(value.maxModels, DEFAULT_CONFIG.maxModels),
    maxSessionsPerModel: positiveInt(value.maxSessionsPerModel, DEFAULT_CONFIG.maxSessionsPerModel),
  }
}

interface ConfigForm {
  value?: Record<string, unknown>
  set?: (key: string, value: unknown) => void
}

interface ConfigForms {
  get?: (name: string) => ConfigForm | undefined
}

export interface SettingsHost {
  get?: (service: string) => unknown
  inject?: (deps: string[], callback: (scoped: SettingsHost) => unknown) => unknown
}

/** A writer that mirrors plugin-wide defaults into the settings form. */
type ConfigWriter = (patch: Record<string, unknown>) => void

const WRITABLE = new Set(['enabled', 'weightInitMode', 'maxModels', 'maxSessionsPerModel', 'log'])

/**
 * Mount the settings-form bridge and return its writer. The writer re-normalizes
 * `{ ...config, ...form.value, ...patch }` and forwards only the keys the patch
 * names, so a hand-edited form value can never leak an out-of-range weight into
 * the settings row.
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
