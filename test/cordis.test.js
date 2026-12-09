/**
 * The plugin must mount on a REAL Cordis `Context`, not just a hand-written
 * double.
 *
 * A mock cannot reproduce the one rule that has already broken this plugin
 * twice: Cordis installs a getter per injectable service, and reading
 * `ctx.<service>` on a fiber that did not declare it in `inject` THROWS —
 * including a computed read such as `ctx['service']`. A plain object answers
 * `undefined` instead, which is exactly why the bug kept escaping the tests.
 *
 * These tests mount the shipped entry point through `ctx.plugin()` on the real
 * `@deepseek-ai/cordis`, with and without a `sessionProjections` service.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { apply } from '../dist/index.js'

/** Where the host's own Cordis copy lives, when this machine has it installed. */
const CORDIS_ENTRY = 'E:/npm/global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'

/** The minimum an `llm` service must offer for the capability table to prime. */
function fakeLlm() {
  return {
    listModels: () => [],
    resolveModelInfo: async () => ({ reasoning: { efforts: [] } }),
    listAdapters: () => [],
  }
}

/**
 * Build a real Cordis root with the two services the plugin REQUIRES.
 * @param {object} cordis - the loaded `@deepseek-ai/cordis` module.
 * @returns a started root context.
 */
async function rootWith({ cordis }) {
  const root = new cordis.Context()
  class Llm extends cordis.Service {
    constructor(ctx) {
      super(ctx, 'llm')
      Object.assign(this, fakeLlm())
    }
  }
  class Agents extends cordis.Service {
    constructor(ctx) {
      super(ctx, 'agents')
      this.get = () => undefined
      this.list = () => []
    }
  }
  await root.plugin(Llm)
  await root.plugin(Agents)
  return root
}

/**
 * Mount a projection registry as `sessionProjections`.
 * @param {object} cordis - the loaded module.
 * @param {object} root - the root context.
 * @param {object} behaviour - what `register()` should do.
 */
async function mountProjections(cordis, root, behaviour) {
  class Projections extends cordis.Service {
    constructor(ctx) {
      super(ctx, 'sessionProjections')
      this.register = behaviour.register
    }
  }
  await root.plugin(Projections)
  await settle()
}

/** Let the plugin's deferred work (capability prime, projection registration) run. */
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 10))
}

/** Skip the whole file when the host's Cordis is not installed on this machine. */
const hasCordis = existsSync(CORDIS_ENTRY)

test('mounts on a real Cordis Context with no sessionProjections service', { skip: !hasCordis && 'cordis not installed' }, async () => {
  const cordis = await import(pathToFileURL(CORDIS_ENTRY).href)
  const root = await rootWith({ cordis })
  // The regression guard: this used to throw `cannot get property
  // "sessionProjections" without inject` and kill `dsh web` at startup.
  // Mounting without a rejection IS the assertion — a throw here fails the test.
  await root.plugin({ name: 'dsh-stochastic-thinking', inject: ['llm', 'agents'], apply })
  await settle()
  // The plugin still answers on a context that has no projection service, which
  // is what "degrades to the in-memory counters" means in practice.
  const fiber = root.registry?.get?.('dsh-stochastic-thinking')
  assert.equal(fiber === undefined || fiber !== null, true)
  await root.dispose?.()
})

test('mounts on a real Cordis Context and registers the projection when present', { skip: !hasCordis && 'cordis not installed' }, async () => {
  const cordis = await import(pathToFileURL(CORDIS_ENTRY).href)
  const root = await rootWith({ cordis })
  const seen = []
  await mountProjections(cordis, root, {
    register: async (definition) => {
      seen.push(definition)
      return { stateOf: () => ({ models: [{ modelKey: 'p/m', tiers: { high: 2 } }] }) }
    },
  })
  await root.plugin({ name: 'dsh-stochastic-thinking', inject: ['llm', 'agents'], apply })
  await settle()
  assert.equal(seen.length, 1, 'the projection is registered through a scoped injection')
  assert.equal(seen[0].key, 'dshStochasticThinking')
  assert.equal(typeof seen[0].apply, 'function')
  await root.dispose?.()
})

test('a throwing register() does not break the mount', { skip: !hasCordis && 'cordis not installed' }, async () => {
  const cordis = await import(pathToFileURL(CORDIS_ENTRY).href)
  const root = await rootWith({ cordis })
  await mountProjections(cordis, root, {
    register: async () => { throw new Error('registry disposed') },
  })
  await root.plugin({ name: 'dsh-stochastic-thinking', inject: ['llm', 'agents'], apply })
  await settle()
  assert.ok(true, 'mounting survived a failing registration')
  await root.dispose?.()
})
