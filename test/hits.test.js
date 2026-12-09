/**
 * The per-tier hit breakdown shown when the composer badge is clicked.
 *
 * The point of the breakdown is that it is per MODEL: a conversation that ran on
 * two models reports two blocks, and one that only ever ran on one reports a
 * single block (never an empty section for a model it never touched).
 */

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)

import { apply, DEFAULT_CONFIG, createSessionStore } from '../dist/index.js'

/** A minimal host: enough for the controller and the store to work. */
function fakeContext(efforts = ['off', 'low', 'high', 'max']) {
  const listeners = { 'agent/inbox/claimed': [], 'session/event': [], 'llm/models-updated': [], 'llm/adapters-updated': [], 'llm/stream': [] }
  const agents = []
  const ctx = {
    on(event, listener) { (listeners[event] ??= []).push(listener); return () => {} },
    effect(fn) { fn(); return () => {} },
    get(service) {
      if (service === 'agents') return { get: (id) => agents.find((a) => a.id === id), list: () => [...agents] }
      if (service === 'llm') {
        return {
          listProviders: () => [{ id: 'p' }],
          listModels: async () => [{ id: 'm' }, { id: 'm2' }],
          resolveModelInfo: async (provider, model) => ({
            provider,
            id: model,
            name: model,
            reasoning: { efforts: efforts.map((id) => ({ id, name: id })) },
          }),
        }
      }
      return undefined
    },
  }
  const emit = (event, ...args) => { for (const l of listeners[event] ?? []) l(...args) }
  return { ctx, emit, agents }
}

const human = { role: 'user', content: 'hi' }
const settle = () => new Promise((r) => setTimeout(r, 20))

test('the store counts hits per model and per tier', () => {
  const store = createSessionStore({ weightInitMode: 'equal' })
  store.patch('s1', 'p/a', { stochasticActive: true, weights: { low: 1 } })
  // Two draws on model a, one on model b.
  store.patch('s1', 'p/a', { record: { effort: 'low', reason: 'sample', roll: 0.1 } })
  store.patch('s1', 'p/a', { record: { effort: 'low', reason: 'sample', roll: 0.2 } })
  store.patch('s1', 'p/b', { record: { effort: 'high', reason: 'sample', roll: 0.3 } })

  const hits = store.hits('s1')
  assert.equal(hits.sessionId, 's1')
  assert.equal(hits.models.length, 2, 'one block per model that was used')
  // Most recently used first, so the popover can lead with the current model.
  assert.equal(hits.models[0].modelKey, 'p/b')
  assert.equal(hits.models[1].modelKey, 'p/a')
  assert.deepEqual(hits.models[1].tiers, { low: 2 })
  assert.deepEqual(hits.models[0].tiers, { high: 1 })
  assert.equal(hits.models[1].draws, 2)
})

test('a conversation that never sampled has an empty breakdown', () => {
  const store = createSessionStore()
  assert.deepEqual(store.hits('never-used'), { sessionId: 'never-used', models: [] })
})

test('hits are per conversation, not shared between them', () => {
  const store = createSessionStore()
  store.patch('s1', 'p/a', { record: { effort: 'low', reason: 'sample', roll: 0.1 } })
  store.patch('s2', 'p/a', { record: { effort: 'high', reason: 'sample', roll: 0.1 } })
  assert.deepEqual(store.hits('s1').models[0].tiers, { low: 1 })
  assert.deepEqual(store.hits('s2').models[0].tiers, { high: 1 })
})

test('the payload carries the breakdown, and a model switch adds a block', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await settle()

  let selection = { provider: 'p', model: 'm', reasoningEffort: 'max' }
  const session = { id: 'conv' }
  const agent = {
    id: 'conv',
    session,
    model: {
      current: () => ({ ...selection }),
      select: (next) => {
        selection = { ...next }
        env.emit('session/event', session, { type: 'model/selection', data: { ...next } })
      },
    },
  }
  env.agents.push(agent)
  plugin.sessions.patch('conv', 'p/m', { stochasticActive: true, weights: { low: 1 } })
  env.emit('agent/inbox/claimed', { agent, message: human })
  await settle()

  const first = plugin.statePayload('conv').hits
  assert.equal(first.models.length, 1, 'one model used so far')
  assert.equal(first.models[0].modelKey, 'p/m')
  assert.equal(first.models[0].draws, 1)

  // Switch to a second model: it gets its own block, and the first is kept.
  // The agent really moves, which is what `current()` must report.
  selection = { provider: 'p', model: 'm2', reasoningEffort: 'max' }
  env.emit('session/event', session, { type: 'model/selection', data: { ...selection } })
  await settle()
  const after = plugin.statePayload('conv').hits
  assert.equal(after.models.length, 2, 'both models are reported')
  assert.ok(after.models.some((m) => m.modelKey === 'p/m'), 'the first model is still there')
  assert.ok(after.models.some((m) => m.modelKey === 'p/m2'), 'the new model was added')
})

test('the popover rows list tiers heaviest first and drop unused models', () => {
  // Exercised through the client bundle's formatting helper.
  const { tierHitRows } = clientHelpers()
  const rows = tierHitRows({
    sessionId: 's1',
    models: [
      { modelKey: 'p/fast', tiers: { low: 1, high: 5, max: 2 }, draws: 8 },
      { modelKey: 'p/never', tiers: {}, draws: 0 },
    ],
  })
  assert.equal(rows.length, 1, 'a model with no hits is dropped, not shown empty')
  assert.equal(rows[0].label, 'fast', 'the label drops the provider prefix')
  assert.deepEqual(rows[0].rows.map((r) => r.tier), ['high', 'max', 'low'], 'heaviest first')
  assert.deepEqual(tierHitRows(undefined), [])
  assert.deepEqual(tierHitRows({ sessionId: 's', models: [] }), [])
})

/** Load the browser bundle and return the display helpers it exposes. */
function clientHelpers() {
  const { readFileSync } = require('node:fs')
  const source = readFileSync(new URL('../dist/client-test.js', import.meta.url), 'utf8')
  const win = {
    location: { origin: 'http://127.0.0.1:0' },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  let captured
  win.__ModuleLoader__ = {
    load: (definition) => {
      captured = definition.factory((specifier) => {
        if (specifier === 'react' || specifier.startsWith('react/')) return require(specifier)
        throw new Error(`client.js required an unexpected module: ${specifier}`)
      })
    },
  }
  new Function(
    'window', 'document', 'CustomEvent', 'console', 'setInterval', 'clearInterval', 'fetch',
    `${source}\n//# sourceURL=client.js`,
  )(win, undefined, class { }, console, () => 0, () => { }, () => Promise.reject(new Error('offline')))
  assert.ok(captured !== undefined, 'client.js did not register through __ModuleLoader__.load')
  return captured.helpers
}
