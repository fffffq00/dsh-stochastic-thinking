/**
 * The `llm/stream` contract.
 *
 * The agent loop consumes the waterfall's return value with `yield*`, so the one
 * property that matters is: a listener must return an `AsyncIterable`. These
 * tests drive the REAL registered listener through a fake Cordis waterfall and
 * consume its answer exactly like the loop does — `yield*` inside a generator
 * and `for await...of` — so the historical
 * `yield* (intermediate value) is not async iterable` regression cannot come
 * back unnoticed.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply, forward, forwardProduced, isChunkStream, syncThinkingExtension } from '../dist/index.js'

/** A chunk stream that yields the given chunks. */
async function* streamOf(...chunks) {
  for (const chunk of chunks) yield chunk
}

/**
 * A fake context whose `waterfall` reproduces Cordis' own dispatch: the last
 * registered listener is the outermost one and receives `next`.
 * @returns `{ ctx, run, requests }` — `run()` drives the waterfall like the loop.
 */
function fakeHost() {
  const listeners = { 'llm/stream': [] }
  const ctx = {
    on(event, listener) {
      ;(listeners[event] ??= []).push(listener)
      return () => {}
    },
    get(service) {
      if (service === 'llm') {
        return {
          listProviders: () => [{ id: 'p' }],
          listModels: async () => [{ id: 'm', reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }],
        }
      }
      if (service === 'agents') return { get: () => undefined, list: () => [] }
      return undefined
    },
    /**
     * Cordis defers a scoped injection until the service exists; this double has
     * no services to wait for, so the callback simply never runs. The projection
     * then stays unregistered, which is the documented degrade path.
     */
    inject(_services, _callback) {
      return () => {}
    },
  }
  /**
   * Dispatch the waterfall: each listener wraps the next one's answer.
   * @param options - the request the loop hands the service.
   * @param produce - the innermost adapter stream.
   * @returns whatever the outermost listener returned.
   */
  const run = (options, produce) => {
    let inner = produce
    for (const listener of listeners['llm/stream']) {
      const next = inner
      inner = () => listener(options, next)
    }
    return inner()
  }
  return { ctx, run, listeners }
}

test('the registered llm/stream listener returns an AsyncIterable, not a promise', () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: true, log: false })
  const returned = host.run({ provider: 'p', model: 'm', reasoningEffort: 'high' }, () => streamOf('a', 'b'))
  assert.equal(typeof returned?.then, 'undefined', 'a promise would break the loop\'s yield*')
  assert.equal(isChunkStream(returned), true)
  assert.equal(typeof returned[Symbol.asyncIterator], 'function')
})

test('the loop can consume the intercepted stream with yield*', async () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: true, log: false })
  const returned = host.run({ provider: 'p', model: 'm', reasoningEffort: 'high' }, () => streamOf('a', 'b'))

  // Exactly what dsh-agent-loop does.
  async function* loop() {
    yield* returned
  }
  const seen = []
  for await (const chunk of loop()) seen.push(chunk)
  assert.deepEqual(seen, ['a', 'b'])
})

test('the loop can consume the intercepted stream with for await...of', async () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: true, log: false })
  const seen = []
  for await (const chunk of host.run({ provider: 'p', model: 'm' }, () => streamOf(1, 2, 3))) seen.push(chunk)
  assert.deepEqual(seen, [1, 2, 3])
})

test('the extension is applied before the downstream stream starts', async () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: true, log: false })
  const request = { provider: 'p', model: 'm', reasoningEffort: 'off', thinking: { type: 'enabled' } }
  let seenAtProduce
  const returned = host.run(request, () => {
    seenAtProduce = { ...request.thinking }
    return streamOf('x')
  })
  // The producer runs lazily, on the first pull — but the extension was written
  // before it, which is the ordering the contract needs.
  assert.equal(seenAtProduce, undefined)
  for await (const _chunk of returned) break
  assert.deepEqual(seenAtProduce, { type: 'disabled' })
})

test('a disabled plugin still returns a consumable stream', async () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: false, log: false })
  const seen = []
  for await (const chunk of host.run({ provider: 'p', model: 'm' }, () => streamOf('a'))) seen.push(chunk)
  assert.deepEqual(seen, ['a'])
})

test('a non-iterable downstream answer yields an empty, consumable stream', async () => {
  const host = fakeHost()
  apply(host.ctx, { enabled: true, log: false })
  const returned = host.run({ provider: 'p', model: 'm' }, () => ({ not: 'a stream' }))
  assert.equal(isChunkStream(returned), true)
  const seen = []
  for await (const chunk of returned) seen.push(chunk)
  assert.deepEqual(seen, [])
})

test('forward and forwardProduced delegate return() to the source', async () => {
  let closed = false
  const source = {
    [Symbol.asyncIterator]() {
      return {
        async next() { return { done: false, value: 'x' } },
        async return() { closed = true; return { done: true, value: undefined } },
      }
    },
  }
  for await (const _chunk of forward(source)) break
  assert.equal(closed, true, 'breaking the consumer must close the producer')

  closed = false
  for await (const _chunk of forwardProduced(() => source)) break
  assert.equal(closed, true)
})

test('syncThinkingExtension never touches a stream or a frozen request', () => {
  const stream = streamOf('a')
  assert.equal(syncThinkingExtension(stream), undefined)
  assert.equal(isChunkStream(stream), true, 'the stream protocol is intact')

  const frozen = Object.freeze({ reasoningEffort: 'high', thinking: { type: 'disabled' } })
  assert.equal(syncThinkingExtension(frozen), undefined)
  assert.deepEqual(frozen.thinking, { type: 'disabled' }, 'a frozen request is never written')

  const request = { reasoningEffort: 'low', thinking: { type: 'disabled' } }
  assert.equal(syncThinkingExtension(request), 'low')
  assert.deepEqual(request.thinking, { type: 'enabled' })
})
