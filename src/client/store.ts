/**
 * The smallest observable a slot can subscribe to.
 *
 * Every store method closes over the store value itself (`statsStore`,
 * `stateStore`), so a detached helper reference keeps working and TypeScript
 * keeps the exact signature — `Object.assign` with `this` typing would drop it.
 * This module therefore only knows about *one* value: the callers layer their
 * own methods on top of `createStore`.
 */

/** A value with subscribers. */
export interface Store<T> {
  snapshot(): T
  subscribe(listener: () => void): () => void
  emit(next: T): void
}

/**
 * Create a store around one value.
 * @param initial - the starting value.
 * @returns the store.
 */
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
