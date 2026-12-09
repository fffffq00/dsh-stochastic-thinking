/**
 * Durable state: the json file, its atomic write, the two-layer read order and
 * the LRU bound.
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
  FILE_NAME,
  SESSION_LIMIT,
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
    // The body is async: keep the directory alive until it settles.
    return result.finally(() => rmSync(home, { recursive: true, force: true }))
  }
  rmSync(home, { recursive: true, force: true })
  return result
}

/** Read the document the store published. */
function readState(home) {
  return JSON.parse(readFileSync(statePath(home), 'utf8'))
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
    writeStateNow(path, { version: 1, models: store.modelProfiles(), sessions: store.sessionRecords() })

    assert.equal(existsSync(path), true)
    const document = readState(home)
    assert.equal(document.version, 1)
    assert.deepEqual(Object.keys(document.models), ['p/m'])
    assert.deepEqual(Object.keys(document.sessions), ['s1'])
    assert.equal(document.sessions.s1.models['p/m'].stochasticActive, true)
  })
})

test('a write leaves no temporary file behind', () => {
  withHome((home) => {
    const path = statePath(home)
    writeStateNow(path, emptyState())
    writeStateNow(path, { version: 1, models: { 'p/m': { stochasticActive: true } }, sessions: {} })
    // The atomic replace publishes through `<file>.<pid>.tmp`; nothing may remain.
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
    assert.equal(existsSync(result.backup), true, 'the original bytes are kept')
    assert.equal(readFileSync(result.backup, 'utf8'), '{ this is not json')
    assert.deepEqual(result.state, emptyState())
  })
})

test('an unknown or malformed record is dropped, the rest is kept', () => {
  const parsed = parseState(JSON.stringify({
    version: 1,
    models: {
      'p/m': { stochasticActive: true, weights: { high: 2, bad: 'x' }, junk: 1 },
      'p/empty': { junk: true },
    },
    sessions: {
      s1: { updatedAt: 5, models: { 'p/m': { firstTurnEffort: 'max' } } },
      broken: 'not an object',
    },
  }))
  assert.deepEqual(Object.keys(parsed.models), ['p/m'], 'a record with no known field is dropped')
  assert.deepEqual(parsed.models['p/m'].weights, { high: 2 }, 'non-numeric weights are dropped')
  assert.equal(parsed.models['p/m'].junk, undefined, 'unknown fields are dropped')
  assert.deepEqual(Object.keys(parsed.sessions), ['s1'])
  assert.equal(parsed.sessions.s1.updatedAt, 5)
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
    assert.deepEqual(Object.keys(document.sessions).sort(), ['a', 'b', 'c'], 'the last save wrote everything')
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
    assert.equal(Object.keys(readState(home).sessions).includes('s2'), false, 'a disposed timer never fires')
  })
})

test('the default debounce is the documented 200ms', () => {
  assert.equal(DEBOUNCE_MS, 200)
})

// ---------------------------------------------------------------------------
// 2. Two-layer read order: session > model default > dynamic init
// ---------------------------------------------------------------------------

test('a read walks session, then model default, then the dynamic init', () => {
  withHome((home) => {
    const store = createSessionStore({ weightInitMode: 'equal' })
    // Nothing stored: the preview is "no opinion", which the sampler splits
    // equally over the tiers the model advertises.
    const init = store.read('s1', 'p/m', { offered: ['none', 'medium', 'high'] })
    assert.equal(init.source, 'init')
    assert.equal(init.overridden, false)
    assert.deepEqual(init.weights, {}, 'an equal init stores no tier names at all')
    assert.equal(init.stochasticActive, false, 'a session nobody configured is not sampling')

    // A model default applies to every conversation of that model.
    store.loadModels({ 'p/m': { stochasticActive: true, weights: { medium: 3 }, firstTurnEffort: 'high' } })
    const fromModel = store.read('s1', 'p/m')
    assert.equal(fromModel.source, 'model')
    assert.equal(fromModel.stochasticActive, true)
    assert.deepEqual(fromModel.weights, { medium: 3 })

    // A conversation record wins over the model default.
    store.loadSessions({ s1: { updatedAt: 1, models: { 'p/m': { stochasticActive: false, weights: { high: 1 } } } } })
    const fromSession = store.read('s1', 'p/m')
    assert.equal(fromSession.source, 'session')
    assert.equal(fromSession.overridden, true)
    assert.equal(fromSession.stochasticActive, false)
    assert.deepEqual(fromSession.weights, { high: 1 })
  })
})

test('the dynamic init follows weightInitMode', () => {
  const defaults = { stochasticActive: false, weights: {}, firstTurnEffort: 'max', toolErrorEffort: 'high', weightInitMode: 'equal' }
  const offered = ['none', 'medium', 'high']

  const equal = resolveProfile({}, defaults, { offered })
  assert.deepEqual(equal.weights, {}, 'equal = no table; the sampler splits it evenly')

  const lastUsed = resolveProfile({}, { ...defaults, weightInitMode: 'last-used', weights: { medium: 2 } }, { offered })
  assert.deepEqual(lastUsed.weights, { medium: 2 }, 'last-used reuses the configured table')

  const random = resolveProfile({}, { ...defaults, weightInitMode: 'random' }, {
    offered,
    // A varying source: a constant one would legitimately produce equal weights.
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
    { model: { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'low' } },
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
  withHome(() => {
    const store = createSessionStore()
    store.patch('old', 'p/m', { stochasticActive: true, weights: { medium: 2, high: 1 }, firstTurnEffort: 'high' })

    // The conversation that made the edit.
    const edited = store.read('old', 'p/m')
    assert.equal(edited.source, 'session')
    assert.deepEqual(edited.weights, { medium: 2, high: 1 })

    // A brand-new conversation starts from the model default.
    const fresh = store.read('brand-new', 'p/m')
    assert.equal(fresh.source, 'model')
    assert.equal(fresh.stochasticActive, true)
    assert.deepEqual(fresh.weights, { medium: 2, high: 1 })
    assert.equal(fresh.firstTurnEffort, 'high')

    // The model default really is in the stored layer, not just in the read path.
    assert.equal(store.modelProfiles()['p/m'].stochasticActive, true)
  })
})

test('editing a model does not disturb another conversation that customized it', () => {
  withHome(() => {
    const store = createSessionStore()
    store.patch('a', 'p/m', { stochasticActive: true, weights: { low: 1 } })
    store.patch('b', 'p/m', { stochasticActive: false, weights: { max: 1 } })
    // `b` edited last, so the model default is `b`'s profile.
    assert.deepEqual(store.modelProfiles()['p/m'].weights, { max: 1 })
    // `a` keeps its own record, which the model default change did not touch.
    assert.deepEqual(store.read('a', 'p/m').weights, { low: 1 })
    assert.equal(store.read('a', 'p/m').source, 'session')
  })
})

test('a draw is not a preference: it never creates a stored record', () => {
  withHome(() => {
    const store = createSessionStore()
    store.patch('s1', 'p/m', { record: { effort: 'high', reason: 'sample', roll: 0.4 } })
    assert.deepEqual(store.sessionRecords(), {}, 'a draw writes no profile')
    assert.deepEqual(store.modelProfiles(), {}, 'and no model default')
    assert.equal(store.read('s1', 'p/m').draws, 1, 'the counter still moved')
    assert.equal(store.read('s1', 'p/m').lastEffort, 'high')
  })
})

test('dropping a session record falls back to the model default', () => {
  withHome(() => {
    const store = createSessionStore()
    store.patch('s1', 'p/m', { stochasticActive: true, weights: { high: 1 } })
    assert.equal(store.read('s1', 'p/m').source, 'session')
    store.dropSessionModel('s1', 'p/m')
    assert.equal(store.read('s1', 'p/m').source, 'model', 'the model default is still there')
    assert.deepEqual(store.read('s1', 'p/m').weights, { high: 1 })
  })
})

// ---------------------------------------------------------------------------
// 4. LRU bound
// ---------------------------------------------------------------------------

test(`only the ${SESSION_LIMIT} most recently active conversations are kept`, () => {
  withHome(() => {
    const store = createSessionStore()
    for (let i = 0; i < SESSION_LIMIT + 20; i++) {
      store.patch(`s${i}`, 'p/m', { stochasticActive: true })
    }
    const kept = Object.keys(store.sessionRecords())
    assert.equal(kept.length, SESSION_LIMIT)
    // The first 20 writes are the least recent and were evicted.
    assert.equal(kept.includes('s0'), false, 'the oldest record was evicted')
    assert.equal(kept.includes('s19'), false)
    assert.equal(kept.includes('s20'), true, 'the survivors are the recent ones')
    assert.equal(kept.includes(`s${SESSION_LIMIT + 19}`), true)
  })
})

test('touching an old conversation makes it recent again', () => {
  withHome(() => {
    const store = createSessionStore()
    for (let i = 0; i < SESSION_LIMIT; i++) store.patch(`s${i}`, 'p/m', { stochasticActive: true })
    // `s0` is the oldest; a new edit must move it to the back of the queue.
    store.patch('s0', 'p/m', { weights: { high: 1 } })
    store.patch('fresh', 'p/m', { stochasticActive: true })
    const kept = Object.keys(store.sessionRecords())
    assert.equal(kept.length, SESSION_LIMIT)
    assert.equal(kept.includes('s0'), true, 'the touched conversation survived')
    assert.equal(kept.includes('s1'), false, 'the real oldest one was evicted')
  })
})

test('the cap also holds when a file with too many records is loaded', () => {
  withHome(() => {
    const store = createSessionStore()
    const records = {}
    for (let i = 0; i < SESSION_LIMIT + 5; i++) {
      records[`s${i}`] = { updatedAt: i, models: { 'p/m': { stochasticActive: true } } }
    }
    store.loadSessions(records)
    assert.equal(Object.keys(store.sessionRecords()).length, SESSION_LIMIT)
  })
})

// ---------------------------------------------------------------------------
// 5. Round trip through the real file
// ---------------------------------------------------------------------------

test('state survives a restart: a new store reads the same file', () => {
  withHome((home) => {
    const first = createSessionStore()
    first.patch('conv-1', 'p/m', { stochasticActive: true, weights: { medium: 4, high: 1 } })
    writeStateNow(statePath(home), { version: 1, models: first.modelProfiles(), sessions: first.sessionRecords() })

    const second = createSessionStore()
    const result = restorePersistence(second, { home })
    assert.equal(result.created, false)

    const restored = second.read('conv-1', 'p/m')
    assert.equal(restored.source, 'session')
    assert.equal(restored.stochasticActive, true)
    assert.deepEqual(restored.weights, { medium: 4, high: 1 })

    // And a conversation that never existed still inherits the model default.
    const fresh = second.read('conv-2', 'p/m')
    assert.equal(fresh.source, 'model')
    assert.equal(fresh.stochasticActive, true)
  })
})

test('removing a model drops it from the defaults and from every conversation', () => {
  withHome(() => {
    const store = createSessionStore()
    store.patch('s1', 'p/m', { stochasticActive: true })
    store.patch('s1', 'gone/m', { stochasticActive: true })
    assert.deepEqual(Object.keys(store.modelProfiles()).sort(), ['gone/m', 'p/m'])
    store.dropModel('gone/m')
    assert.deepEqual(Object.keys(store.modelProfiles()), ['p/m'], 'the default is gone')
    assert.deepEqual(Object.keys(store.sessionRecords().s1.models), ['p/m'], 'the conversation copy is gone too')
  })
})

test('the plugin config carries no tier or weight state any more', () => {
  const config = normalizeConfig({ enabled: true, weightInitMode: 'equal', log: false })
  assert.deepEqual(Object.keys(config).sort(), ['enabled', 'log', 'weightInitMode'])
})
