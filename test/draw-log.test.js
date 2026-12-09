/**
 * Draw records live in the SESSION LOG and are folded back by a SESSION
 * PROJECTION, which is exactly how the host's own step counts survive a restart.
 *
 * Two layers are pinned here:
 *
 * 1. **The record.** Every draw is written through `appendPluginRecord`, the only
 *    writer that stamps the `ignorable: true` envelope marker. `Session.append()`
 *    builds its envelope from surface metadata only and silently drops anything
 *    else, so a record written through it lands WITHOUT the marker — and the
 *    persistence reader then refuses to interpret the whole log, because an
 *    unknown required event may change how the rest is read. One plugin counter
 *    must never brick a conversation, so there is no fallback writer at all.
 *
 * 2. **The fold.** `applyHitEvent` is the projection's pure transition: it
 *    returns the SAME reference for an event it does not own, which is what keeps
 *    the framework from doing downstream work on every unrelated event.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  PROJECTION_KEY,
  RECORD_TYPE,
  appendDraw,
  applyHitEvent,
  drawOf,
  drawsOf,
  emptyHitState,
  foldDraws,
  hitStateSchema,
  hitsOf,
  isDrawEvent,
  parseHitState,
  withRecordWriter,
} from '../dist/index.js'

/**
 * A session double that mimics the REAL host: `appendPluginRecord` is a free
 * function in the `@deepseek-ai/dsh-session` module, never a method on the
 * `Session` instance. Only `append()` lives on the instance, and it silently
 * drops a third argument — which is exactly how a record once landed without the
 * `ignorable` marker and made the reader refuse the whole log.
 */
function hostModule() {
  const events = []
  const module = {
    events,
    appendPluginRecord(session, type, data) {
      events.push({ type, data, ignorable: true })
      return events.length - 1
    },
  }
  const session = {
    id: 's1',
    append(type, data) {
      events.push({ type, data })
    },
  }
  return { module, session, events }
}

/** Fold a list of committed events the way the projection framework would. */
function fold(events) {
  return events.reduce((state, event) => applyHitEvent(state, event), emptyHitState())
}

test('a draw is written as an ignorable plugin record', () => {
  const { module, session, events } = hostModule()
  withRecordWriter(session, module.appendPluginRecord)
  assert.equal(appendDraw(session, { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.4, at: 100 }), undefined)
  assert.equal(events.length, 1)
  const [event] = events
  assert.equal(event.type, RECORD_TYPE)
  assert.equal(event.type, 'plugin:dsh-stochastic-thinking/draw')
  // A record without this marker makes the persistence reader REFUSE the log, so
  // this assertion is the regression guard for the whole feature.
  assert.equal(event.ignorable, true)
  // It is NOT a surface event, so it can never become a model message.
  assert.equal('surfaceOp' in event, false)
})

test('the host writer is a free function, never a session method', () => {
  // The original bug: the plugin called `session.appendPluginRecord(...)`, which
  // does not exist on a real Session, so every write returned early and the
  // breakdown was empty after each restart.
  const { module, session, events } = hostModule()
  assert.equal(typeof session.appendPluginRecord, 'undefined', 'the host Session has no such method')
  assert.equal(appendDraw(session, { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }), 'session carries no plugin-record writer')
  assert.deepEqual(events, [], 'nothing may reach a log that cannot mark it ignorable')
  withRecordWriter(session, module.appendPluginRecord)
  assert.equal(appendDraw(session, { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }), undefined)
  assert.equal(events.length, 1)
})

test('the writer is attached without becoming part of the session shape', () => {
  const { module, session } = hostModule()
  withRecordWriter(session, module.appendPluginRecord)
  assert.deepEqual(Object.keys(session), ['id', 'append'], 'the writer stays out of enumeration')
  assert.deepEqual(JSON.parse(JSON.stringify(session)), { id: 's1' }, 'and out of any serialization')
})

test('a write failure is reported instead of swallowed', () => {
  const session = {}
  withRecordWriter(session, () => { throw new Error('log closed') })
  assert.equal(appendDraw(session, { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }), 'log closed')
})

test('an unequipped session reports why it cannot record', () => {
  const draw = { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }
  assert.equal(appendDraw(undefined, draw), 'session carries no plugin-record writer')
  assert.equal(appendDraw({}, draw), 'session carries no plugin-record writer')
  // Equipping with something that is not a function changes nothing.
  assert.equal(appendDraw(withRecordWriter({}, undefined), draw), 'session carries no plugin-record writer')
})

test('a written record reads back with the same fields', () => {
  const { module, session, events } = hostModule()
  withRecordWriter(session, module.appendPluginRecord)
  appendDraw(session, { modelKey: 'p/m', effort: 'low', reason: 'first-step', roll: 0.12, at: 42 })
  const draws = drawsOf(events)
  assert.equal(draws.length, 1)
  assert.deepEqual(draws[0], { modelKey: 'p/m', effort: 'low', reason: 'first-step', roll: 0.12, at: 42 })
})

test('other events in the log are ignored', () => {
  const { module, session, events } = hostModule()
  session.append('step/end', {})
  withRecordWriter(session, module.appendPluginRecord)
  appendDraw(session, { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.5, at: 1 })
  session.append('assistant/message', {})
  assert.equal(drawsOf(events).length, 1)
  assert.equal(isDrawEvent({ type: 'step/end' }), false)
  assert.equal(isDrawEvent(events[1]), true)
})

test('a malformed record is rejected instead of trusted', () => {
  assert.equal(drawOf(undefined), undefined)
  assert.equal(drawOf(null), undefined)
  assert.equal(drawOf({ effort: 'high' }), undefined, 'a record with no model key is not usable')
  assert.deepEqual(drawOf({ modelKey: 'p/m', effort: 7, roll: 'x' }), {
    modelKey: 'p/m',
    effort: null,
    reason: null,
    roll: null,
    at: 0,
  })
})

test('the projection key is stable', () => {
  // A key is a persisted contract: changing it orphans every checkpoint.
  assert.equal(PROJECTION_KEY, 'dshStochasticThinking')
})

test('the fold returns the same reference for an event it does not own', () => {
  const state = emptyHitState()
  assert.equal(applyHitEvent(state, { type: 'step/end', data: {} }), state, 'unrelated events cost nothing')
  assert.equal(applyHitEvent(state, { type: RECORD_TYPE, data: { nope: true } }), state, 'a malformed record is ignored')
  const next = applyHitEvent(state, { type: RECORD_TYPE, data: { modelKey: 'p/m', effort: 'high', at: 5 } })
  assert.notEqual(next, state)
})

test('the fold accumulates per model and orders models most-recently-used first', () => {
  const state = fold([
    { type: RECORD_TYPE, data: { modelKey: 'p/a', effort: 'low', reason: 'sample', roll: 0.1, at: 10 } },
    { type: RECORD_TYPE, data: { modelKey: 'p/a', effort: 'low', reason: 'sample', roll: 0.2, at: 20 } },
    { type: RECORD_TYPE, data: { modelKey: 'p/b', effort: 'high', reason: 'sample', roll: 0.3, at: 30 } },
  ])
  const hits = hitsOf('s1', state)
  assert.equal(hits.sessionId, 's1')
  assert.equal(hits.models.length, 2)
  assert.equal(hits.models[0].modelKey, 'p/b', 'the model used last comes first')
  assert.deepEqual(hits.models[0].tiers, { high: 1 })
  assert.deepEqual(hits.models[1].tiers, { low: 2 })
  assert.equal(hits.models[1].draws, 2)
})

test('folding the same log twice is idempotent', () => {
  const events = [
    { type: RECORD_TYPE, data: { modelKey: 'p/m', effort: 'high', at: 1 } },
    { type: RECORD_TYPE, data: { modelKey: 'p/m', effort: 'low', at: 2 } },
  ]
  assert.deepEqual(fold(events), fold(events))
  assert.deepEqual(hitsOf('s', fold(events)).models[0].tiers, { low: 1, high: 1 })
})

test('a checkpointed state is validated before it seeds a fold', () => {
  assert.deepEqual(parseHitState(undefined), emptyHitState())
  assert.deepEqual(parseHitState({ models: 'nope' }), emptyHitState())
  assert.deepEqual(parseHitState({ models: [{ modelKey: '', tiers: { high: 1 } }] }), emptyHitState(), 'no model key')
  assert.deepEqual(parseHitState({ models: [{ modelKey: 'p/m', tiers: {} }] }), emptyHitState(), 'no draws')
  const parsed = parseHitState({
    models: [
      { modelKey: 'p/old', tiers: { high: 1 }, draws: 1, lastAt: 10 },
      { modelKey: 'p/new', tiers: { low: 2, junk: 'x' }, draws: 2, lastAt: 20 },
    ],
  })
  assert.equal(parsed.models[0].modelKey, 'p/new', 'checkpoint order is normalized')
  assert.deepEqual(parsed.models[0].tiers, { low: 2 }, 'a non-numeric count is dropped')
  // The schema object is what the framework calls, so both faces must agree.
  assert.deepEqual(hitStateSchema.parse({ models: [] }), emptyHitState())
  assert.deepEqual(hitStateSchema.safeParse({ models: [] }).data, emptyHitState())
})

test('folding a log reproduces the standalone breakdown', () => {
  const draws = [
    { modelKey: 'p/a', effort: 'low', reason: 'sample', roll: 0.1, at: 10 },
    { modelKey: 'p/a', effort: 'low', reason: 'sample', roll: 0.2, at: 20 },
    { modelKey: 'p/b', effort: 'high', reason: 'sample', roll: 0.3, at: 30 },
  ]
  const direct = foldDraws('s1', draws)
  const projected = hitsOf('s1', fold(draws.map((data) => ({ type: RECORD_TYPE, data }))))
  assert.deepEqual(projected.models.map((m) => m.modelKey), direct.models.map((m) => m.modelKey))
  assert.deepEqual(projected.models.map((m) => m.tiers), direct.models.map((m) => m.tiers))
})
