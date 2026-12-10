/**
 * Durable state: the json file, its atomic write, the two-layer read order, the
 * size limits applied on every write, and the "clear everything" action.
 *
 * Every test runs against a throwaway `DSH_HOME` under the OS temp directory, so
 * the real `~/.dsh` state is never touched.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  DEBOUNCE_MS,
  DEFAULT_MAX_MODELS,
  DEFAULT_MAX_SESSIONS_PER_MODEL,
  FILE_NAME,
  applyLimits,
  createPersistence,
  createSessionStore,
  emptyState,
  loadState,
  normalizeConfig,
  parseState,
  resolveProfile,
  restorePersistence,
  statePath,
  writeStateNow,
} from '../dist/index.js'

/** A fresh home directory per test, removed afterwards (sync or async body). */
function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'st-state-'))
  let result
  try {
    result = fn(home)
  } catch (error) {
    rmSync(home, { recursive: true, force: true })
    throw error
  }
  if (result !== null && typeof result?.then === 'function') {
    return result.finally(() => rmSync(home, { recursive: true, force: true }))
  }
  rmSync(home, { recursive: true, force: true })
  return result
}

/** Read the document the store published. */
function readState(home) {
  return JSON.parse(readFileSync(statePath(home), 'utf8'))
}

/** A model node with one profile and an explicit recency. */
function node(updatedAt, profile = { stochasticActive: true }, sessions = {}) {
  return { ...profile, updatedAt, sessions }
}

// ---------------------------------------------------------------------------
// 1. The file itself
// ---------------------------------------------------------------------------

test('the state file lives under DSH_HOME and is created on first write', () => {
  withHome((home) => {
    const path = statePath(home)
    assert.equal(path, join(home, FILE_NAME))
    assert.equal(existsSync(path), false, 'nothing is written before the first save')

    const store = createSessionStore()
    store.patch('s1', 'p/m', { stochasticActive: true })
    writeStateNow(path, { version: 1, models: store.modelNodes() })

    assert.equal(existsSync(path), true)
    const document = readState(home)
    assert.equal(document.version, 1)
    assert.deepEqual(Object.keys(document.models), ['p/m'])
    assert.equal(document.models['p/m'].stochasticActive, true)
    // The conversation record lives INSIDE the model node.
    assert.equal(document.models['p/m'].sessions.s1.stochasticActive, true)
  })
})

test('a write leaves no temporary file behind', () => {
  withHome((home) => {
    const path = statePath(home)
    writeStateNow(path, emptyState())
    writeStateNow(path, { version: 1, models: { 'p/m': node(1) } })
    assert.deepEqual(readdirSync(home), [FILE_NAME])
    assert.equal(readState(home).models['p/m'].stochasticActive, true)
  })
})

test('a missing file is a first run, not an error', () => {
  withHome((home) => {
    const result = loadState(home)
    assert.equal(result.created, true)
    assert.equal(result.backup, undefined)
    assert.deepEqual(result.state, emptyState())
  })
})

test('a corrupt file is moved aside and rebuilt, never crashing the plugin', () => {
  withHome((home) => {
    const path = statePath(home)
    writeFileSync(path, '{ this is not json', 'utf8')
    const result = loadState(home, 1234)
    assert.equal(result.created, true)
    assert.equal(result.backup, `${path}.corrupt-1234`)
    assert.equal(readFileSync(result.backup, 'utf8'), '{ this is not json')
    assert.deepEqual(result.state, emptyState())
  })
})

test('an unknown or malformed record is dropped, the rest is kept', () => {
  const parsed = parseState(JSON.stringify({
    version: 1,
    models: {
      'p/m': { stochasticActive: true, weights: { high: 2, bad: 'x' }, junk: 1, sessions: { s1: { firstTurnEffort: 'max', updatedAt: 5 } } },
      'p/empty': { junk: true },
    },
  }))
  assert.deepEqual(Object.keys(parsed.models), ['p/m'], 'a node with no known field is dropped')
  assert.deepEqual(parsed.models['p/m'].weights, { high: 2 }, 'non-numeric weights are dropped')
  assert.equal(parsed.models['p/m'].junk, undefined, 'unknown fields are dropped')
  assert.equal(parsed.models['p/m'].sessions.s1.firstTurnEffort, 'max')
  assert.equal(parsed.models['p/m'].sessions.s1.updatedAt, 5)
})

test('the debounced save collapses a burst into one publication', async () => {
  await withHome(async (home) => {
    const store = createSessionStore()
    const persistence = createPersistence(store, { home, debounceMs: 20 })
    assert.equal(persistence.path, statePath(home))
    for (const sessionId of ['a', 'b', 'c']) store.patch(sessionId, 'p/m', { stochasticActive: true })
    persistence.save()
    persistence.save()
    persistence.save()
    assert.equal(existsSync(persistence.path), false, 'nothing is written synchronously')
    await new Promise((resolve) => setTimeout(resolve, 60))
    const document = readState(home)
    assert.deepEqual(Object.keys(document.models['p/m'].sessions).sort(), ['a', 'b', 'c'])
    persistence.dispose()
  })
})

test('flush writes immediately and dispose cancels a pending write', async () => {
  await withHome(async (home) => {
    const store = createSessionStore()
    const persistence = createPersistence(store, { home, debounceMs: 1000 })
    store.patch('s1', 'p/m', { stochasticActive: true })
    persistence.flush()
    assert.equal(existsSync(persistence.path), true, 'flush does not wait for the timer')

    store.patch('s2', 'p/m', { stochasticActive: true })
    persistence.save()
    persistence.dispose()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(Object.keys(readState(home).models['p/m'].sessions).includes('s2'), false)
  })
})

test('the default debounce is the documented 200ms', () => {
  assert.equal(DEBOUNCE_MS, 200)
})

// ---------------------------------------------------------------------------
// 2. Two-layer read order: session > model default > dynamic init
// ---------------------------------------------------------------------------

test('a read walks session, then model default, then the dynamic init', () => {
  const store = createSessionStore({ weightInitMode: 'equal' })
  // Nothing stored: the preview is already a concrete, equal table over exactly
  // the tiers this model advertises, so activating it can be saved verbatim.
  const init = store.read('s1', 'p/m', { offered: ['none', 'medium', 'high'] })
  assert.equal(init.source, 'init')
  assert.equal(init.overridden, false)
  assert.deepEqual(init.weights, { none: 1, medium: 1, high: 1 }, 'equal init materializes every tier')
  assert.equal(init.firstTurnEffort, 'high', 'forced tiers default to the model’s last tier')
  assert.equal(init.toolErrorEffort, 'high')
  assert.equal(init.stochasticActive, false, 'a session nobody configured is not sampling')

  // A model default applies to every conversation of that model.
  store.loadModels({ 'p/m': { ...node(1), stochasticActive: true, weights: { medium: 3 }, firstTurnEffort: 'high' } })
  const fromModel = store.read('s1', 'p/m')
  assert.equal(fromModel.source, 'model')
  assert.equal(fromModel.stochasticActive, true)
  assert.deepEqual(fromModel.weights, { medium: 3 })

  // A conversation record wins over the model default.
  store.loadModels({
    'p/m': { ...node(1), stochasticActive: true, weights: { medium: 3 }, sessions: { s1: { stochasticActive: false, weights: { high: 1 }, updatedAt: 1 } } },
  })
  const fromSession = store.read('s1', 'p/m')
  assert.equal(fromSession.source, 'session')
  assert.equal(fromSession.overridden, true)
  assert.equal(fromSession.stochasticActive, false)
  assert.deepEqual(fromSession.weights, { high: 1 })
})

test('the dynamic init follows weightInitMode', () => {
  const defaults = { stochasticActive: false, weights: {}, firstTurnEffort: 'max', toolErrorEffort: 'high', weightInitMode: 'equal' }
  const offered = ['none', 'medium', 'high']

  const equal = resolveProfile({}, defaults, { offered })
  assert.deepEqual(equal.weights, { none: 1, medium: 1, high: 1 }, 'equal materializes one concrete weight per tier')
  assert.equal(equal.firstTurnEffort, 'high', 'even the preview names a live tier')

  const random = resolveProfile({}, { ...defaults, weightInitMode: 'random' }, {
    offered,
    random: (() => {
      let value = 0
      return () => {
        value = (value + 0.37) % 1
        return value
      }
    })(),
  })
  assert.deepEqual(Object.keys(random.weights).sort(), offered.slice().sort(), 'random covers every advertised tier')
  assert.ok(Object.values(random.weights).every((weight) => weight > 0), 'and never zeroes a tier out')
})

test('a stored profile is never overridden by the initialization strategy', () => {
  const defaults = { stochasticActive: false, weights: {}, firstTurnEffort: 'max', toolErrorEffort: 'high', weightInitMode: 'random' }
  const stored = resolveProfile(
    { node: { ...node(1), stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'low' } },
    defaults,
    { offered: ['none', 'medium', 'high'], random: () => 0.9 },
  )
  assert.deepEqual(stored.weights, { high: 1 }, 'the stored table wins outright')
  assert.equal(stored.firstTurnEffort, 'low')
})

// ---------------------------------------------------------------------------
// 3. Double write: session record + model default
// ---------------------------------------------------------------------------

test('an edit writes both layers, so a new conversation inherits it', () => {
  const store = createSessionStore()
  store.patch('old', 'p/m', { stochasticActive: true, weights: { medium: 2, high: 1 }, firstTurnEffort: 'high' })

  const edited = store.read('old', 'p/m')
  assert.equal(edited.source, 'session')
  assert.deepEqual(edited.weights, { medium: 2, high: 1 })

  const fresh = store.read('brand-new', 'p/m')
  assert.equal(fresh.source, 'model')
  assert.equal(fresh.stochasticActive, true)
  assert.deepEqual(fresh.weights, { medium: 2, high: 1 })
  assert.equal(fresh.firstTurnEffort, 'high')

  assert.equal(store.modelNodes()['p/m'].stochasticActive, true)
  assert.deepEqual(Object.keys(store.modelNodes()['p/m'].sessions), ['old'], 'only the editing conversation gets a record')
})

test('editing a model does not disturb another conversation that customized it', () => {
  const store = createSessionStore()
  store.patch('a', 'p/m', { stochasticActive: true, weights: { low: 1 } })
  store.patch('b', 'p/m', { stochasticActive: false, weights: { max: 1 } })
  assert.deepEqual(store.modelNodes()['p/m'].weights, { max: 1 }, 'b edited last, so it is the model default')
  assert.deepEqual(store.read('a', 'p/m').weights, { low: 1 })
  assert.equal(store.read('a', 'p/m').source, 'session')
})

test('a draw is not a preference: it never creates a stored record', () => {
  const store = createSessionStore()
  store.patch('s1', 'p/m', { record: { effort: 'high', reason: 'sample', roll: 0.4 } })
  assert.deepEqual(store.modelNodes(), {}, 'a draw writes no model node')
  // The store keeps profiles only: draw statistics fold the session log instead
  // (see `hits.ts`), so nothing is counted here.
  assert.equal(store.read('s1', 'p/m').source, 'init')
})

test('a conversation without its own record reads the model default', () => {
  const store = createSessionStore()
  store.patch('s1', 'p/m', { stochasticActive: true, weights: { high: 1 } })
  assert.equal(store.read('s1', 'p/m').source, 'session')
  // `s2` never customized this model, so it resolves to the model default.
  assert.equal(store.read('s2', 'p/m').source, 'model')
  assert.deepEqual(store.read('s2', 'p/m').weights, { high: 1 })
})

// ---------------------------------------------------------------------------
// 4. Recency: using a model keeps it alive
// ---------------------------------------------------------------------------

test('a draw refreshes the recency of the model and of its conversation record', () => {
  const store = createSessionStore()
  store.patch('s1', 'p/m', { stochasticActive: true })
  const before = store.modelNodes()['p/m']
  // Force a distinguishable timestamp, then touch.
  store.loadModels({ 'p/m': { ...before, updatedAt: 1, sessions: { s1: { ...before.sessions.s1, updatedAt: 1 } } } })
  store.touch('s1', 'p/m')
  const after = store.modelNodes()['p/m']
  assert.ok(after.updatedAt > 1, 'the model node moved forward')
  assert.ok(after.sessions.s1.updatedAt > 1, 'the conversation record moved forward')
})

test('using a model does not create a conversation record out of thin air', () => {
  const store = createSessionStore()
  store.patch('s1', 'p/m', { stochasticActive: true })
  // `s2` never customized this model, so it has no record to refresh.
  store.touch('s2', 'p/m')
  assert.deepEqual(Object.keys(store.modelNodes()['p/m'].sessions), ['s1'])
  assert.equal(store.read('s2', 'p/m').source, 'model')
})

test('touching an unknown model is a no-op', () => {
  const store = createSessionStore()
  store.touch('s1', 'nope/none')
  assert.deepEqual(store.modelNodes(), {})
})

// ---------------------------------------------------------------------------
// 5. Size limits, applied whenever the file is written
// ---------------------------------------------------------------------------

test('the model cap drops the least recently used models, with their conversations', () => {
  const state = {
    version: 1,
    models: {
      'a/m': node(100, {}, { s1: { updatedAt: 1 } }),
      'b/m': node(200, {}, { s1: { updatedAt: 1 } }),
      'c/m': node(300, {}, { s1: { updatedAt: 1 } }),
    },
  }
  const { state: trimmed, droppedModels } = applyLimits(state, { maxModels: 2, maxSessionsPerModel: 100 })
  assert.deepEqual(droppedModels, ['a/m'], 'the oldest model is the one dropped')
  assert.deepEqual(Object.keys(trimmed.models).sort(), ['b/m', 'c/m'])
  // The dropped model took its conversation records with it.
  assert.equal(trimmed.models['a/m'], undefined)
})

test('the per-model session cap drops the oldest conversations', () => {
  const state = {
    version: 1,
    models: {
      'p/m': node(999, {}, {
        s1: { updatedAt: 10 },
        s2: { updatedAt: 20 },
        s3: { updatedAt: 30 },
      }),
    },
  }
  const { state: trimmed, droppedSessions } = applyLimits(state, { maxModels: 10, maxSessionsPerModel: 2 })
  assert.equal(droppedSessions, 1)
  assert.deepEqual(Object.keys(trimmed.models['p/m'].sessions).sort(), ['s2', 's3'], 'the oldest conversation is gone')
})

test('a document under both caps is left completely untouched', () => {
  const state = { version: 1, models: { 'p/m': node(5, {}, { s1: { updatedAt: 1 } }) } }
  const { state: trimmed, droppedModels, droppedSessions } = applyLimits(state, { maxModels: 10, maxSessionsPerModel: 100 })
  assert.deepEqual(droppedModels, [])
  assert.equal(droppedSessions, 0)
  assert.deepEqual(trimmed, state)
})

test('the limits are enforced on every write, not at startup', async () => {
  await withHome(async (home) => {
    const store = createSessionStore()
    const persistence = createPersistence(store, { home, debounceMs: 1, limits: { maxModels: 2, maxSessionsPerModel: 2 } })
    // Three models, written one at a time so each gets its own timestamp.
    for (const key of ['a/m', 'b/m', 'c/m']) {
      store.patch(`s-${key}`, key, { stochasticActive: true })
      await new Promise((resolve) => setTimeout(resolve, 4))
      persistence.flush()
    }
    const document = readState(home)
    assert.equal(Object.keys(document.models).length, 2, 'the file never holds more than the cap')
    assert.equal(document.models['a/m'], undefined, 'the oldest model is gone from disk')
    assert.deepEqual(Object.keys(document.models).sort(), ['b/m', 'c/m'])
    // Memory agrees with the file: the trimmed model is not readable any more.
    assert.equal(store.read('s-a/m', 'a/m').source, 'init')
    persistence.dispose()
  })
})

test('loading never trims the document', () => {
  withHome((home) => {
    // A file over the caps is loaded as-is: trimming is a write-time concern.
    writeStateNow(statePath(home), {
      version: 1,
      models: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`m${i}/x`, node(i)])),
    })
    const store = createSessionStore()
    const result = restorePersistence(store, { home })
    assert.equal(result.droppedModels.length, 0)
    assert.equal(Object.keys(store.modelNodes()).length, 5, 'the plugin does not shrink a file it merely read')
  })
})

test('the config defaults are 10 models and 100 sessions', () => {
  assert.equal(DEFAULT_MAX_MODELS, 10)
  assert.equal(DEFAULT_MAX_SESSIONS_PER_MODEL, 100)
  const config = normalizeConfig({})
  assert.equal(config.maxModels, 10)
  assert.equal(config.maxSessionsPerModel, 100)
})

test('a capacity below 1 or a fraction falls back to a usable value', () => {
  assert.equal(normalizeConfig({ maxModels: 0 }).maxModels, 10, 'zero would disable storage entirely')
  assert.equal(normalizeConfig({ maxModels: -3 }).maxModels, 10)
  assert.equal(normalizeConfig({ maxModels: 'nope' }).maxModels, 10)
  assert.equal(normalizeConfig({ maxModels: 4.9 }).maxModels, 4, 'a fraction is floored to an integer')
  assert.equal(normalizeConfig({ maxSessionsPerModel: 1 }).maxSessionsPerModel, 1, '1 is legal')
})

// ---------------------------------------------------------------------------
// 6. Round trip and the "clear everything" action
// ---------------------------------------------------------------------------

test('state survives a restart: a new store reads the same file', () => {
  withHome((home) => {
    const first = createSessionStore()
    first.patch('conv-1', 'p/m', { stochasticActive: true, weights: { medium: 4, high: 1 } })
    writeStateNow(statePath(home), { version: 1, models: first.modelNodes() })

    const second = createSessionStore()
    const result = restorePersistence(second, { home })
    assert.equal(result.created, false)

    const restored = second.read('conv-1', 'p/m')
    assert.equal(restored.source, 'session')
    assert.equal(restored.stochasticActive, true)
    assert.deepEqual(restored.weights, { medium: 4, high: 1 })

    const fresh = second.read('conv-2', 'p/m')
    assert.equal(fresh.source, 'model')
    assert.equal(fresh.stochasticActive, true)
  })
})

test('clear empties memory and publishes an empty document without deleting the file', () => {
  withHome((home) => {
    const store = createSessionStore()
    const persistence = createPersistence(store, { home, debounceMs: 1 })
    store.patch('s1', 'p/m', { stochasticActive: true })
    persistence.flush()
    assert.equal(existsSync(persistence.path), true)

    persistence.clear()

    // The file still EXISTS: deleting it would break the next save, and an
    // uninstall-time clear must leave a readable (empty) document behind.
    assert.equal(existsSync(persistence.path), true, 'the file is rewritten, never unlinked')
    assert.deepEqual(readState(home), { version: 1, models: {} })
    // Memory forgot everything too.
    assert.deepEqual(store.modelNodes(), {})
    assert.equal(store.read('s1', 'p/m').source, 'init')
    assert.equal(store.read('s1', 'p/m').stochasticActive, false)

    // And the handle can still save afterwards.
    store.patch('s2', 'p/m', { stochasticActive: true })
    persistence.flush()
    assert.deepEqual(Object.keys(readState(home).models), ['p/m'])
    persistence.dispose()
  })
})

test('a pending debounced write is cancelled by clear', async () => {
  await withHome(async (home) => {
    const store = createSessionStore()
    const persistence = createPersistence(store, { home, debounceMs: 5 })
    store.patch('s1', 'p/m', { stochasticActive: true })
    persistence.save()
    persistence.clear()
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The queued write must not resurrect what was just cleared.
    assert.deepEqual(readState(home), { version: 1, models: {} })
    persistence.dispose()
  })
})

test('the plugin config carries no tier or weight state any more', () => {
  const config = normalizeConfig({ enabled: true, weightInitMode: 'equal', log: false })
  assert.deepEqual(Object.keys(config).sort(), ['enabled', 'log', 'maxModels', 'maxSessionsPerModel', 'weightInitMode'])
})
