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

/**
 * The Node standard library, narrowed to what this plugin uses.
 *
 * `@types/node` is not a dependency of this package (it ships a browser bundle
 * from the same `src/`, which must not see Node globals), so the handful of
 * functions `persistence.ts` needs are declared here instead.
 */
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function writeFileSync(path: string, data: string, encoding: 'utf8'): void
  export function renameSync(from: string, to: string): void
  export function mkdirSync(path: string, options: { recursive: boolean; mode?: number }): string | undefined
}

declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function dirname(path: string): string
  /** Split a path into its root, so an ancestor walk knows where to stop. */
  export function parse(path: string): { root: string; dir: string; base: string }
}

declare module 'node:url' {
  /** `file://` URL of a filesystem path, which is what `import()` accepts. */
  export function pathToFileURL(path: string): { href: string }
  /** The filesystem path a `file://` URL points at. */
  export function fileURLToPath(url: string | { href: string }): string
}

/** The subset of `process` used outside the browser bundle. */
declare const process: {
  env: Record<string, string | undefined>
  pid: number
  /** `argv[1]` is the CLI entry point, which locates the running install. */
  argv: string[]
}

/** The subset of `import.meta` the server bundle reads. */
interface ImportMeta {
  url: string
}

/** The subset of Node's timer handle type. */
interface NodeTimer {
  unref?: () => void
}
