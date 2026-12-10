/**
 * Regressions found by the first real end-to-end run.
 *
 * The plugin's own `agent.model.select()` appends a `model/selection` session
 * event �?the same event a user pick produces. Two things went wrong in the
 * live log:
 *   1. the plugin read its own write back and detached Stochastic mode;
 *   2. the write ran inside another append's publication and was rejected with
 *      "session append cannot reenter while another append is being published",
 *      losing the draw.
 *
 * Both are pinned here, plus the trace prefix that used to collapse every
 * session to `session-`.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply, DEFAULT_CONFIG, createSessionStore, DEFAULT_WEIGHTS } from '../dist/index.js'
import { consumeSelfSelection, noteSelfSelection, stateOf } from '../dist/index.js'

/** A fake context that reproduces the loop's ordering and the append guard. */
function fakeContext({ efforts = ['off', 'low', 'high', 'max'] } = {}) {
  const listeners = { 'agent/inbox/claimed': [], 'session/event': [], 'llm/models-updated': [], 'llm/adapters-updated': [], 'llm/stream': [], 'agent/pre-step': [] }
  const agents = []
  const ctx = {
    on(event, listener) { listeners[event].push(listener); return () => {} },
    get(service) {
      if (service === 'agents') return { get: id => agents.find(a => a.id === id), list: () => [...agents] }
      if (service === 'llm') {
        return {
          listProviders: () => [{ id: 'p' }],
          // `listModels` carries NO reasoning metadata (that is the real
          // contract); the efforts live on `resolveModelInfo`.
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
  // A draw now awaits the adapter, so a listener may return a promise; collecting
  // them keeps an assertion after `emit` from racing the decision.
  const emit = async (event, ...args) => {
    const returned = []
    for (const l of listeners[event]) returned.push(l(...args))
    await Promise.all(returned)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  const ready = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
    await new Promise(r => setTimeout(r, 5))
  }
  /** An agent whose `select()` appends a `model/selection` event, like the host. */
  const makeAgent = ({ appending = false } = {}) => {
    let selection = { provider: 'p', model: 'm', reasoningEffort: 'minimal' }
    const agent = {
      id: `session-${agents.length + 1}-uuid`,
      session: { id: `session-${agents.length + 1}-uuid` },
      appending,
      model: {
        current: () => ({ ...selection }),
        select: next => {
          if (agent.appending) throw new Error('session append cannot reenter while another append is being published')
          selection = { ...next }
          // The host appends the event, which reaches this plugin's listener.
          emit('session/event', agent.session, {
            type: 'model/selection',
            data: { provider: next.provider, model: next.model, reasoningEffort: next.reasoningEffort },
          })
        },
      },
    }
    agents.push(agent)
    return agent
  }
  /** Swap the model a live agent currently holds, as the host does on a switch. */
  const switchModel = (agent, provider, model) => {
    const effort = agent.model.current().reasoningEffort
    agent.model.current = () => ({ provider, model, reasoningEffort: effort })
  }
  return { ctx, emit, ready, makeAgent, switchModel, agents }
}

/** Wait for the retry macrotask to settle. */
const settle = () => new Promise(r => setTimeout(r, 20))

/**
 * The strict config guard compares the weight KEY SET with what the model
 * advertises. These tests name one tier; fill the rest with explicit zeros.
 */
function configure(plugin, sessionId, profile, offered = ['off', 'low', 'high', 'max']) {
  const weights = Object.fromEntries(offered.map(tier => [tier, profile.weights?.[tier] ?? 0]))
  plugin.sessions.patch(sessionId, 'p/m', {
    ...profile,
    weights,
    firstTurnEffort: 'firstTurnEffort' in profile ? profile.firstTurnEffort : offered[offered.length - 1],
    toolErrorEffort: 'toolErrorEffort' in profile ? profile.toolErrorEffort : offered[offered.length - 1],
  })
}

/** A direct human prompt. */
const human = { role: 'user', source: { kind: 'user' } }

test('the plugin does not detach Stochastic mode when it writes the selection itself', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })

  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  await settle()
  assert.equal(agent.model.current().reasoningEffort, 'max', 'the first step used its configured tier')
  assert.equal(
    plugin.sessions.read(sid, 'p/m').stochasticActive,
    true,
    'its own model/selection echo must not turn the mode off',
  )
})

test('switching the MODEL keeps Stochastic mode on', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  await settle()
  assert.equal(plugin.sessions.read(sid, 'p/m').stochasticActive, true)

  // The user only switches the model. The host keeps the effort, so the
  // `model/selection` event carries the SAME tier on a DIFFERENT route — that is
  // not a hand pick and must not turn sampling off.
  await env.emit('session/event', agent.session, {
    type: 'model/selection',
    data: { provider: 'p', model: 'm2', reasoningEffort: 'max' },
  })
  assert.equal(plugin.sessions.read(sid, 'p/m').stochasticActive, true, 'the session stays in Stochastic mode')
  // The mode belongs to the CONVERSATION, so the new model is sampling too —
  // the user does not have to switch it on again for every model they try.
  assert.equal(plugin.sessions.read(sid, 'p/m2').stochasticActive, true, 'the new model inherits the mode')
})

test('a model switch is adopted, never read as a hand-picked tier', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })
  // The claim seeds `lastRoute`, which is what makes the NEXT event a route
  // change. Without a prior step the first `model/selection` looks like a pick.
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  await settle()
  assert.equal((await plugin.statePayload(sid)).last?.reason, 'first-step', 'the first step ran on its configured tier')

  // The host re-derives the tier from the NEW model, so the event carries a tier
  // the user never picked. One rule covers both controls: a route change is a
  // model switch, and the plugin adopts it instead of turning sampling off.
  env.switchModel(agent, 'p', 'm2')
  await env.emit('session/event', agent.session, {
    type: 'model/selection',
    data: { provider: 'p', model: 'm2', reasoningEffort: 'low' },
  })
  await settle()
  assert.equal(plugin.sessions.read(sid, 'p/m').stochasticActive, true, 'sampling stays on')
  // The switch wrote the new model's profile, so it exists in the state file now,
  // and the conversation's sampling flag applies to it too.
  assert.equal(plugin.sessions.read(sid, 'p/m2').source, 'session', 'the new model has a stored record')
  assert.equal(plugin.sessions.read(sid, 'p/m2').stochasticActive, true)
})

test('a NEVER-SEEN model is resolved on the spot instead of keeping the default tier', async () => {
  // The brand-new model is not in the catalog the capability table primed from,
  // so `offered()` — a synchronous cache read — knows nothing about it. Adopting
  // the switch must ask the adapter, otherwise the draw is skipped and the host
  // leaves its own default tier in place (the reported bug).
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent({ model: 'm', effort: 'max' })
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { low: 1 }, firstTurnEffort: 'max' })
  await env.emit('agent/inbox/claimed', { agent, message: human })
  await settle()

  // The agent now runs a model the catalog never listed: only the adapter can
  // answer what it offers, so the adoption has to await it.
  env.switchModel(agent, 'p', 'unheard-of')
  await env.emit('session/event', agent.session, {
    type: 'model/selection',
    data: { provider: 'p', model: 'unheard-of', reasoningEffort: 'max' },
  })
  await settle()

  assert.equal(plugin.sessions.read(sid, 'p/unheard-of').stochasticActive, true, 'sampling survives the switch')
  assert.equal(plugin.sessions.read(sid, 'p/unheard-of').source, 'session', 'the new model got initialized on the spot')
  // The adoption ran: its draw is the store's last decision, on the new route.
  assert.equal((await plugin.statePayload(sid)).lastDecision?.sessionId, sid, 'the adoption recorded a draw')
})

test('a real manual pick still detaches Stochastic mode', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  await settle()
  assert.equal(plugin.sessions.read(sid, 'p/m').stochasticActive, true)

  // The user picks `low` in the stock selector: a `model/selection` event with
  // no marker left by this plugin, on the same route, with a different tier.
  await env.emit('session/event', agent.session, { type: 'model/selection', data: { provider: 'p', model: 'm', reasoningEffort: 'low' } })
  assert.equal(plugin.sessions.read(sid, 'p/m').stochasticActive, false)
})

test('a rejected write is retried on a macrotask instead of losing the draw', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent({ appending: true })
  configure(plugin, agent.session.id, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })

  // The first attempt happens inside another append's publication.
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  assert.equal(agent.model.current().reasoningEffort, 'minimal', 'the first write was refused')

  // The publication finishes; the retry then lands.
  agent.appending = false
  await settle()
  assert.equal(agent.model.current().reasoningEffort, 'max', 'the retry applied the first-step tier')
})

test('consumeSelfSelection is one-shot, so a later same-tier pick stays manual', () => {
  const agent = { id: 's', session: { id: 's' } }
  noteSelfSelection(agent, 'high', 'p', 'm')
  assert.equal(consumeSelfSelection(agent, 'high', 'p', 'm'), true, 'the plugin\'s own write is recognised')
  assert.equal(consumeSelfSelection(agent, 'high', 'p', 'm'), false, 'the marker is consumed exactly once')
  assert.equal(consumeSelfSelection(agent, 'low', 'p', 'm'), false, 'a different tier was never marked')
  assert.equal(consumeSelfSelection(undefined, 'high', 'p', 'm'), false, 'a missing agent never matches')
})

test('a marker left by one model never swallows the next model\'s switch', () => {
  // The old model's write is still pending (the host had not published it yet)
  // when the user switches models. The switch event must reach `onModelSwitch`
  // instead of being consumed as this plugin's own echo.
  const agent = { id: 's', session: { id: 's' } }
  noteSelfSelection(agent, 'high', 'p', 'm')
  assert.equal(consumeSelfSelection(agent, 'high', 'p', 'other'), false, 'a different route never matches')
  // Same tier, same route is still the plugin's own write.
  assert.equal(consumeSelfSelection(agent, 'high', 'p', 'm'), true, 'the original marker still applies')
})

test('a brand-new conversation that switches models keeps sampling on', async () => {
  // The first `model/selection` a conversation ever produces ESTABLISHES the
  // baseline; it has nothing to compare against, so it must never be read as a
  // hand-picked tier. Reading it that way turned sampling off on every
  // conversation whose first event was a model switch.
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { high: 1 } })

  // No step has run yet, so `lastRoute` is still unset.
  env.switchModel(agent, 'p', 'm2')
  await env.emit('session/event', agent.session, {
    type: 'model/selection',
    data: { provider: 'p', model: 'm2', reasoningEffort: 'low' },
  })
  await settle()

  assert.equal(plugin.sessions.read(sid, 'p/m').stochasticActive, true, 'the baseline event is not a hand pick')
  assert.equal(plugin.sessions.read(sid, 'p/m2').stochasticActive, true, 'the new model inherits the mode')
})

test('a draw followed by an immediate model switch still adopts the switch', async () => {
  // The draw leaves a `selfSelection` marker; the host has not published the
  // resulting event when the switch arrives. The marker names the OLD route, so
  // the switch must not be consumed by it.
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent({ appending: true })
  const sid = agent.session.id
  configure(plugin, sid, { stochasticActive: true, weights: { high: 1 }, firstTurnEffort: 'max' })

  // The write is refused, so the marker is left pending on the old route.
  await env.emit('agent/inbox/claimed', { agent, message: human, turn: 1 })
  assert.equal(stateOf(agent).selfSelection?.route, 'p\u0000m', 'the marker names the route it was written for')

  agent.appending = false
  env.switchModel(agent, 'p', 'm2')
  await env.emit('session/event', agent.session, {
    type: 'model/selection',
    data: { provider: 'p', model: 'm2', reasoningEffort: 'max' },
  })
  await settle()

  assert.equal(plugin.sessions.read(sid, 'p/m2').source, 'session', 'the switch was adopted, not swallowed')
  assert.equal(plugin.sessions.read(sid, 'p/m2').stochasticActive, true, 'sampling survives the switch')
})

