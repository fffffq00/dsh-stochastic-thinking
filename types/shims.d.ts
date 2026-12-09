/** Ambient declarations for host-only modules imported without their real types. */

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

/** `@types/node` is absent: the browser bundle must not see Node globals. */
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
}

declare const process: {
  env: Record<string, string | undefined>
  pid: number
}

interface NodeTimer {
  unref?: () => void
}
