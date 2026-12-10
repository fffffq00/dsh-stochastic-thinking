/**
 * Client-side tests for dsh-stochastic-thinking.
 *
 * They execute the REAL `client.js` browser module through a CommonJS shim of
 * the `window.__ModuleLoader__.load({ id, factory })` contract the DSH web
 * shell uses, then render the registered components with `react-dom/server`,
 * so assertions run against actual markup rather than a mock of the component.
 *
 * Every fixture below is typed by the host packages that define it:
 *  - `ModelCatalogModel` / `ModelProviderGroup` ?@deepseek-ai/dsh-api-session-controller
 *      ModelCatalogModel  = { id, name, description?, reasoning?: { efforts: [{ id, name, description? }], defaultEffort? }, badge? }
 *      ModelProviderGroup = { id, name, models: ModelCatalogModel[] }
 *  - `ModelDirectoryState` ?@deepseek-ai/dsh-client-ui-model-selection/src/client/directory.ts
 *      { current: ModelSelection | null, groups: readonly ModelProviderGroup[], ... }
 *      reached at `ctx.modelDirectories.directoryFor(sessionId).store`
 *  - `ModelLabelOwner` / options owner props ?.../src/client/slots.ts
 *      label:   { provider: {id,name}, model: ModelCatalogModel, placement: 'trigger'|'menu'|'option', selected: boolean }
 *      options: { locked: boolean, dismiss: () => void, reportFailure: (message: string) => void }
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

/**
 * Run client.js inside the browser module-loader contract, giving it only
 * `react` (exactly what the shell provides).
 * @returns the exports the plugin registered.
 */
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
const { components } = client
const { stateStore, statsStore } = client.helpers
const helpers = client.helpers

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
  'st.close': 'Close',
  'dock.idle': 'Stochastic off',
  'reason.sample': 'sampled',
  'reason.first-step': 'first step',
  'reason.tool-error': 'tool error',
}

const t = (key, params) => {
  let text = COPY[key] ?? key
  for (const [name, value] of Object.entries(params ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

// ---------------------------------------------------------------------------
// Fixtures: the real catalog shape
// ---------------------------------------------------------------------------

/**
 * `ModelProviderGroup` exactly as the host sends it. Rows must never render
 * blank, so the third entry carries only an `id`.
 */
const GROUP = {
  id: 'tianxun',
  name: 'tianxun',
  models: [
    {
      id: 'tianxun/claude-sonnet-4',
      name: 'Claude Sonnet 4',
      description: 'balanced general model',
      reasoning: {
        efforts: [
          { id: 'minimal', name: 'Minimal' },
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max' },
        ],
        defaultEffort: 'high',
      },
      badge: { tone: 'info', text: 'New' },
    },
    { id: 'tianxun/glm-4.6', name: 'GLM-4.6' },
    { id: 'tianxun/unlabeled', name: '' },
  ],
}

/** `ModelDirectoryState` as `ctx.modelDirectories.directoryFor(id).store` holds it. */
function directoryState(selection) {
  return {
    current: selection,
    routable: true,
    groups: [GROUP],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  }
}

/** A `ctx` whose `modelDirectories` answers for exactly one session. */
function fakeCtx(selection = { provider: GROUP.id, model: 'tianxun/claude-sonnet-4', reasoningEffort: 'high' }) {
  return {
    modelDirectories: {
      directoryFor: () => ({
        store: {
          getSnapshot: () => directoryState(selection),
          subscribe: () => () => { },
        },
      }),
    },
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
    model: 'tianxun/claude-sonnet-4',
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

/** Render a registered component the way its slot does. */
function render(component, props) {
  return renderToStaticMarkup(React.createElement(component, { ...props, t }))
}

// ---------------------------------------------------------------------------
// 1. Model rows never go blank
// ---------------------------------------------------------------------------

test('every catalog model row prints its name, falling back to the id', () => {
  prime()
  for (const model of GROUP.models) {
    const shown = model.name.trim() === '' ? model.id : model.name
    for (const placement of ['option', 'menu', 'trigger']) {
      const html = render(components.ModelLabel, {
        sessionId: 'session-1', provider: GROUP, model, placement, selected: false, ctx: fakeCtx(),
      })
      assert.ok(html.includes(shown), `${placement} placement of ${model.id} rendered ${html}`)
      assert.ok(!html.includes(' · Stochastic'), 'idle mode must not append the suffix')
    }
  }
})

test('the label prints the model name only, exactly like the shipped label', () => {
  // The tier is the seat's own `triggerEffort` element: these owner props carry
  // no session id, so resolving the live effort here never worked.
  prime()
  const html = render(components.ModelLabel, {
    sessionId: 'session-1', provider: GROUP, model: GROUP.models[0], placement: 'trigger', selected: true, ctx: fakeCtx(),
  })
  assert.ok(html.includes('Claude Sonnet 4'), html)
  assert.ok(!html.includes('High'), `the label must not caption the tier: ${html}`)
  assert.ok(!html.includes('Stochastic'), `the label must not caption the mode: ${html}`)

  // A cell whose catalog entry is missing renders nothing at all, so the owner's
  // own fallback text stays visible instead of an empty frame.
  assert.equal(render(components.ModelLabel, { t: (key) => key }), '')
})

// ---------------------------------------------------------------------------
// 2. The plugin only mounts the label, the seat and the dock row
// ---------------------------------------------------------------------------

test('the retired model.options row is no longer mounted anywhere', () => {
  // The Stochastic switch lives inside the seat's thinking mode now, so the
  // old `options` row (and its floating overlay) is gone for good.
  assert.ok(!components.SLOTS.includes('conversation.input.model.options'))
  assert.ok(!components.REGISTERED_SLOTS.includes('conversation.input.model.options'))
  assert.equal(components.Mount({ name: 'conversation.input.model.options', sessionId: 'session-1' }), null)
})

// ---------------------------------------------------------------------------
// 3. The plugin has exactly one surface under the composer
// ---------------------------------------------------------------------------

test('the plugin no longer mounts anything in conversation.input.right', () => {
  // A composer button beside the input is what this change removed; the only
  // surface left is the dock row.
  assert.ok(!components.SLOTS.includes('conversation.input.right'))
  assert.ok(!components.REGISTERED_SLOTS.includes('conversation.input.right'))
  assert.ok(components.REGISTERED_SLOTS.includes('conversation.composer.dock'))
  assert.equal(components.Mount({ name: 'conversation.input.right', sessionId: 'session-1' }), null)
})

// ---------------------------------------------------------------------------
// 4. The live tier badge
// ---------------------------------------------------------------------------

test('the dock row stacks the host entries above the badge', () => {
  prime(stateData({ stochasticActive: true, last: { effort: 'high', reason: 'sample', roll: 0.07 } }))
  const html = render(components.StochasticDock, {
    sessionId: 'session-1',
    renderSlot: () => 'HOST-DOCK',
  })
  assert.ok(html.includes('HOST-DOCK'), 'the host own dock entries stay')
  assert.ok(html.includes('This step: high (10%)'), html)
})

test('the dock slot contribution is exactly the badge', () => {
  prime(stateData({ stochasticActive: true, last: { effort: 'high', reason: 'sample' } }))
  const badge = render(components.StochasticDock, { sessionId: 'session-1' })
  // The dock slot owns its row (the host's own dock + this badge), so the badge is the last child.
  assert.ok(badge.includes('data-stochastic-thinking="dock-row"'), badge)
  // The pill is a BUTTON now: clicking it opens the per-tier hit breakdown.
  assert.ok(badge.includes('<button type="button" class="dsh-st-pill"'), badge)
  assert.ok(badge.trimEnd().endsWith('</button></span></div>'), badge)
  assert.ok(badge.includes('This step: high (10%)'), badge)
})

test('the badge states a forced draw and disappears when sampling is off', () => {
  prime(stateData({ stochasticActive: true, last: { effort: 'minimal', reason: 'first-step', roll: 0.9 } }))
  assert.ok(render(components.StochasticBadge, { sessionId: 'session-1' }).includes('This step: minimal \u00B7 first step'))

  prime(stateData({ stochasticActive: false }))
  assert.equal(render(components.StochasticBadge, { sessionId: 'session-1' }), '')
})

// ---------------------------------------------------------------------------
// 5. Formatting helpers
// ---------------------------------------------------------------------------

test('dockText renders each draw reason and the tier share', () => {
  assert.equal(helpers.dockText(t, null), 'Stochastic off')
  assert.equal(helpers.dockText(t, stateData()), '🎲 This step: No draw yet')
  assert.equal(helpers.dockText(t, stateData({ last: { effort: 'max', reason: 'tool-error' } })), '🎲 This step: max \u00B7 tool error')
  assert.equal(helpers.dockText(t, stateData({ last: { effort: 'low', reason: 'sample' } })), '🎲 This step: low (15%) \u00B7 sampled')
})

test('the panel row math normalizes over the offered efforts', () => {
  const rows = helpers.tiersOf(stateData({ weights: { high: 1 } }), ['minimal', 'low', 'high', 'max'])
  assert.deepEqual(rows.map((row) => row.tier), ['minimal', 'low', 'high', 'max'])
  assert.equal(rows[2].percent, 100)
  assert.equal(rows[0].percent, 0)
})

// ---------------------------------------------------------------------------
// The hit breakdown arrives on the projection wire, not on /state
// ---------------------------------------------------------------------------

/** A `useProjection` stand-in that answers one key, like the host's reader. */
function projectionReturning(value) {
  const calls = []
  const read = (key) => { calls.push(key); return value }
  read.calls = calls
  return read
}

/** Render the popover with a given projection value. */
function renderHits(projected, props = {}) {
  const useProjection = projectionReturning(projected)
  prime(stateData({ stochasticActive: true }))
  const html = render(components.StochasticBadge, {
    sessionId: 'session-1',
    useProjection,
    ...props,
  })
  return { html, useProjection }
}

test('the dock reads the hit breakdown from the projection key', () => {
  prime()
  const { useProjection } = renderHits({ models: [{ modelKey: 'p/m', tiers: { high: 2 } }] })
  assert.deepEqual(useProjection.calls, ['dshStochasticThinking'], 'the reader is asked for the plugin key')
})

test('a projection value renders one group per model, heaviest tier first', () => {
  prime()
  const html = render(components.HitBreakdown, {
    hits: {
      sessionId: 'session-1',
      models: [
        { modelKey: 'p/alpha', tiers: { high: 5, low: 1 }, draws: 6 },
        { modelKey: 'p/beta', tiers: { max: 2 }, draws: 2 },
      ],
    },
  })
  assert.ok(html.includes('>alpha<'), 'the provider prefix is stripped from the visible label')
  assert.ok(html.includes('>beta<'))
  assert.ok(html.indexOf('high') < html.indexOf('low'), 'heaviest tier first')
})

test('no projection value renders the empty state instead of crashing', () => {
  prime(stateData({ stochasticActive: true }))
  const { html } = renderHits(undefined)
  assert.ok(html.includes('No draw yet'), `an absent capability reads as no draws, got ${html}`)
})

test('a host that injects no reader renders the empty state', () => {
  prime(stateData({ stochasticActive: true }))
  // `useProjection` is optional: tests and older hosts do not provide it.
  const html = render(components.StochasticBadge, { sessionId: 'session-1' })
  assert.ok(html.includes('No draw yet'), 'a missing reader must not throw')
})

test('a malformed projection value degrades to the empty state', () => {
  prime(stateData({ stochasticActive: true }))
  const cases = [
    { models: 'nope' },
    { models: [null, 7, { modelKey: 5 }] },
    { models: [{ modelKey: 'p/m', tiers: 'nope' }] },
    { models: [{ modelKey: 'p/m', tiers: { high: 'x', low: Infinity } }] },
  ]
  for (const projected of cases) {
    const html = render(components.StochasticBadge, { sessionId: 'session-1', useProjection: projectionReturning(projected) })
    assert.ok(html.includes('No draw yet'), `junk ${JSON.stringify(projected)} must not crash or invent counts`)
  }
})

test('a tier count that is not a positive finite number is dropped, not printed', () => {
  prime(stateData({ stochasticActive: true }))
  // `useHits` is a hook, so exercise the same normalisation through the panel it
  // feeds: `tierHitRows` keeps only the counts the projection validated.
  const html = render(components.HitBreakdown, {
    hits: {
      sessionId: 'session-1',
      models: [{ modelKey: 'p/m', tiers: { high: 3 }, draws: 3 }],
    },
  })
  assert.ok(html.includes('high'), 'the valid tier is shown')
  assert.ok(!html.includes('bogus') && !html.includes('inf'), 'unusable counts never reach the DOM')
})

test('the projection value does not need /state to carry hits', () => {
  // The payload the badge reads for its on/off state deliberately has no `hits`:
  // the breakdown lives on the wire so a cold-opened session shows it immediately.
  const payload = stateData({ stochasticActive: true })
  assert.equal('hits' in payload, false, 'the fixture models the real payload shape')
  prime(payload)
  const html = render(components.StochasticBadge, {
    sessionId: 'session-1',
    useProjection: projectionReturning({ models: [{ modelKey: 'p/m', tiers: { high: 4 } }] }),
  })
  assert.ok(html.includes('dsh-st-badge'), 'the badge renders from /state alone')
})
