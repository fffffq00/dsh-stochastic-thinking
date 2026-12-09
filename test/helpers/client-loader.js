/**
 * The CommonJS shim of DSH's `window.__ModuleLoader__.load({ id, factory })`
 * contract, shared by every browser-side test.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
export const CLIENT_PATH = join(here, '..', '..', 'dist', 'client.js')

export const require = createRequire(import.meta.url)
export const React = require('react')
export const renderToStaticMarkup = require('react-dom/server').renderToStaticMarkup

/**
 * Run client.js inside the browser module-loader contract, giving it only
 * `react` (exactly what the shell provides).
 * @returns the exports the plugin registered.
 */
export function loadClient() {
  const source = readFileSync(CLIENT_PATH, 'utf8')
  const win = {
    location: { origin: 'http://127.0.0.1:0' },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  let captured
  win.__ModuleLoader__ = {
    load: (definition) => {
      captured = definition.factory((specifier) => {
        if (specifier === 'react' || specifier.startsWith('react/')) return require(specifier)
        throw new Error(`client.js required an unexpected module: ${specifier}`)
      })
    },
  }
  new Function(
    'window', 'document', 'CustomEvent', 'console', 'setInterval', 'clearInterval', 'fetch',
    `${source}\n//# sourceURL=client.js`,
  )(win, undefined, class { }, console, () => 0, () => { }, () => Promise.reject(new Error('offline')))
  assert.ok(captured !== undefined, 'client.js did not register through __ModuleLoader__.load')
  return captured
}
