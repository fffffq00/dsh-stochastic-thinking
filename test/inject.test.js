/**
 * Service resolution must never touch a Cordis context property.
 *
 * Cordis installs a getter per injectable service that THROWS when the plugin did
 * not declare it in `inject`:
 *
 *     Error: cannot get property "sessionProjections" without inject
 *
 * The throw happens BEFORE the getter returns, so `if (ctx.sessionProjections)`
 * is just as fatal as a bare read — it crashed `dsh web` at startup. `ctx.get()`
 * is the supported probe and answers `undefined` for an undeclared service.
 *
 * These tests reproduce that exact host behaviour, so a future "helpful" direct
 * read fails here instead of in the user's startup.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply, DEFAULT_CONFIG } from '../dist/index.js'

/**
 * A host that behaves like Cordis: every known service name is a throwing getter
 * unless it was declared in `inject`. `get()` is the only safe access.
 */
function strictContext(services = {}) {
  const listeners = {}
  const known = ['llm', 'agents', 'sessionProjections', 'webServer', 'logger', 'storageDomain']
  const available = {
    llm: {
      listProviders: () => [{ id: 'p' }],
      listModels: async () => [{ id: 'm' }],
      resolveModelInfo: async (provider, model) => ({
        provider,
        id: model,
        name: model,
        reasoning: { efforts: ['off', 'low', 'high', 'max'].map((id) => ({ id, name: id })) },
      }),
    },
    agents: { get: () => undefined, list: () => [] },
    ...services,
  }
  const ctx = {
    on(event, listener) { (listeners[event] ??= []).push(listener); return () => {} },
    effect(fn) { fn(); return () => {} },
    get(name) { return available[name] },
  }
  // The trap: reading any of these off the context throws, exactly like Cordis.
  for (const name of known) {
    Object.defineProperty(ctx, name, {
      configurable: true,
      get() {
        throw new Error(`cannot get property "${name}" without inject`)
      },
    })
  }
  return ctx
}

const settle = () => new Promise((r) => setTimeout(r, 25))

test('apply() survives a context whose service getters throw without inject', async () => {
  const ctx = strictContext()
  // The startup crash: `apply()` used to read ctx.sessionProjections directly.
  const plugin = apply(ctx, { ...DEFAULT_CONFIG, log: false })
  await settle()
  assert.ok(plugin.sessions !== undefined)
  assert.ok(plugin.controller !== undefined)
})

test('apply() works when the projection service is absent entirely', async () => {
  const ctx = strictContext()
  const plugin = apply(ctx, { ...DEFAULT_CONFIG, log: false })
  await settle()
  // With no projection the live counters still answer.
  assert.deepEqual(plugin.statePayload('nobody').hits.models, [])
})

test('apply() registers the projection when the service is available', async () => {
  let registered
  const ctx = strictContext({
    sessionProjections: {
      async register(definition) {
        registered = definition
        return { stateOf: () => ({ models: [] }) }
      },
    },
  })
  apply(ctx, { ...DEFAULT_CONFIG, log: false })
  await settle()
  assert.ok(registered !== undefined, 'the projection was registered')
  assert.equal(registered.key, 'dshStochasticThinking')
  assert.equal(registered.stateVersion, 1)
  assert.equal(typeof registered.apply, 'function')
  assert.equal(typeof registered.init, 'function')
})

test('a projection that refuses to register does not break startup', async () => {
  const ctx = strictContext({
    sessionProjections: {
      async register() { throw new Error('registry disposed') },
    },
  })
  const plugin = apply(ctx, { ...DEFAULT_CONFIG, log: false })
  await settle()
  assert.deepEqual(plugin.statePayload('nobody').hits.models, [])
})
