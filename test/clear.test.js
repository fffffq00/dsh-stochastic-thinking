/**
 * The "clear everything" path, from the browser side.
 *
 * Clearing must not be undone by a slider write that was already queued, and the
 * UI must show the initial state again immediately — those two guarantees are
 * what these tests pin.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)

/** Load the browser bundle the way the host does, with a scriptable `fetch`. */
function loadClient(calls) {
  const source = readFileSync(new URL('../dist/client-test.js', import.meta.url), 'utf8')
  const win = {
    location: { origin: 'http://127.0.0.1:0' },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  const respond = async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method ?? 'GET') })
    const body = String(url).includes('/state')
      ? { sessionId: 'session-1', stochasticActive: false, weights: {}, tiers: [], offered: [] }
      : { enabled: true, stats: { draws: 0, think: 0, skip: 0, hitRate: null, reasons: {}, tiers: {} }, lastDecision: null, sessions: [] }
    return { ok: true, status: 200, json: async () => body }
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
  )(win, undefined, class { }, console, () => 0, () => { }, respond)
  assert.ok(captured !== undefined, 'client.js did not register through __ModuleLoader__.load')
  return captured
}

const calls = []
const client = loadClient(calls)
const { stateStore, cancelPendingWrites, WRITE_DEBOUNCE_MS } = client.helpers

/** A payload the panel can render. */
function payload(overrides = {}) {
  return {
    enabled: true,
    sessionId: 'session-1',
    modelKey: 'p/m',
    stochasticActive: true,
    overridden: true,
    source: 'session',
    weights: { high: 1 },
    defaultWeights: {},
    firstTurnEffort: 'max',
    toolErrorEffort: 'high',
    model: 'm',
    provider: 'p',
    reasoningEffort: 'high',
    offered: ['low', 'high'],
    fallback: false,
    tiers: [],
    last: null,
    draws: 0,
    stats: { draws: 0, think: 0, skip: 0, hitRate: null, reasons: {}, tiers: {} },
    lastDecision: null,
    ...overrides,
  }
}

test('the slider write is debounced instead of firing one request per pixel', async () => {
  calls.length = 0
  stateStore.emit({ 'session-1': { status: 'ready', data: payload(), error: null } })
  for (let i = 0; i < 5; i++) stateStore.patchDebounced('session-1', { weights: { high: i / 10 } })
  assert.equal(calls.length, 0, 'nothing is sent synchronously')
  // The optimistic preview already moved, so the slider never lags the drag.
  assert.equal(stateStore.of('session-1').data.weights.high, 0.4)
  await new Promise((resolve) => setTimeout(resolve, WRITE_DEBOUNCE_MS + 60))
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1, 'five drags became one request')
  cancelPendingWrites()
})

test('cancelPendingWrites drops a queued slider write', async () => {
  calls.length = 0
  stateStore.patchDebounced('session-1', { weights: { high: 0.9 } })
  cancelPendingWrites()
  await new Promise((resolve) => setTimeout(resolve, WRITE_DEBOUNCE_MS + 60))
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0, 'the cancelled write never landed')
})

test('clearing cancels pending writes, empties the cache and forces a reload', async () => {
  calls.length = 0
  stateStore.emit({ 'session-1': { status: 'ready', data: payload(), error: null } })
  // A slider drag is queued when the user clears: it must not resurrect the state.
  stateStore.patchDebounced('session-1', { weights: { high: 0.9 } })

  await stateStore.clearStorage()

  const deletes = calls.filter((call) => call.method === 'DELETE')
  assert.equal(deletes.length, 1, 'the storage is deleted exactly once')
  assert.match(deletes[0].url, /\/api\/dsh-stochastic-thinking\/reset$/)

  // The session was re-fetched with force, and the payload it now holds is the
  // fresh one — not the pre-delete snapshot with the dragged weight.
  const reload = calls.filter((call) => call.method === 'GET' && call.url.includes('/state'))
  assert.ok(reload.length >= 1, 'the session was re-fetched after the delete')
  const entry = stateStore.of('session-1')
  assert.equal(entry.status, 'ready')
  assert.equal(entry.data.stochasticActive, false, 'the UI is back to the initial state')
  assert.deepEqual(entry.data.weights, {})

  // And the queued write really was dropped.
  await new Promise((resolve) => setTimeout(resolve, WRITE_DEBOUNCE_MS + 60))
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0, 'no queued write survived the clear')
})
