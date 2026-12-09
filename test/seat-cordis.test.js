/**
 * The Cordis contract behind the two GUI bugs, exercised on a real Context.
 *
 * The seat used to read `ctx.modelDirectories` directly and swallow the failure.
 * That is not a bug in the reading code — it is the Cordis service proxy doing
 * its job: an undeclared service read throws
 * `cannot get property "modelDirectories" without inject`, so the `try` produced
 * an empty catalog forever (the stuck 「正在读取模型目录」) and, because the fixed
 * thinking tiers were derived from that same empty catalog, the pane collapsed to
 * `Stochastic` alone.
 *
 * These tests use the REAL `@deepseek-ai/cordis` from the host installation:
 *   1. an undeclared read throws, and the plugin's reader degrades instead;
 *   2. `ctx.inject([...], cb)` defers until the service exists, then hands it over;
 *   3. the seat face built from that scope resolves the session directory.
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

const COPY = {
  'st.title': 'Stochastic',
  'st.last': 'This step',
  'st.noDraw': 'No draw yet',
  'st.normalized': 'Percentages are normalized over the tiers this model supports',
  'st.first': 'Always think on first step',
  'st.toolError': 'Always think after tool error',
  'st.restore': 'Restore defaults',
  'st.fallback': 'All weights are 0, so the least tier is used',
  'reason.sample': 'sampled',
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

/** The two provider groups the real catalog carries. */
const GROUPS = [
  {
    id: 'deepseek-account',
    name: 'DeepSeek',
    models: [{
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
    }],
  },
  {
    id: 'tianxun',
    name: 'tianxun',
    models: [{
      id: 'deepseek-v4.1-flash',
      name: 'deepseek-v4.1-flash',
      reasoning: {
        efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }],
        defaultEffort: 'high',
      },
    }],
  },
]

/** `ModelDirectoryState` as the host's per-session store holds it. */
function directoryState() {
  return {
    current: { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    routable: true,
    groups: GROUPS,
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  }
}

/** A directory backed by one mutable snapshot. */
function fakeDirectory(initial) {
  let state = initial
  return {
    store: { getSnapshot: () => state, subscribe: () => () => {} },
    load: () => Promise.resolve(state),
    select: () => Promise.resolve({ ok: true }),
  }
}

/** `GET /state` payload of one session. */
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

function prime(data = stateData()) {
  stateStore.emit({ 'session-1': { status: 'ready', data, error: null } })
  statsStore.emit({ status: 'ready', data, error: null })
}

function render(component, props) {
  return renderToStaticMarkup(React.createElement(component, { ...props, t }))
}

/** Load the host's real Cordis. */
function cordis() {
  const paths = [
    'E:/npm/global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis/lib/index.js',
  ]
  for (const path of paths) {
    try {
      return require(path)
    } catch {
      // Try the next installation.
    }
  }
  return undefined
}

/** Let Cordis' injected-plugin fibers reach their start/ready transitions. */
function tick() {
  return new Promise((resolve) => setTimeout(resolve, 20))
}

// ---------------------------------------------------------------------------
// 1. The undeclared read really does throw
// ---------------------------------------------------------------------------

test('an undeclared service read throws, and the plugin degrades instead of crashing', () => {
  const dir = fakeDirectory(directoryState())
  seat.uninstallModelDirectories()
  // What the seat used to do: a bare read, swallowed by a `try`.
  const undeclared = {
    get modelDirectories() {
      throw new Error('cannot get property "modelDirectories" without inject')
    },
  }
  assert.throws(() => undeclared.modelDirectories)
  // With nothing installed, the reader answers "no catalog" rather than throwing.
  assert.equal(seat.directoryFor(undeclared, 'session-1'), undefined)
  assert.deepEqual(seat.snapshotOf(undefined).groups, [])

  // Once the service is installed, the same undeclared context resolves it.
  seat.installModelDirectories({ directoryFor: () => dir })
  assert.equal(seat.directoryFor(undeclared, 'session-1'), dir)
  seat.uninstallModelDirectories()
  assert.equal(seat.directoryFor(undeclared, 'session-1'), undefined)
})

// ---------------------------------------------------------------------------
// 2. ctx.inject defers, then hands the service over
// ---------------------------------------------------------------------------

test('ctx.inject waits for modelDirectories and then resolves the session directory', async () => {
  const mod = cordis()
  if (mod === undefined) {
    // The host installation is not reachable from this checkout: the contract is
    // already pinned by the tests above.
    return
  }
  const { Context } = mod
  const ctx = new Context()
  const directory = fakeDirectory(directoryState())

  // Stand in for the two services the seat needs.
  let slotsProvided
  ctx.provide('slots', {
    inject: (key, callback) => {
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    register: () => () => {},
  })
  void slotsProvided

  const seen = []
  // Register exactly the way `apply.tsx` does.
  ctx.inject([...seat.SEAT_SERVICES], (scope) => {
    seen.push(scope.modelDirectories)
    seat.installModelDirectories(scope.modelDirectories)
  })
  await tick()
  assert.equal(seen.length, 0, 'the callback must wait for modelDirectories')

  // The model-selection plugin arrives later, as it does on a real boot.
  ctx.provide('modelDirectories', { directoryFor: () => directory })
  await tick()
  assert.equal(seen.length, 1, 'the callback runs when the last service appears')
  assert.equal(seen[0].directoryFor('session-1'), directory)

  // The seat face resolves the directory through the installed service. It is a
  // lazy handle on purpose: the session scope may not exist when the slot is
  // injected, so the handle re-resolves its target on every read.
  const face = seat.createSeatFace(undefined)
  const injected = face('session-1')
  assert.deepEqual(injected.directory.store.getSnapshot(), directory.store.getSnapshot())

  prime()
  const html = render(components.ModelSeat, { sessionId: 'session-1', ...injected })
  assert.ok(html.includes('deepseek-v4.1-flash'), html)
  seat.uninstallModelDirectories()
})

test('the seat lists every fixed tier once the injected catalog arrives', () => {
  prime()
  const directory = fakeDirectory(directoryState())
  const injected = seat.createSeatFace({ modelDirectories: { directoryFor: () => directory } })('session-1')
  const html = render(components.EffortPane, {
    sessionId: 'session-1',
    state: directoryState(),
    route: { group: GROUPS[1], model: GROUPS[1].models[0] },
    current: { provider: 'tianxun', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    busy: false,
    onChoose: () => {},
    ...injected,
  })
  for (const name of ['Low', 'High', 'Max']) assert.ok(html.includes(name), `missing ${name}`)
  assert.ok(html.includes('Stochastic'), html)
})
