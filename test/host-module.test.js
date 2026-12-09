/**
 * The plugin must reach the HOST's `appendPluginRecord` without importing the
 * host package by its bare specifier.
 *
 * A plugin installed under its own `node_modules` cannot resolve
 * `@deepseek-ai/dsh-session` from there. The original code side-stepped this by
 * calling `session.appendPluginRecord(...)` — a method that does not exist on a
 * real `Session` — so every draw record was dropped and the breakdown was empty
 * after each restart. These tests pin the resolution contract that replaced it.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { hostExport, hostModuleCandidates } from '../dist/index.js'

test('candidate specifiers cover the bare name and absolute fallbacks', () => {
  const candidates = hostModuleCandidates()
  assert.ok(candidates.length > 1, 'the bare specifier alone is not enough for an installed plugin')
  assert.equal(candidates[0], '@deepseek-ai/dsh-session')
  for (const specifier of candidates.slice(1)) {
    assert.match(specifier, /^file:\/\//u, 'fallbacks are file URLs, which import() accepts on every platform')
    assert.match(specifier, /node_modules\/@deepseek-ai\/dsh-session/u)
  }
  assert.equal(new Set(candidates).size, candidates.length, 'candidates are deduplicated')
})

test('a package that does not exist resolves to undefined instead of throwing', async () => {
  assert.equal(await hostExport('appendPluginRecord', '@deepseek-ai/definitely-not-a-real-package'), undefined)
  assert.equal(await hostExport('noSuchExport'), undefined)
})

test('the host module resolves when the running install is reachable', async (t) => {
  // The candidate list is derived from the CLI entry point, so point it at the
  // real installation this test runs against. Skip rather than fail when the
  // host is not installed where the test expects it.
  const hostEntry = 'E:/npm/global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session/lib/index.js'
  if (!existsSync(hostEntry)) {
    t.skip('the host session package is not installed at the expected location')
    return
  }
  const original = process.argv[1]
  process.argv[1] = 'E:/npm/global/node_modules/@deepseek-ai/dsh/lib/bin.js'
  try {
    const writer = await hostExport('appendPluginRecord')
    assert.equal(typeof writer, 'function', 'a real host installation must be found')
    const host = await import(`file:///${hostEntry}`)
    assert.equal(writer, host.appendPluginRecord, 'it is the very function the host loaded')
  } finally {
    process.argv[1] = original
  }
})
