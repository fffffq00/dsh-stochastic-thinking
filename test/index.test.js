/**
 * Unit tests for dsh-stochastic-thinking.
 *
 * The pure helpers (sampling, decision rules, effort resolution, failure
 * detection) are tested directly; `apply()` is tested against a minimal fake
 * Cordis context that reproduces the loop's ordering guarantee ?the selection
 * is read after the triggering event is dispatched, never before.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  Config,
  DEFAULT_CONFIG,
  DEFAULT_WEIGHTS,
  LOG_PREFIX,
  apply,
  buildStatePayload,
  createSessionStore,
  decideWeighted,
  drawWeighted,
  formatDecision,
  hasNonZeroExit,
  isToolFailure,
  leastTier,
  normalizeConfig,
  normalizeWeights,
  normalizeWeightsOver,
  resolveEffort,
  syncThinkingExtension,
} from '../dist/index.js'

/** Build a normalized config from overrides. */
function config(overrides = {}) {
  return normalizeConfig({ ...DEFAULT_CONFIG, ...overrides })
}

// ---------------------------------------------------------------------------
// 1. Weighted sampling over the advertised tiers
// ---------------------------------------------------------------------------

/** The tiers a typical route advertises, least first. */
const OFFERED = ['minimal', 'low', 'high', 'max']

test('the draw only ever names an advertised tier', () => {
  const mode = { weights: { minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 } }
  for (let i = 0; i < 500; i++) {
    const decision = decideWeighted(mode, OFFERED, {})
    assert.ok(OFFERED.includes(decision.effort), `drew ${decision.effort}`)
  }
})

test('an empty tier list yields no effort instead of an invented one', () => {
  const decision = decideWeighted({ weights: {} }, [], {})
  assert.equal(decision.effort, undefined)
  assert.equal(decision.reason, 'unsupported')
})

test('a single 100% weight always draws that tier', () => {
  const decision = decideWeighted({ weights: { high: 1 } }, OFFERED, {}, () => 0.5)
  assert.equal(decision.effort, 'high')
  assert.equal(decision.reason, 'sample')
  assert.equal(decision.think, true)
})

test('a draw that lands on a "no reasoning" tier reports think=false', () => {
  const decision = decideWeighted({ weights: { off: 1 } }, ['off', 'low', 'high'], {}, () => 0.5)
  assert.equal(decision.effort, 'off')
  assert.equal(decision.think, false)
})

test('the roll is compared with a strict less-than, so the boundary belongs to the next tier', () => {
  const mode = { weights: { low: 1, high: 1 } }
  assert.equal(decideWeighted(mode, ['low', 'high'], {}, () => 0.0).effort, 'low')
  assert.equal(decideWeighted(mode, ['low', 'high'], {}, () => 0.4999).effort, 'low')
  assert.equal(decideWeighted(mode, ['low', 'high'], {}, () => 0.5).effort, 'high')
})
// ---------------------------------------------------------------------------
// 2. First-step and tool-error overrides
// ---------------------------------------------------------------------------

test('the first step of a human message runs at its configured tier, not the draw', () => {
  const mode = { weights: { minimal: 1 }, firstTurnEffort: 'max', toolErrorEffort: 'high' }
  const decision = decideWeighted(mode, OFFERED, { firstStep: true }, () => 0.99)
  assert.equal(decision.think, true)
  assert.equal(decision.reason, 'first-step')
  assert.equal(decision.effort, 'max', 'the first step uses its own tier, never the sampled one')
})

test('a failed tool runs the next step at the tool-error tier', () => {
  const mode = { weights: { minimal: 1 }, firstTurnEffort: 'max', toolErrorEffort: 'high' }
  const decision = decideWeighted(mode, OFFERED, { toolError: true }, () => 0.99)
  assert.equal(decision.think, true)
  assert.equal(decision.reason, 'tool-error')
  assert.equal(decision.effort, 'high')
})

test('the first-step tier outranks the tool-error tier when both apply', () => {
  const mode = { weights: {}, firstTurnEffort: 'max', toolErrorEffort: 'low' }
  const decision = decideWeighted(mode, OFFERED, { firstStep: true, toolError: true }, () => 0.99)
  assert.equal(decision.reason, 'first-step')
  assert.equal(decision.effort, 'max')
})

test('isToolFailure recognizes errors, exit-code markers, and successes', () => {
  const text = (value) => ({ message: { content: [{ type: 'text', text: value }] } })
  assert.equal(isToolFailure({ error: { name: 'X', code: 'Y' } }), true)
  assert.equal(isToolFailure({ message: { isError: true } }), true)
  assert.equal(isToolFailure(text('[Command finished with exit code 2]')), true)
  assert.equal(isToolFailure(text('[Command finished with exit code -1]')), true)
  assert.equal(isToolFailure(text('[shell exited: code 127]')), true)
  assert.equal(isToolFailure(text('[Command finished with exit code 0]')), false)
  assert.equal(isToolFailure(text('[shell exited: code 0]')), false)
  assert.equal(isToolFailure(text('all good')), false)
  assert.equal(isToolFailure(undefined), false)
  assert.equal(hasNonZeroExit({ message: { content: [] } }), false)
})

// ---------------------------------------------------------------------------
// 3. Effort resolution against the model's advertised tiers
// ---------------------------------------------------------------------------

test('resolveEffort returns the wanted tier when the model offers it', () => {
  assert.equal(resolveEffort('high', ['off', 'low', 'high', 'max']), 'high')
  assert.equal(resolveEffort('max', ['low', 'high', 'max']), 'max')
  // The advertised list is authoritative, even when its ids are unfamiliar.
  assert.equal(resolveEffort('turbo', ['low', 'turbo', 'max']), 'turbo')
})

test('resolveEffort degrades to the nearest offered reasoning tier', () => {
  assert.equal(resolveEffort('max', ['low', 'high']), 'high')
  // An unknown tier name sorts lowest, so the first reasoning tier wins.
  assert.equal(resolveEffort('turbo', ['low', 'high', 'max']), 'low')
  // Nothing reasoning-capable is offered, so the selection is left alone.
  assert.equal(resolveEffort('high', ['off']), undefined)
  assert.equal(resolveEffort('high', []), undefined)
  assert.equal(resolveEffort('high', undefined), undefined)
})

test('resolveEffort turns "no reasoning" into off, or the lowest offered tier', () => {
  assert.equal(resolveEffort(undefined, ['off', 'low', 'high']), 'off')
  assert.equal(resolveEffort(undefined, ['minimal', 'low', 'high']), 'minimal')
  assert.equal(resolveEffort(undefined, ['low', 'high']), 'low')
  assert.equal(resolveEffort(undefined, undefined), undefined)
  assert.equal(resolveEffort(undefined, []), undefined)
})

test('formatDecision prints one observable line per draw', () => {
  assert.equal(
    formatDecision({ think: true, reason: 'sample', roll: 0.07, effort: 'high', probability: 0.1 }),
    `${LOG_PREFIX} 🎲 roll=0.07 -> high (10%)`,
  )
  assert.equal(
    formatDecision({ think: true, reason: 'first-step', roll: 0.5, effort: 'max' }),
    `${LOG_PREFIX} 🎲 roll=0.50 -> max [首步]`,
  )
  assert.equal(
    formatDecision({ think: true, reason: 'tool-error', roll: 0.5, effort: 'low' }),
    `${LOG_PREFIX} 🎲 roll=0.50 -> low [工具报错]`,
  )
})
// ---------------------------------------------------------------------------
// 4. Config normalization / schema
// ---------------------------------------------------------------------------

test('normalizeConfig keeps only the model-independent settings', () => {
  assert.equal(normalizeConfig({}).weightInitMode, 'equal')
  assert.equal(normalizeConfig({ enabled: false }).enabled, false)
  assert.equal(normalizeConfig({ weightInitMode: 'random' }).weightInitMode, 'random')
  // An unknown strategy falls back instead of reaching the sampler. `last-used`
  // was removed outright: it mapped one model's tier vocabulary onto another's.
  assert.equal(normalizeConfig({ weightInitMode: 'last-used' }).weightInitMode, 'equal')
  assert.equal(normalizeConfig({ weightInitMode: 'nonsense' }).weightInitMode, 'equal')
  // A tier list left over from an older patch file is ignored, not half-honored:
  // tiers are per-model state now, never plugin config.
  const stale = normalizeConfig({ firstTurnEffort: 'turbo', weights: { high: 2 }, stochasticActive: true })
  assert.equal(stale.firstTurnEffort, undefined)
  assert.equal(stale.weights, undefined)
  assert.equal(stale.stochasticActive, undefined)
})

test('the exported Schema validates and defaults every setting', () => {
  assert.deepEqual({ ...Config() }, DEFAULT_CONFIG)
  assert.equal(Config({ weightInitMode: 'random' }).weightInitMode, 'random')
  assert.equal(Config({ enabled: false }).enabled, false)
  // No tier or weight field is left in the plugin config.
  const value = Config()
  assert.equal(value.firstTurnEffort, undefined)
  assert.equal(value.weights, undefined)
})

// ---------------------------------------------------------------------------
// 5. apply(): the request-rewrite path against a fake context
// ---------------------------------------------------------------------------

/**
 * Minimal Cordis context that records listeners and reproduces the loop's
 * ordering: an event is dispatched, then the step's selection is read.
 */
function fakeContext({ efforts = ['off', 'low', 'high', 'max'] } = {}) {
  const listeners = {
    'agent/inbox/claimed': [],
    'session/event': [],
    'llm/models-updated': [],
    'llm/adapters-updated': [],
    'llm/stream': [], 'agent/pre-step': [],
  }
  const agents = []
  const ctx = {
    on(event, listener) {
      listeners[event].push(listener)
      return () => {}
    },
    get(service) {
      if (service === 'agents') return { get: id => agents.find(agent => agent.id === id), list: () => [...agents] }
      if (service === 'llm') {
        return {
          listProviders: () => [{ name: 'p' }],
          // The real contract: `listModels` carries no reasoning metadata, the
          // efforts live on `resolveModelInfo`.
          listModels: async () => [{ id: 'm', name: 'm' }],
          resolveModelInfo: async (provider, model) => ({
            provider,
            id: model,
            name: model,
            reasoning: { efforts: efforts.map(id => ({ id, name: id })) },
          }),
        }
      }
      return undefined
    },
    /**
     * Cordis defers a scoped injection until the service exists. This double has
     * no services to wait for, so the callback never runs and the projection
     * stays unregistered — the documented degrade path.
     */
    inject(_services, _callback) { return () => {} },
  }
  // Listeners may return promises now that a draw asks the adapter for the tier
  // list; collecting them keeps a test's assertion after `emit` from racing the
  // decision. `await env.emit(...)` is the contract tests should use.
  const emit = async (event, ...args) => {
    const returned = []
    for (const listener of listeners[event]) returned.push(listener(...args))
    await Promise.all(returned)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  /** Wait for the async capability prime to settle. */
  const ready = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const makeAgent = () => {
    let selection = { provider: 'p', model: 'm', reasoningEffort: 'minimal' }
    /** Events the plugin appended straight to the session log. */
    const appended = []
    const agent = {
      id: `s${agents.length + 1}`,
      session: {
        id: `s${agents.length + 1}`,
        append: (type, data) => { appended.push({ type, data }) },
      },
      model: {
        current: () => ({ ...selection }),
        select: next => {
          // Mirrors the host: an unchanged selection appends nothing.
          if (next.reasoningEffort !== selection.reasoningEffort) selection = { ...next }
        },
      },
      appended,
    }
    agents.push(agent)
    return agent
  }
  return { ctx, emit, ready, makeAgent }
}

/** A direct human prompt. */
const human = { role: 'user', source: { kind: 'user' } }
/** Injected context (AGENTS.md, skill content, ?. */
const injected = { role: 'user', source: { kind: 'runtime-context' } }

/**
 * Configure one session's profile the way the panel does.
 *
 * State is per (session, model) now, so a test must say WHICH model it means;
 * `p/m` is the route `fakeContext` advertises.
 *
 * The strict config guard compares the weight KEY SET with what the model
 * advertises. Tests name only the tier they care about, so fill the rest with
 * explicit zeros — a saved profile always covers every advertised tier now.
 */
function configure(plugin, agent, profile, offered = ['off', 'low', 'high', 'max']) {
  const weights = Object.fromEntries(offered.map((tier) => [tier, profile.weights?.[tier] ?? 0]))
  plugin.sessions.patch(agent.session.id, 'p/m', {
    ...profile,
    weights,
    firstTurnEffort: 'firstTurnEffort' in profile ? profile.firstTurnEffort : offered[offered.length - 1],
    toolErrorEffort: 'toolErrorEffort' in profile ? profile.toolErrorEffort : offered[offered.length - 1],
  })
  return plugin
}

test('apply() samples the offered tiers and never invents one', async () => {
  // A SKIP step falls to the lowest advertised tier; nothing writes a hard-coded
  // "off", because this model does not advertise one.
  const skip = fakeContext()
  const plugin = apply(skip.ctx, { ...DEFAULT_CONFIG, log: false })
  await skip.ready()
  const agent = skip.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { minimal: 1 } })
  skip.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  skip.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  const r1 = skip.emit('agent/inbox/claimed', { agent, message: injected, turn: 1 })
  await r1
  await new Promise(resolve => setTimeout(resolve, 10))
  const applied = agent.model.current().reasoningEffort
  assert.ok(['off', 'low', 'high', 'max'].includes(applied), `unexpected tier ${applied}`)
})

test('apply() samples the weighted tiers a session is configured for', async () => {
  for (const tier of ['low', 'max']) {
    const env = fakeContext()
    const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
    await env.ready()
    const agent = env.makeAgent()
    configure(plugin, agent, { stochasticActive: true, weights: { [tier]: 1 } })
    // A continuation step: no forced first step and no pending tool error.
    await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
    await env.emit('agent/inbox/claimed', { agent, message: injected, turn: 1 })
    await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
    assert.equal(agent.model.current().reasoningEffort, tier)
  }
})

test('apply() runs the first step of a human message at its own tier, then samples', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { minimal: 1 }, firstTurnEffort: 'max' })
  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  assert.equal(agent.model.current().reasoningEffort, 'max', 'the first step uses its configured tier')

  // The following continuation step draws from the weights; the default table
  // favours `minimal`, and nothing ever invents a tier the model lacks.
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.ok(['off', 'low', 'high', 'max'].includes(agent.model.current().reasoningEffort))
})

test('apply() forces THINK on the step after a failed tool call, exactly once', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { low: 1 }, firstTurnEffort: 'low', toolErrorEffort: 'high' })
  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 }) // first step: its own tier
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.equal(agent.model.current().reasoningEffort, 'low', 'a plain step draws the (low) weights')

  await env.emit('session/event', agent.session, {
    type: 'tool/result',
    data: { message: { isError: true }, error: { name: 'E', code: 'X' } },
  })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 2 } })
  assert.equal(agent.model.current().reasoningEffort, 'high', 'the failure forces the tool-error tier')

  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 3 } })
  assert.equal(agent.model.current().reasoningEffort, 'low', 'the failure informs exactly one step')
})

test('apply() draws at most once for the same step identity', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { low: 1, max: 1 } })

  // The store's last decision names the step that was just decided: that is the
  // only draw record the server keeps now that the counters are gone.
  const drewFor = async () => (await plugin.statePayload(agent.session.id)).last
  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  const afterFirst = agent.model.current().reasoningEffort
  assert.ok(await drewFor() !== null, 'the step drew exactly once')

  // The host may report the same finished step again; that must not redraw.
  const first = await drewFor()
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.deepEqual(await drewFor(), first, 'a repeated step/end for the same step does not draw again')
  assert.equal(agent.model.current().reasoningEffort, afterFirst, 'the selection is unchanged')

  // A genuinely new step draws again, and it is the one the store remembers.
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 2 } })
  assert.equal((await plugin.statePayload(agent.session.id)).lastDecision?.sessionId, agent.session.id)
  assert.equal((await plugin.statePayload('another-session')).last, null, 'another conversation sees no draw of its own')
})

test('apply() treats a non-zero exit code as a tool failure', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { minimal: 1 }, toolErrorEffort: 'high' })
  await env.emit('session/event', agent.session, {
    type: 'tool/result',
    data: { message: { content: [{ type: 'text', text: '[Command finished with exit code 3]' }] } },
  })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.equal(agent.model.current().reasoningEffort, 'high')
})

test('apply() leaves the selection alone when the model offers no reasoning', async () => {
  const env = fakeContext({ efforts: [] })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { minimal: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  assert.equal(agent.model.current().reasoningEffort, 'minimal')
})

test('apply() does nothing at all when disabled', async () => {
  const env = fakeContext()
  apply(env.ctx, { ...DEFAULT_CONFIG, enabled: false })
  await env.ready()
  const agent = env.makeAgent()
  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.equal(agent.model.current().reasoningEffort, 'minimal')
})

test('apply() does not treat injected context as a new human turn', async () => {
  const env = fakeContext()
  // A table naming an advertised tier is honored verbatim, so this draw is
  // deterministic: only `low` carries weight, and `max` can never be selected.
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { low: 1 } })
  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: injected, turn: 1 })
  assert.equal(agent.model.current().reasoningEffort, 'low', 'injected context is not a human first step')
})

test('apply() sends one line per decision to ctx.logger and writes nothing to stdout', async () => {
  // Decisions only: the trace lines (`↳`) carry the interaction trail and the
  // startup banner is not a decision either.
  const lines = []
  const written = []
  const original = console.log
  console.log = (...args) => { written.push(args.join(' ')) }
  try {
    const env = fakeContext()
    // The host's own logger, exactly as `ctx.logger(name)` resolves it.
    env.ctx.logger = () => ({
      info: (format, ...args) => { lines.push(args.length > 0 ? String(args[0]) : String(format)) },
      warn: () => {},
      error: () => {},
      debug: () => {},
    })
    const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: true })
    await env.ready()
    const agent = env.makeAgent()
    configure(plugin, agent, { stochasticActive: true, weights: { minimal: 1 }, firstTurnEffort: 'max' })
    await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
    await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
    await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  } finally {
    console.log = original
  }
  assert.deepEqual(written, [], 'the plugin must never write to stdout')
  // The startup banner is not a decision.
  const decisions = lines.filter(line => /🎲/.test(line))
  assert.equal(decisions.length, 2, lines.join('\n'))
  assert.match(decisions[0], /^\[stochastic-thinking\] 🎲 roll=\d\.\d\d -> max \[首步\]$/)
  assert.match(decisions[1], /^\[stochastic-thinking\] 🎲 roll=\d\.\d\d -> /)
})

test('apply() never rewrites messages, so historical reasoning survives intact', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { high: 1 } })
  // The plugin only ever touches `agent.model`; message history is untouched.
  const history = [{
    role: 'assistant',
    content: [{ type: 'reasoning', text: 'kept' }],
    source: { provider: 'p', model: 'm', replayState: { reasoning: 'kept' } },
  }]
  const frozen = JSON.stringify(history)
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  assert.equal(JSON.stringify(history), frozen)
})

/* ------------------------------------------------------------------------ */
/* v2 ?Stochastic mode: weighted tiers, session state, fixed-tier hand-off  */
/* ------------------------------------------------------------------------ */

/** Count one tier over `rounds` draws with a deterministic LCG. */
function tally(entries, rounds = 40_000, seed = 7) {
  let state = seed
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
  const counts = new Map()
  for (let i = 0; i < rounds; i++) {
    const { tier } = drawWeighted(entries, random)
    counts.set(tier, (counts.get(tier) ?? 0) + 1)
  }
  return counts
}

test('weighted sampling reproduces the configured tier distribution', () => {
  const entries = normalizeWeightsOver({ minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 }, ['minimal', 'low', 'high', 'max']).entries
  const counts = tally(entries)
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0)
  assert.equal(total, 40_000)
  for (const entry of entries) {
    const share = (counts.get(entry.tier) ?? 0) / total
    // 3σ of a Bernoulli proportion over 40k draws is well under 2%.
    assert.ok(Math.abs(share - entry.probability) < 0.02, `${entry.tier}: ${share} vs ${entry.probability}`)
  }
})

test('normalizeWeightsOver re-normalizes onto the tiers the model actually offers', () => {
  // deepseek-v4.1-flash-fastest offers only low/high/max (+ a none-mapped minimal).
  const subset = normalizeWeightsOver({ minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 }, ['low', 'high', 'max'])
  assert.deepEqual(subset.entries.map(entry => entry.tier), ['low', 'high', 'max'])
  const sum = subset.entries.reduce((total, entry) => total + entry.probability, 0)
  assert.ok(Math.abs(sum - 1) < 1e-9)
  assert.ok(Math.abs(subset.entries[0].probability - 0.15 / 0.3) < 1e-9)
  assert.ok(Math.abs(subset.entries[2].probability - 0.05 / 0.3) < 1e-9)
})

test('an empty table splits the tiers this model advertises equally', () => {
  // The tier vocabulary belongs to the model: adapters do not share one, so the
  // default table is empty and every advertised tier must be equally likely.
  const three = normalizeWeightsOver(DEFAULT_WEIGHTS, ['none', 'medium', 'high'])
  assert.equal(three.even, true)
  assert.equal(three.fallback, false)
  assert.deepEqual(three.entries.map(entry => entry.tier), ['none', 'medium', 'high'])
  for (const entry of three.entries) {
    assert.ok(Math.abs(entry.probability - 1 / 3) < 1e-9, `${entry.tier}: ${entry.probability}`)
  }

  const four = normalizeWeightsOver(DEFAULT_WEIGHTS, ['minimal', 'low', 'high', 'max'])
  assert.equal(four.even, true)
  for (const entry of four.entries) {
    assert.ok(Math.abs(entry.probability - 0.25) < 1e-9, `${entry.tier}: ${entry.probability}`)
  }
})

test('sampling with an empty table is uniform on both tier vocabularies', () => {
  const vocabularies = [
    ['none', 'medium', 'high'],
    ['minimal', 'low', 'high', 'max'],
  ]
  for (const offered of vocabularies) {
    const entries = normalizeWeightsOver(DEFAULT_WEIGHTS, offered).entries
    const counts = tally(entries)
    const total = [...counts.values()].reduce((sum, value) => sum + value, 0)
    assert.equal(total, 40_000)
    const expected = 1 / offered.length
    for (const entry of entries) {
      const share = (counts.get(entry.tier) ?? 0) / total
      assert.ok(Math.abs(share - expected) < 0.02, `${offered.join('/')} ${entry.tier}: ${share} vs ${expected}`)
    }
  }
})

test('a table written for another vocabulary does not zero this model out', () => {
  // A `minimal/low` table against a `none/medium/high` model names no advertised
  // tier, so it is "no opinion" — equal weights, not all-zero.
  const cross = normalizeWeightsOver({ minimal: 1, low: 1 }, ['none', 'medium', 'high'])
  assert.equal(cross.even, true)
  assert.equal(cross.fallback, false)
  for (const entry of cross.entries) assert.ok(Math.abs(entry.probability - 1 / 3) < 1e-9)
})

test('a configured table is honored verbatim, including an explicit zero', () => {
  const weighted = normalizeWeightsOver({ none: 0, medium: 3, high: 1 }, ['none', 'medium', 'high'])
  assert.equal(weighted.even, false)
  assert.equal(weighted.fallback, false)
  assert.deepEqual(weighted.entries.map(entry => entry.weight), [0, 3, 1])
  assert.deepEqual(weighted.entries.map(entry => entry.probability), [0, 0.75, 0.25])
  // A tier never drawn is never drawn: the roll always lands on a weighted one.
  const decision = decideWeighted({ weights: { none: 0, medium: 3, high: 1 } }, ['none', 'medium', 'high'], {}, () => 0.01)
  assert.equal(decision.effort, 'medium')
})

test('a table that disables every tier falls back to the least tier at 100%', () => {
  const zeroed = normalizeWeightsOver({ low: 0, high: 0, max: 0 }, ['low', 'high', 'max'])
  assert.equal(zeroed.fallback, true)
  assert.equal(zeroed.entries[0].tier, 'low')
  assert.equal(zeroed.entries[0].probability, 1)
  assert.equal(leastTier(['max', 'high', 'minimal']), 'max', 'the list is ordered, not ranked')
  const decision = decideWeighted({ weights: { low: 0, high: 0, max: 0 } }, ['low', 'high', 'max'], {}, () => 0.99)
  assert.equal(decision.effort, 'low')
  // `low` is a real reasoning tier ?only off/none/minimal/disabled count as off.
  assert.equal(decision.think, true, 'the fallback tier is a genuine reasoning level')
})

test('Stochastic decisions use the configured tier on the first step and after a tool error', () => {
  const mode = { weights: DEFAULT_WEIGHTS, firstTurnEffort: 'max', toolErrorEffort: 'high' }
  const offered = ['minimal', 'low', 'high', 'max']
  const first = decideWeighted(mode, offered, { firstStep: true }, () => 0.99)
  assert.equal(first.reason, 'first-step')
  assert.equal(first.effort, 'max', 'the first step uses its own tier, not the heaviest weight')
  assert.equal(first.forced, true)
  const failed = decideWeighted(mode, offered, { toolError: true }, () => 0.99)
  assert.equal(failed.reason, 'tool-error')
  assert.equal(failed.effort, 'high')
  // The draw still runs, but it cannot change a forced step.
  assert.equal(decideWeighted(mode, ['low', 'high', 'max'], { firstStep: true }, () => 0.0).effort, 'max')
})

test('a sampled lowest tier disables the DeepSeek extension, every other tier enables it', () => {
  for (const effort of ['off', 'none', 'minimal', 'disabled']) {
    const options = { reasoningEffort: effort, thinking: { type: 'enabled' } }
    syncThinkingExtension(options)
    assert.deepEqual(options.thinking, { type: 'disabled' }, effort)
  }
  for (const effort of ['low', 'high', 'max']) {
    const options = { reasoningEffort: effort, thinking: { type: 'disabled' } }
    syncThinkingExtension(options)
    assert.deepEqual(options.thinking, { type: 'enabled' }, effort)
  }
})

test('session store keeps Stochastic state independent of the model selection', () => {
  const store = createSessionStore()
  assert.equal(store.read('a', 'p/m').stochasticActive, false)
  store.patch('a', 'p/m', { stochasticActive: true })
  assert.equal(store.read('a', 'p/m').stochasticActive, true)
  // A conversation that customized the model also updates the model's GLOBAL
  // default, which is exactly what a new conversation then inherits.
  assert.equal(store.read('b', 'p/m').stochasticActive, true, 'the model default is shared')
  assert.equal(store.read('b', 'p/m').source, 'model', 'and is reported as the model layer')
  // Another model is untouched by that write.
  assert.equal(store.read('b', 'other/m').stochasticActive, false, 'models are independent')
  store.patch('a', 'p/m', { weights: { max: 0.9 } })
  assert.equal(store.read('a', 'p/m').weights.max, 0.9)
  // A patch REPLACES the table: the panel always sends the model's whole list,
  // and merging would keep keys from a model the session no longer uses.
  assert.equal(store.read('a', 'p/m').weights.minimal, undefined, 'weights replace, not merge')
  const normalized = normalizeWeights({ minimal: -1, low: 'x', high: 0.4, max: 0 })
  assert.deepEqual(normalized, { high: 0.4, max: 0 }, 'an explicit 0 is kept, negatives are dropped')
})

test('apply() samples weighted tiers only while the session is in Stochastic mode', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { max: 1 }, firstTurnEffort: 'max' })
  // A continuation step (injected context, not a human prompt) so the draw runs.
  await env.emit('agent/inbox/claimed', { agent, message: injected, turn: 1 })
  assert.equal(agent.model.current().reasoningEffort, 'max')
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.equal(agent.model.current().reasoningEffort, 'max', 'weight max=1 always draws max')

  // A hand pick leaves Stochastic mode, and a session that is not sampling is
  // never rewritten again: the plugin only reports, it does not override.
  agent.model.select({ provider: 'p', model: 'm', reasoningEffort: 'off' })
  await env.emit('session/event', agent.session, { type: 'model/selection', data: { provider: 'p', model: 'm', reasoningEffort: 'off' } })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 2 } })
  assert.equal(agent.model.current().reasoningEffort, 'off', 'a non-sampling session keeps its selection')
})

test('apply() turns Stochastic off when the composer picks a fixed tier', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  assert.equal(plugin.sessions.read(agent.session.id, 'p/m').stochasticActive, true)
  assert.equal(agent.model.current().reasoningEffort, 'max', 'the first step uses its configured tier')

  // The user manually selects `low` in the reasoning menu.
  agent.model.select({ provider: 'p', model: 'm', reasoningEffort: 'low' })
  await env.emit('session/event', agent.session, { type: 'model/selection', data: { provider: 'p', model: 'm', reasoningEffort: 'low' } })
  assert.equal(plugin.sessions.read(agent.session.id, 'p/m').stochasticActive, false)

  // The next step is left alone (the selection stays where the user put it), and
  // a later run may re-enable the mode explicitly.
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.equal(agent.model.current().reasoningEffort, 'low', 'nothing overwrites a hand pick')
  plugin.sessions.patch(agent.session.id, 'p/m', { stochasticActive: true })
  assert.equal(plugin.sessions.read(agent.session.id, 'p/m').stochasticActive, true)
  // Back in Stochastic mode the hand-picked tier is a ceiling: the draw of
  // `high` cannot raise the selection the user just chose (`low`).
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 2 } })
  assert.equal(agent.model.current().reasoningEffort, 'low', 'a hand pick caps the sampled tier')
})

test('the state payload reports normalized percentages and switches the mode', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  plugin.sessions.patch(agent.session.id, 'p/m', { stochasticActive: false })

  const before = await plugin.statePayload(agent.session.id)
  assert.equal(before.stochasticActive, false)
  assert.deepEqual(before.offered, ['off', 'low', 'high', 'max'])
  assert.equal(before.tiers.length, 4)

  const after = await plugin.applyStatePatch(agent.session.id, { stochasticActive: true, weights: { max: 0.5 } })
  assert.equal(after.stochasticActive, true)
  assert.equal(after.weights.max, 0.5)
  const percent = after.tiers.reduce((sum, row) => sum + row.percent, 0)
  assert.ok(Math.abs(percent - 100) < 0.5, `percentages should normalize to ~100, got ${percent}`)

  // The edit wrote through to the model default as well, so another conversation
  // of the same model starts from it. There is no per-conversation "restore"
  // action any more: the panel only offers the sliders.
  const sibling = await plugin.statePayload(agent.session.id)
  assert.equal(sibling.modelKey, 'p/m')
  assert.equal(plugin.sessions.read('other-session', 'p/m').source, 'model')
  assert.equal(plugin.sessions.read('other-session', 'p/m').weights.max, 0.5)
})

test('the state payload carries no hits: the breakdown is a projection, not a request field', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  configure(plugin, agent, { stochasticActive: true, weights: { low: 1 }, firstTurnEffort: 'low' })

  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })

  // `/state` used to answer with `hits`, folded from a LIVE AGENT. A historical
  // session opened cold has no agent, so that answer was empty on first paint and
  // filled in only after the host loaded the session. The breakdown now travels
  // on the projection wire, so the request payload must not carry it at all.
  const payload = await plugin.statePayload(agent.session.id)
  assert.equal('hits' in payload, false, 'the state payload never carries the breakdown')
  assert.equal(payload.last?.effort, 'low', 'the draw itself is still reported')
})

test('a draw that keeps the tier is still a decision, but writes no event', async () => {
  const env = fakeContext({ efforts: ['low', 'high'] })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  // The agent already sits on `minimal`, which this model does not advertise;
  // `low` is the only weighted tier, so every draw keeps whatever is in force.
  configure(plugin, agent, { stochasticActive: true, weights: { low: 1 } }, ['low', 'high'])

  await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
  await env.emit('agent/inbox/claimed', { agent, message: injected, turn: 1 })
  await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })

  // The host's `select()` no-ops on an unchanged selection, and the plugin never
  // appends on its own: writing here would re-enter the append being published.
  const draws = agent.appended.filter((event) => event.type === 'model/selection')
  assert.deepEqual(draws, [], 'the plugin writes no selection event itself')
  // The decision is still reported, so the badge names what the step ran at.
  assert.equal((await plugin.statePayload(agent.session.id)).last?.effort, 'low')
})

test('the Stochastic log line names the tier and why it was chosen', () => {
  const sampled = { mode: 'stochastic', think: true, reason: 'sample', roll: 0.07, effort: 'high', probability: 0.3 }
  assert.equal(formatDecision(sampled, 'high'), `${LOG_PREFIX} 🎲 roll=0.07 -> high (30%)`)
  const forced = { mode: 'stochastic', think: true, reason: 'first-step', roll: 0.9, effort: 'low' }
  assert.match(formatDecision(forced, 'low'), /-> low \[首步\]$/)
  const error = { mode: 'stochastic', think: true, reason: 'tool-error', roll: 0.9, effort: 'max' }
  assert.match(formatDecision(error, 'max'), /-> max \[工具报错\]$/)
  // A lowered tier is still reported, so the log never claims what did not happen.
  assert.match(formatDecision(sampled, 'low'), /-> high \(30%\) \[low\]$/)
})
