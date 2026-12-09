/**
 * The one-line decision log, and how it reaches the host's logger.
 *
 * DSH plugins never write to stdout: they call `ctx.logger(name)`, and the
 * LoggerService routes each record to the registered exporters. The CLI exports
 * only `warn`/`error` to the terminal, so an `info` line lands in the logger's
 * ring buffer instead of scrolling the console on every keystroke.
 */

import { LOG_PREFIX, type StatsSnapshot, type ThinkingDecision, type TierId, type WeightedDecision } from '../shared/types.ts'

/** A function that prints one finished log line. */
export type Sink = (line: string) => void

/** The Cordis logger this plugin writes through. */
export interface PluginLogger {
  info(format: unknown, ...args: unknown[]): void
  warn(format: unknown, ...args: unknown[]): void
  error(format: unknown, ...args: unknown[]): void
  debug(format: unknown, ...args: unknown[]): void
}

/**
 * The logger used when the host does not expose `ctx.logger` (unit tests, a
 * stripped-down composition). It intentionally does nothing: a plugin that
 * cannot reach the logger must stay silent rather than fall back to stdout.
 */
export const SILENT_LOGGER: PluginLogger = Object.freeze({
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
})

/** The shape of Cordis' `ctx.logger` that this plugin uses. */
export interface LoggerServiceLike {
  (name?: string): PluginLogger | undefined
}

/** The parts of a plugin context {@link pluginLogger} reads. */
export interface LoggerHost {
  logger?: unknown
  get?: (service: string) => unknown
}

/**
 * Resolve `ctx.logger(name)` for this plugin fiber.
 * @param host - the plugin context.
 * @param name - the logger name shown with every record.
 * @returns the named facade, or undefined when the host has no logger.
 */
export function pluginLogger(host: LoggerHost, name: string): PluginLogger | undefined {
  // `ctx.logger` is a Cordis injectable getter: reading it on a fiber that did not
  // declare `logger` in `inject` THROWS, so the probe itself must be guarded.
  // `ctx.get('logger')` is the supported path and answers `undefined` instead.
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

/**
 * Render the one-line decision log.
 * @param decision - the draw.
 * @param applied - effort actually written to the selection, when known.
 * @returns a single log line, e.g. `[stochastic-thinking] 🎲 roll=0.07 -> high (10%)`.
 */
export function formatDecision(decision: ThinkingDecision | WeightedDecision, applied?: TierId): string {
  const roll = decision.roll.toFixed(2)
  const target = typeof applied === 'string' && applied !== decision.effort ? ` [${applied}]` : ''
  if (decision.reason === 'unsupported') {
    return `${LOG_PREFIX} no advertised reasoning effort for this route -> selection untouched`
  }
  if (decision.reason !== 'sample') {
    const why = decision.reason === 'first-step' ? '首步' : '工具报错'
    return `${LOG_PREFIX} 🎲 roll=${roll} -> ${decision.effort} [${why}]${target}`
  }
  const share = typeof decision.probability === 'number' ? ` (${(decision.probability * 100).toFixed(0)}%)` : ''
  return `${LOG_PREFIX} 🎲 roll=${roll} -> ${decision.effort ?? '-'}${share}${target}`
}

/**
 * Build the best-effort printer of this plugin fiber.
 * @param enabled - the `log` config switch.
 * @param logger - the `ctx.logger(name)` facade from the host.
 * @returns a sink that never throws and never writes to stdout.
 */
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

/**
 * Build a WARNING sink that ignores the `log` config switch.
 *
 * `log` is a debugging aid: a broken counter is not. Reporting the latter must
 * therefore not depend on the former, or the default configuration silently
 * hides exactly the failures nobody can see any other way.
 * @param logger - the `ctx.logger(name)` facade from the host.
 * @returns a sink that never throws and never writes to stdout.
 */
export function createWarning(logger?: PluginLogger): Sink {
  const target = logger ?? SILENT_LOGGER
  return (line: string): void => {
    try {
      target.warn('%s', line)
    } catch {
      // A disposed logger must never fail a model step.
    }
  }
}

/** Running counters behind both the log and the browser card. */
export interface StatsRecorder {
  /** Count one draw. */
  record(decision: ThinkingDecision): void
  /** Forget every earlier draw (config reload, or an explicit reset). */
  reset(): void
  /** @returns a detached, JSON-safe reading. */
  snapshot(): StatsSnapshot
}

/**
 * Running counters behind both the log and the browser pill.
 * @returns a recorder with `record()`, `reset()` and `snapshot()`.
 */
export function createStats(): StatsRecorder {
  let draws = 0
  let think = 0
  let skip = 0
  const reasons: Record<string, number> = { sample: 0, 'first-step': 0, 'tool-error': 0 }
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
