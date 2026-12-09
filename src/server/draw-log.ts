/**
 * Draw records carried INSIDE the session log.
 *
 * The hit breakdown has to survive a restart, and the only durable per-session
 * artifact DSH owns is the session log itself. The host's own statistics work the
 * same way: `dsh-session-stats` is a pure fold over `step/end` events, which is
 * why step counts reappear after a restart while anything held in a plugin's
 * memory does not.
 *
 * So each draw is appended as an IGNORABLE event under the `plugin:` namespace:
 *
 * - `ignorable: true` tells a reader that skipping this record cannot change how
 *   the rest of the log is interpreted, which is exactly true here — a lost draw
 *   only costs a counter.
 * - the `plugin:` prefix keeps it out of `SessionEventMap`, so it never reaches
 *   the model-visible surface and never becomes a message.
 * - fork and resume carry the log with them, so the breakdown follows the
 *   conversation rather than living beside it.
 *
 * The record is also kept in memory, because the in-flight turn must not depend
 * on a log read for every step.
 */

import type { SessionTierHits } from '../shared/types.ts'

/** The record name. `plugin:` + slash-separated segments, per the host grammar. */
export const RECORD_TYPE = 'plugin:dsh-stochastic-thinking/draw'

/** One draw, as it is written into the log. */
export interface DrawEvent {
  /** `provider/model` the step ran on. */
  modelKey: string
  /** The tier the step actually ran at, or null when nothing was selected. */
  effort: string | null
  /** Why it ran there: `sample`, `first-step` or `tool-error`. */
  reason: string | null
  /** The roll that produced it, for the record. */
  roll: number | null
  /** Unix epoch milliseconds, so a restored log can be ordered. */
  at: number
}

/**
 * The writer signature this plugin uses.
 *
 * The record is committed by the FREE FUNCTION `appendPluginRecord(session, type,
 * data)` exported by `@deepseek-ai/dsh-session` — NOT by a method on `Session`.
 * The instance only has `append()`, whose envelope is built from
 * `surfaceOp`/`sourceEventSeqs` and which silently drops everything else, so a
 * record written through it lands WITHOUT the `ignorable` marker. The reader then
 * sees an unknown type with no marker and refuses to interpret the whole log —
 * one plugin counter would brick a conversation.
 */
export type RecordWriter = (session: unknown, type: string, data: unknown) => unknown

/** Name of the only writer that marks a record ignorable. */
export const RECORD_WRITER = 'appendPluginRecord'

/** The non-enumerable property {@link withRecordWriter} installs. */
const WRITER_KEY = Symbol.for('dsh-stochastic-thinking/appendPluginRecord')

/**
 * Resolve the writer from the host module.
 *
 * The plugin must not `import '@deepseek-ai/dsh-session'` itself: a plugin bundle
 * is resolved from its own install tree, where host packages are absent, and the
 * `ERR_MODULE_NOT_FOUND` would be swallowed into the same silent no-op this
 * function exists to end. The live `Session` object therefore carries the
 * reference — `withRecordWriter()` attaches it to the session this plugin is
 * already holding, from the one module instance the host loaded.
 * @param session - the session to write to.
 * @returns the writer, or undefined when this session was never equipped.
 */
function writerOf(session: unknown): RecordWriter | undefined {
  const attached = (session as { [WRITER_KEY]?: unknown } | undefined)?.[WRITER_KEY]
  return typeof attached === 'function' ? (attached as RecordWriter) : undefined
}

/**
 * Equip one session with the host's plugin-record writer.
 *
 * Attaching to the session (instead of importing the package) keeps the plugin
 * dependency-free and makes the writer impossible to forget: every later
 * {@link appendDraw} on that session finds it.
 * @param session - the live session object.
 * @param write - the host's `appendPluginRecord` function.
 * @returns the same session, for chaining.
 */
export function withRecordWriter<T>(session: T, write: unknown): T {
  if (session === null || typeof session !== 'object') return session
  if (typeof write !== 'function') return session
  try {
    Object.defineProperty(session, WRITER_KEY, {
      value: write,
      enumerable: false,
      configurable: true,
      writable: true,
    })
  } catch {
    // A frozen session simply keeps no writer; `appendDraw` then reports failure.
  }
  return session
}

/**
 * Append one draw to the session log.
 *
 * A failure is REPORTED, not swallowed: a counter that silently stops counting is
 * exactly the bug this function was rewritten for. The caller decides what to do
 * with the report — the step itself still proceeds either way.
 * @param session - the session whose log receives the record.
 * @param event - the draw.
 * @returns undefined on success, or a short reason the record was not committed.
 */
export function appendDraw(session: unknown, event: DrawEvent): string | undefined {
  const write = writerOf(session)
  if (write === undefined) return 'session carries no plugin-record writer'
  try {
    write(session, RECORD_TYPE, event)
    return undefined
  } catch (error) {
    return (error as Error | undefined)?.message ?? String(error)
  }
}

/** Whether an event is one of this plugin's draw records. */
export function isDrawEvent(event: unknown): event is { type: string; data: unknown } {
  return (event as { type?: unknown } | undefined)?.type === RECORD_TYPE
}

/**
 * Validate one restored payload.
 *
 * A record in the log was written by whatever build of this plugin ran then, so
 * the owner validates rather than trusting it.
 * @param data - the raw payload.
 * @returns the draw, or undefined when the payload is not one.
 */
export function drawOf(data: unknown): DrawEvent | undefined {
  const raw = data as Partial<DrawEvent> | undefined
  if (raw === null || typeof raw !== 'object') return undefined
  if (typeof raw.modelKey !== 'string' || raw.modelKey === '') return undefined
  return {
    modelKey: raw.modelKey,
    effort: typeof raw.effort === 'string' ? raw.effort : null,
    reason: typeof raw.reason === 'string' ? raw.reason : null,
    roll: typeof raw.roll === 'number' ? raw.roll : null,
    at: typeof raw.at === 'number' ? raw.at : 0,
  }
}

/**
 * Fold a stream of draw records into the per-model breakdown.
 *
 * Models are ordered by their most recent draw, so the model the conversation is
 * actually using appears first. Tiers inside a model are ordered heaviest-first,
 * which is how the popover reads them.
 * @param events - draw records in log order.
 * @returns the breakdown.
 */
export function foldDraws(sessionId: string, events: ReadonlyArray<DrawEvent>): SessionTierHits {
  const perModel = new Map<string, Map<string, number>>()
  const lastAt = new Map<string, number>()
  for (const event of events) {
    const tiers = perModel.get(event.modelKey) ?? new Map<string, number>()
    if (event.effort !== null) tiers.set(event.effort, (tiers.get(event.effort) ?? 0) + 1)
    perModel.set(event.modelKey, tiers)
    lastAt.set(event.modelKey, Math.max(lastAt.get(event.modelKey) ?? 0, event.at))
  }
  const models = [...perModel.entries()]
    .sort((left, right) => (lastAt.get(right[0]) ?? 0) - (lastAt.get(left[0]) ?? 0))
    .map(([modelKey, tiers]) => ({
      modelKey,
      tiers: Object.fromEntries(tiers),
      draws: [...tiers.values()].reduce((sum, count) => sum + count, 0),
    }))
  return { sessionId, models }
}

/**
 * Read every draw record out of a restored session log.
 * @param events - the session's events, oldest first.
 * @returns the draws in log order.
 */
export function drawsOf(events: ReadonlyArray<unknown>): DrawEvent[] {
  const draws: DrawEvent[] = []
  for (const event of events) {
    if (!isDrawEvent(event)) continue
    const draw = drawOf((event as { data: unknown }).data)
    if (draw !== undefined) draws.push(draw)
  }
  return draws
}
