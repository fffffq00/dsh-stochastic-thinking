/**
 * The smallest observable a slot can subscribe to. It knows about *one* value
 * only; callers layer their own methods on top of `createStore` (see `./api.ts`
 * for why those methods close over the store value instead of using `this`).
 */

export interface Store<T> {
  snapshot(): T
  subscribe(listener: () => void): () => void
  emit(next: T): void
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    snapshot() {
      return state
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(next: T) {
      state = next
      for (const listener of listeners) listener()
    },
  }
}
