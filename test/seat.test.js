/**
 * The taken-over model seat (`conversation.input.model`).
 *
 * These tests render the REAL `client.js` through the browser module-loader
 * contract and assert the three things the takeover must get right:
 *   1. the seat registers at a shadowing priority and DECLARES its two children;
 *   2. it prints the real provider groups (`DeepSeek 账号`, `tianxun`) and the
 *      real model names — never a blank row;
 *   3. its thinking-mode pane offers `Stochastic` and expands into the
 *      per-tier probability sliders plus the two forced-reason switches.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'dist', 'client-test.js')
const require = createRequire(import.meta.url)
const React = require('react')
const renderToStaticMarkup = require('react-dom/server').renderToStaticMarkup

/** Run client.js inside the browser module-loader contract. */
function loadClient() {
  const source = readFileSync(clientPath, 'utf8')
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
  return captured
}

const client = loadClient()
const { components, seat, helpers } = client
const { stateStore, statsStore } = client.helpers

/** English copy, as the locale service would resolve it. */
const COPY = {
  'st.title': 'Stochastic',
  'st.expand': 'Configure Stochastic',
  'st.subtitle': 'Sample each step\u2019s reasoning tier for this session',
  'st.normalized': 'Percentages are normalized over the tiers this model supports',
  'st.first': 'Always think on first step',
  'st.toolError': 'Always think after tool error',
  'st.restore': 'Restore defaults',
  'st.unsupported': 'This model does not expose reasoning tiers',
  'st.fallback': 'All weights are 0, so the least tier is used',
  'st.last': 'This step',
  'st.noDraw': 'No draw yet',
  'st.close': 'Close',
  'dock.idle': 'Stochastic off',
  'reason.sample': 'sampled',
  'reason.first-step': 'first step',
  'reason.tool-error': 'tool error',
  'seat.account': 'DeepSeek account',
  'seat.models': 'Models',
  'seat.loading': 'Loading the model catalog\u2026',
  'seat.loadError': 'Could not load the model catalog',
  'seat.model': 'Model',
  'seat.effort': 'Thinking mode',
  'seat.effortDefault': 'Default',
  'seat.menu': 'Model and thinking mode',
  'seat.modelFallback': 'Select a model',
}

const t = (key, params) => {
  let text = COPY[key] ?? key
  for (const [name, value] of Object.entries(params ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

// ---------------------------------------------------------------------------
// Fixtures: the real catalog shape, two provider groups
// ---------------------------------------------------------------------------

/** `ModelProviderGroup`s exactly as the host sends them. */
const GROUPS = [
  {
    id: 'deepseek-account',
    name: 'DeepSeek',
    models: [
      {
        id: 'deepseek-v4.1-flash-fastest',
        name: 'deepseek-v4.1-flash-fastest',
        reasoning: {
          efforts: [
            { id: 'minimal', name: 'Minimal' },
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
            { id: 'max', name: 'Max' },
          ],
          defaultEffort: 'low',
        },
      },
    ],
  },
  {
    id: 'tianxun',
    name: 'tianxun',
    models: [
      {
        id: 'deepseek-v4.1-flash',
        name: 'deepseek-v4.1-flash',
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
            { id: 'max', name: 'Max' },
          ],
          defaultEffort: 'high',
        },
      },
      { id: 'hy4-flash', name: 'hy4-flash' },
    ],
  },
]

/** `ModelDirectoryState` as the host's per-session store holds it. */
function directoryState(selection = { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' }) {
  return {
    current: selection,
    routable: true,
    groups: GROUPS,
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  }
}

/** An injected face, exactly what the registration's `inject` returns. */
function face(selection) {
  const state = directoryState(selection)
  const calls = []
  return {
    calls,
    state,
    directory: {
      store: { getSnapshot: () => state, subscribe: () => () => {} },
      load: () => Promise.resolve(state),
      select: (next) => { calls.push(next); return Promise.resolve({ ok: true }) },
    },
    load: () => {},
    select: (next) => { calls.push(next); return Promise.resolve(true) },
  }
}

/** Payload served by `GET /api/dsh-stochastic-thinking/state`. */
function stateData(overrides = {}) {
  return {
    enabled: true,
    sessionId: 'session-1',
    stochasticActive: false,
    overridden: false,
    weights: { minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 },
    defaultWeights: { minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 },
    alwaysThinkOnFirstTurn: true,
    alwaysThinkOnToolError: true,
    probability: 0.1,
    thinkEffort: 'high',
    manualEffort: 'high',
    model: 'deepseek-v4.1-flash',
    provider: 'tianxun',
    reasoningEffort: 'high',
    offered: ['low', 'high', 'max'],
    fallback: false,
    tiers: [
      { tier: 'low', weight: 0.15, probability: 0.5, percent: 50 },
      { tier: 'high', weight: 0.1, probability: 0.3333, percent: 33.3 },
      { tier: 'max', weight: 0.05, probability: 0.1667, percent: 16.7 },
    ],
    last: null,
    draws: 0,
    stats: { draws: 0, think: 0, skip: 0, hitRate: null, reasons: {}, tiers: {} },
    lastDecision: null,
    ...overrides,
  }
}

/** Prime the plugin's own stores with one host payload. */
function prime(data = stateData()) {
  stateStore.emit({ 'session-1': { status: 'ready', data, error: null } })
  statsStore.emit({ status: 'ready', data, error: null })
}

/** Render a component the way its slot does. */
function render(component, props) {
  return renderToStaticMarkup(React.createElement(component, { ...props, t }))
}

// ---------------------------------------------------------------------------
// 1. The takeover itself
// ---------------------------------------------------------------------------

test('the seat registers below the shipped priority and declares its child slots', () => {
  assert.equal(typeof seat.MODEL_SEAT_PRIORITY, 'number')
  assert.ok(seat.MODEL_SEAT_PRIORITY < 0, 'a single slot renders the lowest priority, so the seat must be < 0')

  const registered = []
  const slots = {
    inject: (_key, callback) => { callback(); return () => {} },
    register: (options) => { registered.push(options); return () => {} },
  }
  seat.registerModelSeat({ slots, host: undefined, t })
  assert.equal(registered.length, 1)
  const options = registered[0]
  assert.equal(options.name, 'conversation.input.model')
  assert.equal(options.priority, seat.MODEL_SEAT_PRIORITY)
  assert.deepEqual(Object.keys(options.children).sort(), [
    'conversation.input.model.label',
    'conversation.input.model.options',
  ])
})

// ---------------------------------------------------------------------------
// 2. Real model names, never blank
// ---------------------------------------------------------------------------

test('the seat trigger prints the real model name and the effort in use', () => {
  prime()
  const injected = face()
  const html = render(components.ModelSeat, { sessionId: 'session-1', ...injected })
  assert.ok(html.includes('deepseek-v4.1-flash'), html)
  assert.ok(html.includes('High'), html)
  assert.ok(html.includes('data-stochastic-thinking="model-seat"'), html)
})

test('the model pane lists every provider group and every model name', () => {
  prime()
  const html = render(components.ModelPane, {
    state: directoryState(),
    accountName: t('seat.account'),
    current: { provider: 'tianxun', model: 'deepseek-v4.1-flash' },
    busy: false,
    onChoose: () => {},
  })
  // Both provider headings, including the account one the owner localizes.
  assert.ok(html.includes('DeepSeek account'), html)
  assert.ok(html.includes('tianxun'), html)
  // Every model name, and no blank row.
  for (const group of GROUPS) {
    for (const model of group.models) {
      assert.ok(html.includes(model.name), `missing ${model.id}`)
    }
  }
  assert.ok(!/dsh-st-seat-modelname"><\/span>/.test(html), 'a model row rendered blank')
})

test('a model without a display name falls back to its id instead of rendering blank', () => {
  const html = render(components.ModelPane, {
    state: { current: null, groups: [{ id: 'tianxun', name: '', models: [{ id: 'tianxun/unlabeled', name: '  ' }] }] },
    accountName: t('seat.account'),
    current: null,
    busy: false,
    onChoose: () => {},
  })
  assert.ok(html.includes('tianxun/unlabeled'), html)
  assert.ok(html.includes('tianxun'), 'an empty provider name falls back to its id')
})

// ---------------------------------------------------------------------------
// 3. The thinking-mode pane and the Stochastic panel
// ---------------------------------------------------------------------------

test('the thinking pane offers every fixed tier plus Stochastic', () => {
  prime()
  const html = render(components.EffortPane, {
    sessionId: 'session-1',
    state: directoryState(),
    route: {
      group: GROUPS[1],
      model: GROUPS[1].models[0],
    },
    current: { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    busy: false,
    onChoose: () => {},
  })
  for (const effort of ['Low', 'High', 'Max']) assert.ok(html.includes(effort), `missing ${effort}`)
  assert.ok(html.includes('Stochastic'), html)
  assert.ok(html.includes('data-stochastic-thinking="mode-row"'), html)
})

test('the Stochastic panel renders one slider per advertised tier plus the two switches', () => {
  prime(stateData({ stochasticActive: true }))
  const html = render(components.StochasticPanel, {
    sessionId: 'session-1',
    data: stateData({ stochasticActive: true }),
    efforts: GROUPS[1].models[0].reasoning.efforts,
  })
  assert.ok(html.includes('data-stochastic-thinking="panel"'), html)
  for (const effort of GROUPS[1].models[0].reasoning.efforts) {
    assert.ok(html.includes(`data-tier="${effort.id}"`), `missing row ${effort.id}`)
    assert.ok(html.includes(`aria-label="${effort.name} weight"`), `missing slider ${effort.name}`)
  }
  assert.ok(html.includes('type="range"'), 'the rows are sliders')
  assert.ok(html.includes('Always think on first step'), html)
  assert.ok(html.includes('Always think after tool error'), html)
  assert.ok(html.includes('50%'), 'the host percentages are shown')
})

// ---------------------------------------------------------------------------
// 4. The session id the seat and the endpoints use
// ---------------------------------------------------------------------------

test('the seat is bound to the real session, not to the slot cell id', () => {
  assert.equal(seat.sessionIdOf({ sessionId: 'session-42' }), 'session-42')
  assert.equal(seat.sessionIdOf({ session: { sessionId: 'session-7' } }), 'session-7')
  assert.equal(seat.sessionIdOf({ session: { id: 'session-8' } }), 'session-8')
  // The registration's own `id` is the slot cell key, never a session.
  assert.equal(seat.sessionIdOf({ id: 'stochastic-thinking' }), '')
  assert.equal(seat.sessionIdOf(undefined), '')
})

test('the state endpoint is queried with ?session=, the key the host reads', () => {
  assert.equal(helpers.SESSION_QUERY, 'session')
  assert.equal(helpers.withSession('/api/x', 'session-1'), '/api/x?session=session-1')
  assert.equal(helpers.withSession('/api/x', 'a b'), '/api/x?session=a%20b')
  // A plugin-wide call carries no session at all.
  assert.equal(helpers.withSession('/api/x', ''), '/api/x')
})

test('a seat bound to no session renders nothing rather than a phantom menu', () => {
  prime()
  const html = render(components.ModelSeat, { ...face(), id: 'stochastic-thinking' })
  assert.equal(html, '')
})
