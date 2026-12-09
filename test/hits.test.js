/**
 * The hit breakdown is a projection over `model/selection`.
 *
 * The plugin already persists every tier it applies: it writes the selection
 * through `agent.model.select()`, which appends a `model/selection` event. So the
 * breakdown needs no plugin-owned record â€?folding that event is enough, and the
 * framework replays it on resume, which is what keeps the counts across a restart.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PROJECTION_KEY, applyHitEvent, emptyHitState, hitStateSchema, hitsOfProjection } from '../dist/index.js'

/** Fold a list of committed events the way the projection framework would. */
function fold(events) {
  return events.reduce((state, event) => applyHitEvent(state, event), emptyHitState())
}

/** One `model/selection` event. */
function selection(provider, model, reasoningEffort) {
  return { type: 'model/selection', data: { provider, model, reasoningEffort } }
}

test('the projection key is stable', () => {
  // A key is a persisted contract: changing it orphans every checkpoint.
  assert.equal(PROJECTION_KEY, 'dshStochasticThinking')
})

test('the fold returns the same reference for an event it does not own', () => {
  const state = emptyHitState()
  assert.equal(applyHitEvent(state, { type: 'step/end', data: {} }), state, 'unrelated events cost nothing')
  assert.equal(applyHitEvent(state, selection('p', 'm', undefined)), state, 'a selection with no tier is not a hit')
  assert.notEqual(applyHitEvent(state, selection('p', 'm', 'high')), state)
})

test('the fold counts every tier per model', () => {
  const hits = hitsOfProjection('s1', fold([
    selection('p', 'a', 'high'),
    selection('p', 'a', 'minimal'),
    selection('p', 'a', 'high'),
    selection('p', 'b', 'low'),
  ]))
  assert.equal(hits.sessionId, 's1')
  assert.equal(hits.models.length, 2)
  assert.deepEqual(hits.models[0], { modelKey: 'p/a', tiers: { high: 2, minimal: 1 }, draws: 3 })
  assert.deepEqual(hits.models[1], { modelKey: 'p/b', tiers: { low: 1 }, draws: 1 })
})

test('tiers are ordered heaviest first', () => {
  const [model] = hitsOfProjection('s', fold([
    selection('p', 'm', 'low'),
    selection('p', 'm', 'max'),
    selection('p', 'm', 'max'),
  ])).models
  assert.deepEqual(Object.keys(model.tiers), ['max', 'low'])
})

test('folding the same log twice is idempotent', () => {
  const events = [selection('p', 'm', 'high'), selection('p', 'm', 'low')]
  assert.deepEqual(fold(events), fold(events))
})

test('a checkpointed state is validated before it seeds a fold', () => {
  assert.deepEqual(hitStateSchema.parse(undefined), emptyHitState())
  assert.deepEqual(hitStateSchema.parse({ models: 'nope' }), emptyHitState())
  assert.deepEqual(hitStateSchema.parse({ models: [{ modelKey: '', tiers: { high: 1 } }] }), emptyHitState())
  assert.deepEqual(hitStateSchema.parse({ models: [{ modelKey: 'p/m', tiers: {} }] }), emptyHitState(), 'no draws')
  const parsed = hitStateSchema.parse({
    models: [{ modelKey: 'p/m', tiers: { high: 2, junk: 'x', neg: -1 } }],
  })
  assert.deepEqual(parsed.models, [{ modelKey: 'p/m', tiers: { high: 2 } }], 'only positive counts survive')
})
