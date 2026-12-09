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

declare module 'zod' {
  /** The zod subset this plugin declares its storage records with. */
  interface ZodType<T = unknown> {
    readonly _type?: T
    optional(): ZodType<T | undefined>
  }
  const z: {
    object(shape: Record<string, unknown>): ZodType<Record<string, unknown>>
    string(): ZodType<string>
    number(): ZodType<number>
    boolean(): ZodType<boolean>
    record(key: ZodType<string>, value: ZodType<number>): ZodType<Record<string, number>>
  }
  export default z
}

declare module '@deepseek-ai/dsh-storage-domain' {
  /** One declared table; only its schema matters to the type surface here. */
  interface TableSpec {
    valueSchema: unknown
  }
  /** A domain declaration, opaque to this plugin beyond `name`. */
  interface DomainSpec {
    name: string
  }
  /**
   * Declare one storage domain.
   * @param spec - name, version and table schemas.
   * @returns the declaration handed to `storageDomain.open`.
   */
  export function defineDomain(spec: {
    name: string
    version: number
    tables: Record<string, TableSpec>
  }): DomainSpec
}
