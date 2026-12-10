/**
 * The hit breakdown is a projection over the session log.
 *
 * It answers a narrower question than "how often did the plugin pick a tier":
 * **how many steps actually RAN at each tier**. Those differ, because the host
 * appends `model/selection` only when the selection CHANGES — a conversation that
 * keeps drawing the tier already in force produces one event and many steps —
 * while merely picking a tier in the selector produces an event and no step.
 *
 * So the fold is a state machine: `model/selection` moves a cursor, and each
 * `step/start` charges one step to whatever tier the cursor names.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PROJECTION_KEY, applyHitEvent, emptyHitState, hitProjection, hitStateSchema, hitViewSchema, hitsOfProjection } from '../dist/index.js'

/** Fold a list of committed events the way the projection framework would. */
function fold(events) {
  return events.reduce((state, event) => applyHitEvent(state, event), emptyHitState())
}

/** One `model/selection` event. */
function selection(provider, model, reasoningEffort) {
  return { type: 'model/selection', data: { provider, model, reasoningEffort } }
}

/** One `step/start` event; its payload is irrelevant to the fold. */
function stepStart(turn = 1, step = 1) {
  return { type: 'step/start', data: { turn, step } }
}

test('the projection key is stable', () => {
  // A key is a persisted contract: changing it orphans every checkpoint.
  assert.equal(PROJECTION_KEY, 'dshStochasticThinking')
})

test('the fold returns the same reference for an event it does not own', () => {
  const state = emptyHitState()
  assert.equal(applyHitEvent(state, { type: 'step/end', data: {} }), state, 'unrelated events cost nothing')
  assert.equal(applyHitEvent(state, { type: 'turn/start', data: { turn: 1 } }), state, 'a turn boundary is not a step')
  assert.equal(applyHitEvent(state, { type: 'assistant/message', data: {} }), state, 'message events are not steps')
  // A step before any selection has nothing to charge, so it must not allocate.
  assert.equal(applyHitEvent(state, stepStart()), state, 'a step with no cursor costs nothing')
})

test('a selection moves the cursor and never counts by itself', () => {
  const folded = fold([selection('p', 'm', 'high')])
  assert.deepEqual(folded.cursor, { modelKey: 'p/m', effort: 'high' }, 'the cursor names the tier in force')
  assert.deepEqual(folded.models, [], 'picking a tier is not running a step')
})

test('every step charges the tier the cursor names', () => {
  const folded = fold([selection('p', 'm', 'high'), stepStart(), stepStart(), stepStart()])
  assert.deepEqual(folded.models, [{ modelKey: 'p/m', tiers: { high: 3 } }], 'three steps at one tier')
})

test('one selection followed by many steps counts every step', () => {
  // The bug this replaced: the host appends NOTHING when the drawn tier equals
  // the one in force, so a table that keeps landing on one tier produced a single
  // event for an arbitrarily long run of steps.
  const hits = hitsOfProjection('s1', fold([
    selection('p', 'm', 'low'),
    stepStart(1, 1),
    stepStart(1, 2),
    stepStart(1, 3),
    stepStart(2, 1),
  ]))
  assert.deepEqual(hits.models, [{ modelKey: 'p/m', tiers: { low: 4 }, draws: 4 }])
})

test('switching tiers moves the cursor; steps split across both', () => {
  const hits = hitsOfProjection('s1', fold([
    selection('p', 'm', 'low'),
    stepStart(1, 1),
    selection('p', 'm', 'high'),
    stepStart(1, 2),
  ]))
  assert.deepEqual(hits.models, [{ modelKey: 'p/m', tiers: { low: 1, high: 1 }, draws: 2 }])
})

test('a selection with no effort leaves the cursor pointing at nothing', () => {
  // A model switch re-derives the tier from the NEW model, so the arriving event
  // may name no effort at all. Carrying the previous model's tier forward would
  // charge this model's steps to a tier it never ran.
  for (const missing of [undefined, null, '', 42]) {
    const folded = fold([selection('p', 'm', 'high'), selection('p', 'other', missing)])
    assert.deepEqual(folded.cursor, { modelKey: 'p/other', effort: null }, `effort ${String(missing)} clears the cursor`)
  }
})

test('steps run after a selection without an effort are not charged to the old tier', () => {
  const folded = fold([
    selection('p', 'm', 'high'),
    stepStart(1, 1),
    // The user switched models; the host has not written a tier yet.
    selection('p', 'other', undefined),
    stepStart(2, 1),
    stepStart(2, 2),
  ])
  assert.deepEqual(folded.models, [{ modelKey: 'p/m', tiers: { high: 1 } }], 'the old model keeps only its own step')
})

test('an empty cursor charges nothing and allocates nothing', () => {
  const state = emptyHitState()
  const after = applyHitEvent(state, stepStart())
  assert.equal(after, state, 'no cursor means no work at all')
})

test('tiers are ordered heaviest first, models in fold order', () => {
  const hits = hitsOfProjection('s', fold([
    selection('p', 'a', 'low'),
    stepStart(),
    selection('p', 'b', 'max'),
    stepStart(),
    selection('p', 'a', 'max'),
    stepStart(),
    stepStart(),
  ]))
  assert.deepEqual(hits.models.map((model) => model.modelKey), ['p/a', 'p/b'], 'models keep first-seen order')
  assert.deepEqual(Object.keys(hits.models[0].tiers), ['max', 'low'], 'heaviest tier first')
})

test('draws always equals the sum of the tier counts', () => {
  const hits = hitsOfProjection('s', fold([
    selection('p', 'm', 'low'),
    stepStart(),
    stepStart(),
    selection('p', 'm', 'high'),
    stepStart(),
    selection('p', 'other', null),
    stepStart(),
  ]))
  for (const model of hits.models) {
    const sum = Object.values(model.tiers).reduce((total, count) => total + count, 0)
    assert.equal(model.draws, sum, `${model.modelKey}: draws must be the sum of its tiers`)
  }
})

test('folding the same log twice is idempotent', () => {
  const events = [selection('p', 'm', 'high'), stepStart(), selection('p', 'm', 'low'), stepStart()]
  assert.deepEqual(fold(events), fold(events))
})

test('the cursor survives a checkpoint and keeps charging after a resume', () => {
  // The restart case: the first step after a resume appends no selection when the
  // drawn tier equals the one already in force, so only the checkpointed cursor
  // can say which tier that step ran at.
  const first = fold([selection('p', 'm', 'high'), stepStart(1, 1)])
  const resumed = hitStateSchema.parse(JSON.parse(JSON.stringify(first)))
  assert.deepEqual(resumed.cursor, { modelKey: 'p/m', effort: 'high' }, 'the checkpoint carries the cursor')
  const after = [stepStart(2, 1), stepStart(2, 2)].reduce((state, event) => applyHitEvent(state, event), resumed)
  assert.deepEqual(hitsOfProjection('s', after).models, [{ modelKey: 'p/m', tiers: { high: 3 }, draws: 3 }])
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

test('the cursor is validated as strictly as the counts', () => {
  assert.equal(hitStateSchema.parse({ models: [] }).cursor, null, 'a missing cursor is null')
  assert.equal(hitStateSchema.parse({ models: [], cursor: 'junk' }).cursor, null, 'a non-object cursor is null')
  assert.equal(hitStateSchema.parse({ models: [], cursor: { modelKey: 7 } }).cursor, null, 'a non-string modelKey is null')
  assert.deepEqual(
    hitStateSchema.parse({ models: [], cursor: { modelKey: 'p/m', effort: 'high' } }).cursor,
    { modelKey: 'p/m', effort: 'high' },
  )
  // An effort the schema cannot read is dropped, not coerced into a tier name.
  assert.deepEqual(
    hitStateSchema.parse({ models: [], cursor: { modelKey: 'p/m', effort: 42 } }).cursor,
    { modelKey: 'p/m', effort: null },
  )
  assert.deepEqual(
    hitStateSchema.parse({ models: [], cursor: { modelKey: 'p/m' } }).cursor,
    { modelKey: 'p/m', effort: null },
    'an absent effort is null, never the old one',
  )
})

// ---------------------------------------------------------------------------
// The wire block: how the breakdown reaches the browser
// ---------------------------------------------------------------------------

test('the projection declares a wire block with the same stateVersion', () => {
  assert.equal(hitProjection.key, PROJECTION_KEY)
  assert.equal(hitProjection.stateVersion, 2)
  assert.equal(hitProjection.wire.summary, false, 'counts belong to the dock, not the session-list summary')
  assert.equal(typeof hitProjection.wire.view, 'function')
  assert.equal(typeof hitProjection.wire.viewSchema.parse, 'function')
})

test('the wire view exposes the counts and never the cursor', () => {
  const state = fold([selection('p', 'm', 'high'), stepStart()])
  const view = hitProjection.wire.view(state)
  assert.deepEqual(view, { models: [{ modelKey: 'p/m', tiers: { high: 1 } }] })
  assert.equal('cursor' in view, false, 'the cursor is host-side state, not a count')
})

test('a cursor-only change reuses the view reference, so the host publishes nothing', () => {
  // The host's live drive compares the last two `view` results with `Object.is`
  // and pushes on any difference. `model/selection` only moves the cursor, so a
  // fresh view object per call would push a no-op update for every selection.
  const before = fold([selection('p', 'm', 'high'), stepStart()])
  const after = applyHitEvent(before, selection('p', 'm', 'low'))
  assert.notEqual(after, before, 'the cursor moved')
  assert.equal(after.models, before.models, 'the counts did not')
  assert.equal(
    hitProjection.wire.view(after),
    hitProjection.wire.view(before),
    'an unchanged model list must hand back the very same view object',
  )
})

test('a counted step produces a new view reference', () => {
  const before = fold([selection('p', 'm', 'high'), stepStart()])
  const after = applyHitEvent(before, stepStart())
  assert.notEqual(
    hitProjection.wire.view(after),
    hitProjection.wire.view(before),
    'a new count must be published',
  )
  assert.deepEqual(hitProjection.wire.view(after), { models: [{ modelKey: 'p/m', tiers: { high: 2 } }] })
})

test('the view reference is stable across repeated reads of one state', () => {
  const state = fold([selection('p', 'm', 'high'), stepStart()])
  assert.equal(hitProjection.wire.view(state), hitProjection.wire.view(state), 'a pure reader must not allocate twice')
})

test('two conversations never share a view through the cache', () => {
  const one = fold([selection('p', 'a', 'high'), stepStart()])
  const two = fold([selection('p', 'b', 'low'), stepStart()])
  const viewOne = hitProjection.wire.view(one)
  const viewTwo = hitProjection.wire.view(two)
  assert.notEqual(viewOne, viewTwo, 'the cache is keyed per fold unit, not globally')
  assert.deepEqual(viewOne, { models: [{ modelKey: 'p/a', tiers: { high: 1 } }] })
  assert.deepEqual(viewTwo, { models: [{ modelKey: 'p/b', tiers: { low: 1 } }] })
})

test('the wire view survives its own schema', () => {
  const state = fold([selection('p', 'm', 'high'), stepStart(), stepStart(), selection('p', 'm', 'low'), stepStart()])
  const view = hitProjection.wire.view(state)
  assert.deepEqual(hitViewSchema.parse(view), view, 'the host validates the view before it leaves')
})

test('the wire schema rejects what the checkpoint schema rejects', () => {
  assert.deepEqual(hitViewSchema.parse(undefined), { models: [] })
  assert.deepEqual(hitViewSchema.parse({ models: 'nope' }), { models: [] })
  assert.deepEqual(hitViewSchema.parse({ models: [{ modelKey: '', tiers: { high: 1 } }] }), { models: [] })
  assert.deepEqual(hitViewSchema.parse({ models: [{ modelKey: 'p/m', tiers: {} }] }), { models: [] })
  assert.deepEqual(
    hitViewSchema.parse({ models: [{ modelKey: 'p/m', tiers: { high: 2, junk: 'x', neg: -1, zero: 0 } }] }),
    { models: [{ modelKey: 'p/m', tiers: { high: 2 } }] },
    'only positive finite counts survive, exactly as in the checkpoint',
  )
})

test('a cold checkpoint yields a complete view without a live session', () => {
  // The cold-open case this whole wire exists for: a historical conversation that
  // has no live Agent. The checkpoint row is the ONLY input, and it must be enough.
  const checkpoint = {
    [PROJECTION_KEY]: {
      ver: 2,
      seq: 7,
      val: { models: [{ modelKey: 'p/m', tiers: { high: 3, low: 1 } }], cursor: { modelKey: 'p/m', effort: 'low' } },
    },
  }
  const row = checkpoint[PROJECTION_KEY]
  const state = hitStateSchema.parse(row.val)
  const view = hitViewSchema.parse(hitProjection.wire.view(state))
  assert.deepEqual(view, { models: [{ modelKey: 'p/m', tiers: { high: 3, low: 1 } }] }, 'counts need no agent')
})
