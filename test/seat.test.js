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
  'st.unsupported': 'This model does not expose reasoning tiers',
  'st.fallback': 'All weights are 0, so the least tier is used',
  'st.last': 'This step',
  'st.noDraw': 'No draw yet',
  'st.pity': 'Streak guard',
  'st.pityHint': 'After several steps in a row land on the same tier, force one step at another',
  'st.pityFrom': 'after',
  'st.pitySteps': 'steps',
  'st.pityTo': 'then',
  'st.changed': "This model's tiers have changed — please adjust and save",
  'reason.pity': 'streak guard',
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
    weights: { low: 0.5, high: 0.3, max: 0.2 },
    defaultWeights: { low: 0.5, high: 0.3, max: 0.2 },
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
    pity: { enabled: false, fromEffort: '', maxStreak: 3, toEffort: '' },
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
// 3b. The streak guard, and the status line that used to sit below it
// ---------------------------------------------------------------------------

/** The model whose tiers the panel is rendered against. */
const PANEL_EFFORTS = GROUPS[1].models[0].reasoning.efforts

function renderPanel(overrides = {}) {
  return render(components.StochasticPanel, {
    sessionId: 'session-1',
    data: stateData({ stochasticActive: true, ...overrides }),
    efforts: PANEL_EFFORTS,
  })
}

test('the panel no longer repeats the last step in a status line', () => {
  // The badge under the composer already names the step's tier and reason, and
  // the slider row already highlights it: a third copy was pure noise.
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel({ last: { effort: 'high', reason: 'sample', roll: 0.5 } })
  assert.ok(!html.includes('This step:'), `the status line is gone, got ${html}`)
  assert.ok(!html.includes('sampled'), 'the reason label is not repeated either')
  // The highlight it duplicated must survive.
  assert.ok(html.includes('data-active="true"'), 'the slider still marks the tier in force')
})

test('the streak guard renders as a labelled switch plus one rule row', () => {
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel({ pity: { enabled: false, fromEffort: '', maxStreak: 3, toEffort: '' } })
  assert.ok(html.includes('data-pity="panel"'), html)
  assert.ok(html.includes('Streak guard'), 'the row is labelled')
  assert.ok(html.includes('type="checkbox"'), 'the switch is a checkbox')
  for (const label of ['after', 'steps', 'then']) {
    assert.ok(html.includes(`aria-label="${label}"`), `missing the ${label} control`)
  }
})

test('the guard offers only the step counts the panel advertises', () => {
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel({ pity: { enabled: true, fromEffort: 'low', maxStreak: 6, toEffort: 'max' } })
  for (const steps of [2, 3, 4, 5, 6, 8, 10]) {
    assert.ok(html.includes(`<option value="${steps}"`), `missing ${steps}`)
  }
  // 7 is not on the shortlist, so a custom value is the only way it appears.
  assert.ok(!html.includes('<option value="7"'), 'the shortlist is not a range')
})

test('every tier option comes from the model, so no vocabulary is hard-coded', () => {
  prime(stateData({ stochasticActive: true }))
  // Two models with DIFFERENT tier ids: the rule's selects must follow each one,
  // which is the whole reason the rule stores no tier name of its own.
  for (const efforts of [PANEL_EFFORTS, ['minimal', 'low', 'high', 'max'].map(id => ({ id, name: id })),
    [{ id: 'auto', name: 'Auto' }]]) {
    const html = render(components.StochasticPanel, {
      sessionId: 'session-1',
      data: stateData({ stochasticActive: true, pity: { enabled: true, fromEffort: '', maxStreak: 3, toEffort: '' } }),
      efforts,
    })
    for (const effort of efforts) {
      const occurrences = html.split(`<option value="${effort.id}"`).length - 1
      // Two forced-tier selects plus the guard's two: every list is the model's.
      assert.equal(occurrences, 4, `${effort.id} must be offered by every tier select`)
    }
    const foreign = ['minimal', 'none', 'auto'].filter(id => id !== efforts[0].id && !efforts.some(e => e.id === id))
    for (const id of foreign) {
      assert.ok(!html.includes(`<option value="${id}"`), `${id} is not this model's tier`)
    }
  }
})

test('an unset rule shows the low and high ends, not one tier twice', () => {
  prime(stateData({ stochasticActive: true }))
  // '' means "not chosen yet". The selects must DISPLAY the tiers that would be
  // used — A at the model's lowest, B at its highest — while the rendered rule
  // stays unset until the user actually picks one.
  const html = renderPanel({ pity: { enabled: false, fromEffort: '', maxStreak: 3, toEffort: '' } })
  const guard = html.slice(html.indexOf('data-pity="panel"'))
  const first = PANEL_EFFORTS[0].id
  const last = PANEL_EFFORTS[PANEL_EFFORTS.length - 1].id
  const selected = [...guard.matchAll(/<option value="([^"]+)" selected/g)].map(match => match[1])
  assert.deepEqual(selected, [first, '3', last], 'A falls to the lowest tier, X to the rule, B to the highest')
})

test('the rule is inert while the switch is off', () => {
  prime(stateData({ stochasticActive: true }))
  const off = renderPanel({ pity: { enabled: false, fromEffort: 'low', maxStreak: 3, toEffort: 'max' } })
  const on = renderPanel({ pity: { enabled: true, fromEffort: 'low', maxStreak: 3, toEffort: 'max' } })
  assert.ok(off.includes('data-enabled="false"'), 'the row reports its own state')
  assert.ok(on.includes('data-enabled="true"'))
  // The three rule selects are disabled until the guard is on, so an inert rule
  // cannot look like a live one.
  assert.equal(off.split('disabled').length - 1, on.split('disabled').length - 1 + 3,
    'exactly the guard’s three selects are disabled while it is off')
})

test('a model that advertises no tier hides the guard instead of an empty dropdown', () => {
  prime(stateData({ stochasticActive: true }))
  const html = render(components.StochasticPanel, {
    sessionId: 'session-1',
    data: stateData({ stochasticActive: true }),
    efforts: [],
  })
  assert.ok(!html.includes('data-pity="panel"'), 'there is nothing to guard on this model')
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

test('the panel has no stale banner and keeps a compact footer', () => {
  // A stale configuration now fails fast at draw time instead of being reported
  // in the payload, so the popover has no banner to render.
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel()
  assert.ok(!html.includes('data-stale="true"'), 'no banner element')
  assert.ok(!html.includes('please configure again'), 'no banner copy')
  assert.ok(!html.includes('dsh-st-stale'), 'no banner stylesheet hook')
})

test('the four dropdowns default to the ends the server validates against', () => {
  // first-step, tool-error and the guard target all default to the model's LAST
  // tier; only the guard's watch tier defaults to the FIRST. These are the same
  // shared helpers the strict config check uses, so the panel cannot offer a
  // value the sampler would reject.
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel({ pity: { enabled: true, fromEffort: '', maxStreak: 3, toEffort: '' } })
  const last = PANEL_EFFORTS[PANEL_EFFORTS.length - 1].id
  const first = PANEL_EFFORTS[0].id
  const controls = [...html.matchAll(/data-forced="([^"]+)"[\s\S]*?<option value="([^"]+)" selected/g)]
    .map(match => [match[1], match[2]])
  assert.deepEqual(controls, [['first-turn', last], ['tool-error', last]], 'both forced controls use the high end')
  const guard = html.slice(html.indexOf('data-pity="panel"'))
  const pitySelected = [...guard.matchAll(/<option value="([^"]+)" selected/g)].map(match => match[1])
  assert.deepEqual(pitySelected, [first, '3', last], 'A watches the low end, B the high end')
})

// ---------------------------------------------------------------------------
// The "a tier was removed from the model" case (the 75.7% bug)
// ---------------------------------------------------------------------------

test('a deleted tier makes the panel show equal shares that add to 100%, plus a hint', () => {
  // The saved table still names `minimal`, which this model no longer offers.
  // Dividing by that stale weight was what produced 24.2+21.2+30.3=75.7%.
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel({
    weights: { minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 },
    tiers: [
      { tier: 'low', weight: 0.15, probability: 0.46, percent: 46 },
      { tier: 'high', weight: 0.1, probability: 0.31, percent: 31 },
      { tier: 'max', weight: 0.05, probability: 0.15, percent: 15 },
    ],
  })
  assert.ok(html.includes('data-stale="true"'), 'the panel says the model changed')
  assert.ok(html.includes('please adjust and save'), `the hint is readable, got ${html}`)
  // The server's stale percentages must NOT be shown: each live tier gets 1/3.
  assert.ok(!html.includes('>46%<'), 'the stale host percentage is discarded')
  const shown = [...html.matchAll(/dsh-st-pct">([0-9.]+)%/g)].map(m => Number(m[1]))
  assert.deepEqual(shown, [33.3, 33.3, 33.3], 'three live tiers split 100% evenly')
  assert.ok(Math.abs(shown.reduce((a, b) => a + b, 0) - 100) < 0.2, 'no missing share (rounding only)')
})

test('saving a tier writes only the current offered keys, clearing the stale one', () => {
  // The invariant is restored by a single save: the panel writes a complete table
  // over the tiers that exist now, so the removed `minimal` key disappears.
  prime(stateData({ stochasticActive: true }))
  const html = renderPanel({ weights: { minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 } })
  assert.ok(html.includes('data-stale="true"'))
  // The sliders are built from the live tiers only.
  for (const id of ['low', 'high', 'max']) {
    assert.ok(html.includes(`data-tier="${id}"`), `${id} is offered`)
  }
  assert.ok(!html.includes('data-tier="minimal"'), 'the removed tier has no slider')
  // `writeWeights` maps over those rows, so a save cannot reintroduce `minimal`.
  assert.equal((html.match(/type="range"/g) ?? []).length, 3, 'exactly one slider per live tier')
})

test('no hint appears before the payload arrives or when the model offers nothing', () => {
  prime(stateData({ stochasticActive: true }))
  const unloaded = render(components.StochasticPanel, { sessionId: 'session-1', efforts: PANEL_EFFORTS })
  assert.ok(!unloaded.includes('data-stale="true"'), 'an unloaded panel is not a stale one')
  const empty = render(components.StochasticPanel, { sessionId: 'session-1', data: stateData({ stochasticActive: true }), efforts: [] })
  assert.ok(!empty.includes('data-stale="true"'), 'a model with no tiers has nothing to reconfigure')
})
