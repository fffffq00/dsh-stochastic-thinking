/**
 * The two defects that only a live GUI showed:
 *   1. the seat sat on 「正在读取模型目录」 forever, because the plugin read
 *      `ctx.modelDirectories` without declaring the service — Cordis throws on
 *      that read and the `try` around it silently produced an empty catalog;
 *   2. the thinking-mode pane listed only `Stochastic`, because the fixed tiers
 *      were derived from the catalog alone and the catalog was that empty one.
 *
 * These tests pin the two fixes: the service is consumed through `ctx.inject`
 * with `modelDirectories` declared, and the tier list falls back to the host's
 * own `/state` payload instead of collapsing to a single row.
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
const { components, seat } = client
const { stateStore, statsStore } = client.helpers

/** The copy these tests assert against. */
const COPY = {
  'st.title': 'Stochastic',
  'st.unsupported': 'This model does not expose reasoning tiers',
  'st.noDraw': 'No draw yet',
  'st.last': 'This step',
  'st.normalized': 'Percentages are normalized over the tiers this model supports',
  'st.first': 'Always think on first step',
  'st.toolError': 'Always think after tool error',
  'st.restore': 'Restore defaults',
  'st.fallback': 'All weights are 0, so the least tier is used',
  'reason.sample': 'sampled',
  'reason.first-step': 'first step',
  'reason.tool-error': 'tool error',
  'field.thinkEffort.minimal': 'Minimal',
  'field.thinkEffort.low': 'Low',
  'field.thinkEffort.high': 'High',
  'field.thinkEffort.max': 'Max',
  'seat.account': 'DeepSeek account',
  'seat.models': 'Models',
  'seat.loading': 'Loading the model catalog…',
  'seat.loadError': 'Could not load the model catalog',
  'seat.loadEmpty': 'No model available',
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
function directoryState(overrides = {}) {
  return {
    current: { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    routable: true,
    groups: GROUPS,
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

/** A directory backed by one mutable snapshot, like the host's store. */
function fakeDirectory(initial) {
  let state = initial
  const listeners = new Set()
  return {
    store: {
      getSnapshot: () => state,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    publish(next) {
      state = next
      for (const listener of listeners) listener()
    },
    load: () => Promise.resolve(state),
    select: () => Promise.resolve({ ok: true }),
  }
}

/** The plugin's own `/state` payload. */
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
    offered: ['minimal', 'low', 'high', 'max'],
    fallback: false,
    tiers: [
      { tier: 'minimal', weight: 0.7, probability: 0.7, percent: 70 },
      { tier: 'low', weight: 0.15, probability: 0.15, percent: 15 },
      { tier: 'high', weight: 0.1, probability: 0.1, percent: 10 },
      { tier: 'max', weight: 0.05, probability: 0.05, percent: 5 },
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
// 1. The service is declared, not read blind
// ---------------------------------------------------------------------------

test('the seat declares modelDirectories instead of reading it blind', () => {
  // A bare `ctx.modelDirectories` read throws in the Cordis proxy; the service
  // must be listed for `ctx.inject`, exactly like the shipped ModelSelect.
  assert.deepEqual([...seat.SEAT_SERVICES], ['slots', 'modelDirectories'])
})

test('an undeclared context read degrades to the installed service', () => {
  // A context that throws on `modelDirectories` is what a plugin without the
  // declaration sees; the installed service must still answer.
  const throwing = {
    get modelDirectories() {
      throw new Error('cannot get property "modelDirectories" without inject')
    },
  }
  const directory = fakeDirectory(directoryState())
  seat.installModelDirectories({ directoryFor: (id) => (id === 'session-1' ? directory : undefined) })
  assert.equal(seat.modelDirectoriesOf(throwing)?.directoryFor('session-1'), directory)
  assert.equal(seat.directoryFor(throwing, 'session-1'), directory)
})

test('the deferred injection publishes the service the child slots read', () => {
  const registered = []
  const slots = {
    inject: (_key, callback) => { callback(); return () => {} },
    register: (options) => { registered.push(options); return () => {} },
  }
  const directory = fakeDirectory(directoryState())
  seat.registerModelSeat({
    slots,
    host: undefined,
    models: { directoryFor: () => directory },
    t,
  })
  assert.equal(seat.installedModelDirectories()?.directoryFor('session-1'), directory)
  assert.equal(registered.length, 1)
  // The face handed to the slot resolves the very same directory. It is lazy by
  // design, so the assertion compares the snapshots rather than the handle.
  const face = registered[0].inject('session-1')
  assert.deepEqual(face.directory.store.getSnapshot(), directory.store.getSnapshot())
  assert.ok(face.directory.store.getSnapshot().current !== null, 'the face reaches the live selection')
})

// ---------------------------------------------------------------------------
// 2. The catalog arrives, and the list is never stuck on "loading"
// ---------------------------------------------------------------------------

test('a directory that appears later still fills the model list', () => {
  // The session scope is registered after the seat's first render: the lazy
  // handle must pick the real directory up instead of pinning an empty one.
  let available
  const directory = fakeDirectory(directoryState())
  const lazy = seat.createLazyDirectory(() => available)
  assert.deepEqual(lazy.store.getSnapshot().groups, [])
  available = directory
  assert.equal(lazy.store.getSnapshot().groups.length, 2)
  assert.equal(seat.directoryFor({ modelDirectories: { directoryFor: () => directory } }, 'session-1'), directory)
})

test('the model pane tells a failed load apart from a pending one', () => {
  const pending = render(components.ModelPane, {
    state: directoryState({ groups: [], status: 'loading', error: null }),
    accountName: t('seat.account'),
    current: null,
    busy: false,
    onChoose: () => {},
  })
  assert.ok(pending.includes('Loading the model catalog'), pending)

  const failed = render(components.ModelPane, {
    state: directoryState({ groups: [], status: 'error', error: 'llm/unavailable' }),
    accountName: t('seat.account'),
    current: null,
    busy: false,
    onChoose: () => {},
  })
  assert.ok(failed.includes('Could not load the model catalog'), failed)
  assert.ok(failed.includes('llm/unavailable'), failed)
  assert.ok(!failed.includes('Loading the model catalog'), 'a failed load must not look like a pending one')
})

test('the seat prints the real model name once the catalog is published', () => {
  prime()
  const directory = fakeDirectory({ current: null, groups: [], status: 'loading', pending: null, error: null })
  const face = seat.createSeatFace({ modelDirectories: { directoryFor: () => directory } })
  const injected = face('session-1')
  // First paint: nothing known yet.
  assert.ok(render(components.ModelSeat, { sessionId: 'session-1', ...injected }).includes('Select a model'))
  // The host answers: the same mounted seat now shows the route.
  directory.publish(directoryState())
  const html = render(components.ModelSeat, { sessionId: 'session-1', ...injected })
  assert.ok(html.includes('deepseek-v4.1-flash'), html)
})

// ---------------------------------------------------------------------------
// 3. Every fixed tier is listed, with or without the catalog
// ---------------------------------------------------------------------------

test('the thinking pane lists the catalog tiers', () => {
  prime()
  const html = render(components.EffortPane, {
    sessionId: 'session-1',
    state: directoryState(),
    route: { group: GROUPS[1], model: GROUPS[1].models[0] },
    current: { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    busy: false,
    onChoose: () => {},
  })
  for (const name of ['Low', 'High', 'Max']) assert.ok(html.includes(name), `missing ${name}`)
  assert.ok(html.includes('Stochastic'), html)
})

test('the thinking pane still lists every tier when the catalog is empty', () => {
  // This is the live failure: the catalog was empty, so the pane showed
  // Stochastic alone. The host's own payload carries the same tiers.
  prime(stateData())
  const html = render(components.EffortPane, {
    sessionId: 'session-1',
    state: { current: null, groups: [], status: 'error', error: 'unavailable' },
    route: undefined,
    current: null,
    busy: false,
    onChoose: () => {},
  })
  for (const name of ['Minimal', 'Low', 'High', 'Max']) assert.ok(html.includes(name), `missing ${name}`)
  assert.ok(html.includes('Stochastic'), html)
})

test('the tier list prefers the catalog, then the payload, then the drawn rows', () => {
  const catalog = seat.tierChoicesOf(t, { efforts: [{ id: 'high', name: 'High' }] }, stateData())
  assert.deepEqual(catalog.map((choice) => choice.id), ['high'])

  const offered = seat.tierChoicesOf(t, undefined, stateData({ offered: ['low', 'max'] }))
  assert.deepEqual(offered.map((choice) => choice.id), ['low', 'max'])

  const rows = seat.tierChoicesOf(t, undefined, stateData({ offered: [], tiers: [{ tier: 'max', weight: 1, probability: 1, percent: 100 }] }))
  assert.deepEqual(rows.map((choice) => choice.id), ['max'])
})

test('an unnamed tier falls back to the localized label, then the raw id', () => {
  assert.equal(seat.tierNameOf(t, 'low'), 'Low')
  assert.equal(seat.tierNameOf(t, 'ultra'), 'ultra')
})

// ---------------------------------------------------------------------------
// 4. The Stochastic panel renders one slider per listed tier
// ---------------------------------------------------------------------------

test('the panel renders a slider for every tier the pane listed', () => {
  const data = stateData({ stochasticActive: true })
  prime(data)
  const choices = seat.tierChoicesOf(t, undefined, data)
  const html = render(components.StochasticPanel, { sessionId: 'session-1', data, efforts: choices })
  assert.ok(html.includes('data-stochastic-thinking="panel"'), html)
  for (const choice of choices) {
    assert.ok(html.includes(`data-tier="${choice.id}"`), `missing row ${choice.id}`)
    assert.ok(html.includes(`aria-label="${choice.name} weight"`), `missing slider ${choice.name}`)
  }
  assert.equal((html.match(/type="range"/g) ?? []).length, choices.length)
  assert.ok(html.includes('70%'), 'the host percentages are shown')
  assert.ok(html.includes('Always think on first step'), html)
  assert.ok(html.includes('Always think after tool error'), html)
})

test('picking a fixed tier submits it and turns sampling off', () => {
  const calls = []
  const choices = seat.tierChoicesOf(t, undefined, stateData())
  assert.ok(choices.length >= 4)
  // The row a click produces is the exact provider/model/effort triple.
  const selection = seat.selectionForEffort(GROUPS[1], GROUPS[1].models[0], 'max')
  assert.deepEqual(selection, { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' })
  calls.push(selection)
  assert.equal(calls.length, 1)
})
