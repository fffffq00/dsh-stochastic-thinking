/**
 * The one-line decision log, and how it reaches the host's logger.
 *
 * DSH plugins never write to stdout: they call `ctx.logger(name)`. The CLI
 * exports only `warn`/`error` to the terminal, so an `info` line lands in the
 * logger's ring buffer instead of scrolling the console on every keystroke.
 */

import { LOG_PREFIX, type StatsSnapshot, type ThinkingDecision, type TierId, type WeightedDecision } from '../shared/types.ts'

export type Sink = (line: string) => void

export interface PluginLogger {
  info(format: unknown, ...args: unknown[]): void
  warn(format: unknown, ...args: unknown[]): void
  error(format: unknown, ...args: unknown[]): void
  debug(format: unknown, ...args: unknown[]): void
}

/**
 * The logger used when the host does not expose `ctx.logger`. It intentionally
 * does nothing: a plugin that cannot reach the logger must stay silent rather
 * than fall back to stdout.
 */
export const SILENT_LOGGER: PluginLogger = Object.freeze({
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
})

interface LoggerServiceLike {
  (name?: string): PluginLogger | undefined
}

interface LoggerHost {
  logger?: unknown
  get?: (service: string) => unknown
}

export function pluginLogger(host: LoggerHost, name: string): PluginLogger | undefined {
  // `ctx.logger` is a Cordis injectable getter: reading it on a fiber that did not
  // declare `logger` in `inject` THROWS, so the probe itself must be guarded.
  const direct = (() => {
    try {
      return host.logger
    } catch {
      return undefined
    }
  })()
  const service = typeof direct === 'function'
    ? (direct as LoggerServiceLike)
    : (() => {
      try {
        const fetched = host.get?.('logger')
        return typeof fetched === 'function' ? (fetched as LoggerServiceLike) : undefined
      } catch {
        // An undeclared service throws; that is the "no logger" answer.
        return undefined
      }
    })()
  if (service === undefined) return undefined
  try {
    const logger = service(name)
    return typeof logger === 'object' && logger !== null ? logger : undefined
  } catch {
    // A disposed or partially built context simply has no logger yet.
    return undefined
  }
}

/** Render the one-line decision log. */
export function formatDecision(decision: ThinkingDecision | WeightedDecision, applied?: TierId): string {
  const roll = decision.roll.toFixed(2)
  const target = typeof applied === 'string' && applied !== decision.effort ? ` [${applied}]` : ''
  if (decision.reason === 'unsupported') {
    return `${LOG_PREFIX} no advertised reasoning effort for this route -> selection untouched`
  }
  if (decision.reason !== 'sample') {
    // Every forced reason names itself: a guard step mislabelled as a tool error
    // would send the reader looking for a failure that never happened.
    const why = decision.reason === 'first-step'
      ? '首步'
      : decision.reason === 'pity' ? '保底' : '工具报错'
    return `${LOG_PREFIX} 🎲 roll=${roll} -> ${decision.effort} [${why}]${target}`
  }
  const share = typeof decision.probability === 'number' ? ` (${(decision.probability * 100).toFixed(0)}%)` : ''
  return `${LOG_PREFIX} 🎲 roll=${roll} -> ${decision.effort ?? '-'}${share}${target}`
}

/** Build the best-effort printer of this plugin fiber: never throws, never prints. */
export function createLogger(enabled: boolean, logger?: PluginLogger): Sink {
  const target = logger ?? SILENT_LOGGER
  return (line: string): void => {
    if (!enabled) return
    try {
      target.info('%s', line)
    } catch {
      // A disposed logger must never fail a model step.
    }
  }
}

/** Running counters behind both the log and the browser card. */
export interface StatsRecorder {
  record(decision: ThinkingDecision): void
  /** Forget every earlier draw (config reload, or an explicit reset). */
  reset(): void
  snapshot(): StatsSnapshot
}

export function createStats(): StatsRecorder {
  let draws = 0
  let think = 0
  let skip = 0
  const reasons: Record<string, number> = { sample: 0, 'first-step': 0, 'tool-error': 0, pity: 0 }
  const tiers: Record<string, number> = {}
  return {
    record(decision) {
      draws += 1
      reasons[decision.reason] = (reasons[decision.reason] ?? 0) + 1
      if (decision.think) think += 1
      else skip += 1
      const tier = typeof decision.effort === 'string' ? decision.effort : 'unknown'
      tiers[tier] = (tiers[tier] ?? 0) + 1
    },
    reset() {
      draws = 0
      think = 0
      skip = 0
      for (const key of Object.keys(reasons)) reasons[key] = 0
      for (const key of Object.keys(tiers)) delete tiers[key]
    },
    snapshot() {
      return {
        draws,
        think,
        skip,
        hitRate: draws === 0 ? null : think / draws,
        reasons: { ...reasons },
        tiers: { ...tiers },
      }
    },
  }
}
