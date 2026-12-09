/**
 * Ambient declarations for the modules this plugin imports without loading
 * their (host-only, React-version-coupled) types.
 */

declare module '@deepseek-ai/schemastery' {
  interface Schema<T = unknown> {
    default(value: T): Schema<T>
    description(text: string): Schema<T>
    min(value: number): Schema<T>
    max(value: number): Schema<T>
    step(value: number): Schema<T>
    [key: string]: unknown
  }
  /** The subset of the schemastery surface `src/server/config.ts` uses. */
  const Schema: {
    object(shape: Record<string, unknown>): Schema<Record<string, unknown>> & { description(text: string): unknown }
    boolean(): Schema<boolean>
    number(): Schema<number>
    string(): Schema<string>
    union(values: ReadonlyArray<string>): Schema<string>
    dict(inner: Schema<number>): Schema<Record<string, number>>
    any(): Schema<unknown>
  }
  export default Schema
}

declare module '@deepseek-ai/cordis' {
  /** The plugin context, narrowed to what this plugin calls. */
  export interface Context {
    on(event: string, listener: (...args: unknown[]) => unknown): () => void
    inject(deps: string[], callback: (scoped: Context) => unknown): unknown
    effect(callback: () => unknown, label?: string): unknown
    get(name: string): unknown
  }
}
