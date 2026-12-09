/**
 * Draw records live in the SESSION LOG, which is why the hit breakdown survives a
 * restart. The host's own step counts work exactly this way: `dsh-session-stats`
 * is a pure fold over the log, and the log is what DSH persists per conversation.
 *
 * These tests pin the three properties that matter:
 *
 * 1. every draw is appended under the `plugin:` namespace as an IGNORABLE event,
 *    so it never reaches the model-visible surface and a reader may skip it;
 * 2. a log folded back in reproduces the breakdown exactly;
 * 3. replaying never overwrites counters the live process already accumulated.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RECORD_TYPE,
  appendDraw,
  createSessionStore,
  drawOf,
  drawsOf,
  foldDraws,
  isDrawEvent,
  replayDraws,
} from '../dist/index.js'

/** A session double that records what it is asked to append. */
function sessionLog() {
  const events = []
  return {
    events,
    append(type, data, opts) {
      events.push({ type, data, ...(opts?.ignorable === true ? { ignorable: true } : {}) })
      return events[events.length - 1]
    },
  }
}

test('a draw is appended under the plugin namespace as an ignorable record', () => {
  const session = sessionLog()
  const ok = appendDraw(session, { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.4, at: 100 })
  assert.equal(ok, true)
  assert.equal(session.events.length, 1)
  const [event] = session.events
  assert.equal(event.type, RECORD_TYPE)
  assert.equal(event.type, 'plugin:dsh-stochastic-thinking/draw')
  // `ignorable` is the host's compatibility marker: a reader may skip it without
  // changing how the rest of the log is interpreted, which is true of a counter.
  assert.equal(event.ignorable, true)
  // It is NOT a surface event, so it can never become a model message.
  assert.equal('surfaceOp' in event, false)
})

test('appending never throws, even on a session that cannot accept writes', () => {
  assert.equal(appendDraw(undefined, { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }), false)
  assert.equal(appendDraw({}, { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }), false)
  assert.equal(appendDraw({ append() { throw new Error('log closed') } }, { modelKey: 'p/m', effort: null, reason: null, roll: null, at: 0 }), false)
})

test('a written record reads back with the same fields', () => {
  const session = sessionLog()
  appendDraw(session, { modelKey: 'p/m', effort: 'low', reason: 'first-step', roll: 0.12, at: 42 })
  const draws = drawsOf(session.events)
  assert.equal(draws.length, 1)
  assert.deepEqual(draws[0], { modelKey: 'p/m', effort: 'low', reason: 'first-step', roll: 0.12, at: 42 })
})

test('other events in the log are ignored', () => {
  const session = sessionLog()
  session.append('step/end', {})
  appendDraw(session, { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.5, at: 1 })
  session.append('assistant/message', {})
  assert.equal(drawsOf(session.events).length, 1)
  assert.equal(isDrawEvent({ type: 'step/end' }), false)
  assert.equal(isDrawEvent(session.events[1]), true)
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

test('folding a log reproduces the per-model breakdown', () => {
  const hits = foldDraws('s1', [
    { modelKey: 'p/a', effort: 'low', reason: 'sample', roll: 0.1, at: 10 },
    { modelKey: 'p/a', effort: 'low', reason: 'sample', roll: 0.2, at: 20 },
    { modelKey: 'p/b', effort: 'high', reason: 'sample', roll: 0.3, at: 30 },
  ])
  assert.equal(hits.sessionId, 's1')
  assert.equal(hits.models.length, 2)
  // Most recently drawn model first.
  assert.equal(hits.models[0].modelKey, 'p/b')
  assert.deepEqual(hits.models[0].tiers, { high: 1 })
  assert.deepEqual(hits.models[1].tiers, { low: 2 })
  assert.equal(hits.models[1].draws, 2)
})

test('a restarted process restores the breakdown from the log', () => {
  const session = sessionLog()
  // Draws made by the "previous run".
  appendDraw(session, { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.1, at: 10 })
  appendDraw(session, { modelKey: 'p/m', effort: 'low', reason: 'sample', roll: 0.2, at: 20 })
  appendDraw(session, { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.3, at: 30 })

  // A fresh store, as after a restart.
  const store = createSessionStore()
  assert.deepEqual(store.hits('conv-1').models, [], 'nothing in memory yet')
  const restored = replayDraws(store, 'conv-1', { snapshotEvents: () => session.events })
  assert.equal(restored, 3)
  const hits = store.hits('conv-1')
  assert.deepEqual(hits.models[0].tiers, { high: 2, low: 1 })
  assert.equal(hits.models[0].draws, 3)
})

test('replay works through the legacy and plain-array readers too', () => {
  const events = [
    { type: RECORD_TYPE, data: { modelKey: 'p/m', effort: 'max', reason: 'sample', roll: 0.1, at: 5 } },
  ]
  const viaEvents = createSessionStore()
  assert.equal(replayDraws(viaEvents, 's', { events: () => events }), 1)
  assert.deepEqual(viaEvents.hits('s').models[0].tiers, { max: 1 })

  const viaLog = createSessionStore()
  assert.equal(replayDraws(viaLog, 's', { log: events }), 1)
  assert.deepEqual(viaLog.hits('s').models[0].tiers, { max: 1 })
})

test('replaying never overwrites draws the live process already made', () => {
  const store = createSessionStore()
  store.patch('conv-1', 'p/m', { record: { effort: 'low', reason: 'sample', roll: 0.1 } })
  const live = store.hits('conv-1')
  assert.deepEqual(live.models[0].tiers, { low: 1 })

  // A stale log that also holds the pre-restart history must not clobber it.
  replayDraws(store, 'conv-1', {
    log: [
      { type: RECORD_TYPE, data: { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.1, at: 1 } },
      { type: RECORD_TYPE, data: { modelKey: 'p/m', effort: 'high', reason: 'sample', roll: 0.2, at: 2 } },
    ],
  })
  assert.deepEqual(store.hits('conv-1').models[0].tiers, { low: 1 }, 'the live counters win')
})

test('replay tolerates a session it cannot read', () => {
  const store = createSessionStore()
  assert.equal(replayDraws(store, 's', undefined), 0)
  assert.equal(replayDraws(store, 's', {}), 0)
  assert.equal(replayDraws(store, 's', { snapshotEvents() { throw new Error('busy') } }), 0)
  assert.equal(replayDraws(store, '', { log: [] }), 0)
  assert.deepEqual(store.hits('s').models, [])
})
