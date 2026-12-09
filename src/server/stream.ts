/**
 * The `llm/stream` stream contract.
 *
 * `LlmService.stream()` runs the request through the `llm/stream` waterfall and
 * returns whatever the outermost listener returns. The agent loop consumes that
 * value with `yield*`, so a listener MUST hand back an `AsyncIterable` — never a
 * promise. A plain `async` listener breaks the loop with
 * `yield* (intermediate value) is not async iterable`.
 *
 * Every wrapper here is therefore an async generator: `yield*` forwards every
 * chunk and propagates `return()`/`throw()`, so cancellation and errors work.
 */

export type ChunkStream = AsyncIterable<unknown>

export function isChunkStream(value: unknown): value is ChunkStream {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as { [Symbol.asyncIterator]?: unknown }
  return typeof candidate[Symbol.asyncIterator] === 'function'
}

/**
 * Forward every chunk of one stream: the single interception primitive of the
 * plugin. `yield*` delegates `next()`, `return()` and `throw()` to the source
 * iterator, so a wrapper can never detach the consumer from the producer.
 */
export async function* forward(source: ChunkStream): AsyncGenerator<unknown, void, undefined> {
  yield* source
}

/**
 * Run a producer and forward the stream it returns. The producer is invoked on
 * the first `next()` rather than at hook time, which keeps the waterfall lazy
 * exactly like the host's own `next()` chain.
 */
export async function* forwardProduced(
  produce: () => unknown,
  onInvalid?: (value: unknown) => void,
): AsyncGenerator<unknown, void, undefined> {
  const source = produce()
  if (!isChunkStream(source)) {
    onInvalid?.(source)
    return
  }
  yield* forward(source)
}
