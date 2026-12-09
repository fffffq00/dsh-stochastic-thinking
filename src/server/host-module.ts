/**
 * Reaching the HOST's own modules from a plugin bundle.
 *
 * A plugin lives under its own install tree, so a bare specifier such as
 * `import '@deepseek-ai/dsh-session'` resolves from THERE and fails with
 * `ERR_MODULE_NOT_FOUND`. Official plugins get away with it because they are
 * shipped inside the host package; an installed plugin is not.
 *
 * The host module itself is reachable — the loader that started the running CLI
 * resolved it — but not by the bare specifier. So the candidates are built from
 * where the process actually is:
 *
 * 1. `$DSH_HOME/package.json` — the install root when DSH is installed globally.
 * 2. `<install root>/node_modules/@deepseek-ai/...` — the hoisted layout.
 * 3. Every ancestor of this bundle — the workspace case, where the plugin sits
 *    inside the host's own tree.
 *
 * A miss is never fatal: the caller decides how the feature degrades, and it
 * must say so rather than fail silently.
 */

import { homedir } from 'node:os'
import { dirname, join, parse as parsePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** The package whose exports this plugin borrows. */
const HOST_PACKAGE = '@deepseek-ai/dsh-session'

/**
 * The DSH home directory, mirroring the persistence module.
 * @returns `$DSH_HOME`, or `~/.dsh` when it is not set.
 */
function dshHome(): string {
  const configured = process.env.DSH_HOME
  return configured !== undefined && configured !== '' ? configured : join(homedir(), '.dsh')
}

/**
 * Where the running DSH CLI was started from.
 *
 * `process.argv[1]` is the CLI entry (a `.js` inside the install tree, or the
 * global bin shim). Its directory and every ancestor are candidates.
 * @returns absolute directories, most specific first.
 */
function installRoots(): string[] {
  const roots: string[] = []
  const entry = process.argv[1]
  if (entry !== undefined && entry !== '') {
    let current = dirname(entry)
    const root = parsePath(current).root
    while (current !== root) {
      roots.push(current)
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  return roots
}

/**
 * Every directory a bare `@deepseek-ai/...` specifier could resolve from.
 * @returns absolute `node_modules` parents, deduplicated.
 */
function resolutionRoots(): string[] {
  const roots = [dshHome(), ...installRoots()]
  // The plugin's own location, and every ancestor of it.
  try {
    let current = dirname(fileURLToPath(import.meta.url))
    const root = parsePath(current).root
    while (current !== root) {
      roots.push(current)
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  } catch {
    // A bundle without a file URL (an inline test load) simply contributes none.
  }
  return [...new Set(roots)]
}

/**
 * Candidate specifiers for a host package, in the order they are tried.
 * @param packageName - the bare package name.
 * @returns specifiers `import()` accepts.
 */
export function hostModuleCandidates(packageName = HOST_PACKAGE): string[] {
  const candidates = [packageName]
  for (const root of resolutionRoots()) {
    candidates.push(pathToFileURL(join(root, 'node_modules', ...packageName.split('/'), 'lib', 'index.js')).href)
    candidates.push(pathToFileURL(join(root, 'node_modules', ...packageName.split('/'), 'index.js')).href)
  }
  return [...new Set(candidates)]
}

/**
 * Resolve one export of a host package.
 *
 * The first candidate that loads AND carries the export wins. Nothing is
 * cached: the result is captured once by the caller, because the host module is
 * a singleton for the life of the process.
 * @param exportName - the export this plugin needs.
 * @param packageName - the host package to look in.
 * @returns the export, or undefined when no candidate provided it.
 */
export async function hostExport(exportName: string, packageName = HOST_PACKAGE): Promise<unknown> {
  for (const specifier of hostModuleCandidates(packageName)) {
    try {
      const loaded = await import(specifier) as Record<string, unknown>
      const found = loaded[exportName]
      if (found !== undefined) return found
    } catch {
      // The next candidate may still work; the caller reports the final miss.
    }
  }
  return undefined
}
