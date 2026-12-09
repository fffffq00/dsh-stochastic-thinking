/**
 * The one coercion from an `unknown` host value to a usable object: `null` and
 * primitives are rejected, everything else is trusted to be the caller's shape.
 */
export function asObject<T>(candidate: unknown): T | undefined {
  return candidate === null || typeof candidate !== 'object' ? undefined : (candidate as T)
}
