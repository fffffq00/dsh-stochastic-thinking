/**
 * The streak guard: "after A has run for X steps in a row, force one step at B".
 *
 * Two things are deliberately not tested here as fixed strings. The rule stores
 * no tier of its own (`fromEffort`/`toEffort` default to '' and resolve against
 * the live model), because adapters do not share a tier vocabulary. The tests
 * therefore drive several DIFFERENT vocabularies to prove nothing is hard-coded.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_CONFIG,
  DEFAULT_PITY,
  PITY_MAX_STREAK,
  PITY_MIN_STREAK,
  PITY_STREAK_CHOICES,
  apply,
  assertConfigMatchesOffered,
  createCapabilityTable,
  createSessionStore,
  createStats,
  isConfigConsistent,
  decideWeighted,
  formatDecision,
  normalizePity,
  noteManualEffort,
  resolveFirstTurnEffort,
  resolveOfferedTier,
  resolvePityFrom,
  resolvePityTo,
  resolveToolErrorEffort,
  resetStreak,
  streakOf,
  stateOf,
} from '../dist/index.js'

// ---------------------------------------------------------------------------
// The rule itself: no tier is ever spelled out
// ---------------------------------------------------------------------------

test('the default rule names no tier, so it cannot be wrong on another model', () => {
  assert.equal(DEFAULT_PITY.enabled, false)
  assert.equal(DEFAULT_PITY.fromEffort, '', 'an unset tier is empty, not a guessed name')
  assert.equal(DEFAULT_PITY.toEffort, '', 'an unset tier is empty, not a guessed name')
  assert.equal(DEFAULT_PITY.maxStreak, 3)
  // The whole point: nothing in the shipped defaults mentions a real tier id.
  const shipped = JSON.stringify(DEFAULT_PITY)
  for (const tier of ['minimal', 'low', 'medium', 'high', 'max', 'none']) {
    assert.ok(!shipped.includes(`"${tier}"`), `the defaults must not mention "${tier}"`)
  }
})

test('normalizePity keeps an unset tier unset instead of inventing one', () => {
  assert.deepEqual(normalizePity(undefined), DEFAULT_PITY)
  assert.deepEqual(normalizePity({}), DEFAULT_PITY)
  assert.equal(normalizePity({ fromEffort: 7 }).fromEffort, '', 'a non-string tier yields empty, not a default')
  assert.equal(normalizePity({ toEffort: 'high' }).toEffort, 'high', 'a configured tier is kept verbatim')
})

test('maxStreak is clamped to the accepted range', () => {
  assert.equal(normalizePity({ maxStreak: 5 }).maxStreak, 5)
  assert.equal(normalizePity({ maxStreak: 0 }).maxStreak, 3, 'zero is out of range')
  assert.equal(normalizePity({ maxStreak: 999 }).maxStreak, 3, 'beyond the cap is out of range')
  assert.equal(normalizePity({ maxStreak: 2.5 }).maxStreak, 3, 'a fraction is not a step count')
  assert.equal(normalizePity({ maxStreak: PITY_MIN_STREAK }).maxStreak, PITY_MIN_STREAK)
  assert.equal(normalizePity({ maxStreak: PITY_MAX_STREAK }).maxStreak, PITY_MAX_STREAK)
  // The panel offers a shortlist, but any whole number in range is accepted.
  assert.ok(PITY_STREAK_CHOICES.every((steps) => normalizePity({ maxStreak: steps }).maxStreak === steps))
})

test('resolveOfferedTier honors a live name and falls back otherwise', () => {
  const vocabularies = [
    ['minimal', 'low', 'high', 'max'],
    ['none', 'low', 'medium', 'high', 'max'],
    ['off', 'low', 'high'],
    ['auto'],
  ]
  for (const offered of vocabularies) {
    const last = offered[offered.length - 1]
    assert.equal(resolveOfferedTier('', offered, 'lowest'), offered[0], 'unset falls to the low end')
    assert.equal(resolveOfferedTier('', offered, 'highest'), last, 'unset falls to the high end')
    assert.equal(resolveOfferedTier('not-this-model', offered, 'lowest'), offered[0], 'an unknown tier resolves like an unset one')
    assert.equal(resolveOfferedTier(last, offered, 'lowest'), last, 'a live tier is honored whichever end it is')
    assert.equal(resolveOfferedTier(offered[0], offered, 'highest'), offered[0], 'a live tier is honored whichever end it is')
  }
  // The direction is required: no default that could silently pick the wrong end.
  assert.equal(resolveOfferedTier('high', [], 'lowest'), undefined, 'a model with no tiers has nothing to resolve to')
  assert.equal(resolveOfferedTier('high', [], 'highest'), undefined)
})

// ---------------------------------------------------------------------------
// The draw: the guard fires before sampling
// ---------------------------------------------------------------------------

/** A mode that samples, with the guard configured. */
function mode(overrides = {}) {
  return { weights: {}, ...overrides }
}

const OFFERED = ['minimal', 'low', 'high', 'max']

/** A profile that the strict guard accepts for this vocabulary. */
function modeBase(offered = OFFERED) {
  return {
    weights: Object.fromEntries(offered.map((tier) => [tier, 1])),
    firstTurnEffort: offered[offered.length - 1],
    toolErrorEffort: offered[offered.length - 1],
    pity: DEFAULT_PITY,
  }
}

test('the guard fires exactly on the step after the streak is reached', () => {
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 3, toEffort: 'high' }
  // Streaks below the threshold still sample; only the rule's own value notifies.
  for (const streak of [0, 1, 2]) {
    const decision = decideWeighted(mode({ pity: rule }), OFFERED, {}, () => 0, streak)
    assert.equal(decision.reason, 'sample', `streak ${streak} must still sample`)
  }
  const fired = decideWeighted(mode({ pity: rule }), OFFERED, {}, () => 0, 3)
  assert.equal(fired.think, true)
  assert.equal(fired.reason, 'pity', 'the forced step names itself, not a sample')
  assert.equal(fired.effort, 'high')
  assert.equal(fired.forced, true, 'it is forced, so a hand-picked ceiling does not lower it')
})

test('a disabled rule never fires, however long the streak is', () => {
  const rule = { enabled: false, fromEffort: 'minimal', maxStreak: 3, toEffort: 'high' }
  const decision = decideWeighted(mode({ pity: rule }), OFFERED, {}, () => 0, 99)
  assert.equal(decision.reason, 'sample')
  assert.equal(decision.effort, 'minimal', 'the draw is governed by the weights, not the rule')
})

test('the sampler uses the configured target verbatim; the guard rejects a stale one', () => {
  // Resolution moved OUT of the sampler and into `assertConfigMatchesOffered`,
  // which runs before any draw. A configured tier is therefore used as written —
  // hiding a stale value here would defeat the fail-fast contract.
  const rule = { enabled: true, fromEffort: 'none', maxStreak: 2, toEffort: 'max' }
  const otherVocabulary = ['none', 'low', 'medium', 'max']
  const mode = { ...modeBase(otherVocabulary), pity: rule }
  assert.doesNotThrow(() => assertConfigMatchesOffered(mode, otherVocabulary))
  const decision = decideWeighted(mode, otherVocabulary, {}, () => 0, 2)
  assert.equal(decision.reason, 'pity')
  assert.equal(decision.effort, 'max', 'the configured target is used verbatim')
  // A target outside the vocabulary is rejected before the sampler is reached.
  const stale = { ...mode, pity: { ...rule, toEffort: 'off' } }
  assert.throws(() => assertConfigMatchesOffered(stale, otherVocabulary))
})

test('a model with no tiers still produces no effort', () => {
  // The sampler cannot draw without tiers, and the guard has nothing to check —
  // `offered` is empty, so `assertConfigMatchesOffered` returns early.
  const rule = { enabled: true, fromEffort: '', maxStreak: 1, toEffort: OFFERED[OFFERED.length - 1] }
  const decision = decideWeighted(mode({ pity: rule }), [], {}, () => 0, 99)
  assert.equal(decision.effort, undefined)
  assert.equal(decision.reason, 'unsupported', 'nothing is invented for a model with no tiers')
})

test('the two hard overrides still win over the guard', () => {
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 1, toEffort: 'high' }
  const first = decideWeighted(mode({ pity: rule, firstTurnEffort: 'max' }), OFFERED, { firstStep: true }, () => 0, 9)
  assert.equal(first.reason, 'first-step', 'a first step is a rule the user set for that moment')
  assert.equal(first.effort, 'max')
  const retry = decideWeighted(mode({ pity: rule, toolErrorEffort: 'low' }), OFFERED, { toolError: true }, () => 0, 9)
  assert.equal(retry.reason, 'tool-error')
  assert.equal(retry.effort, 'low')
})

test('the guard reports a roll even though it did not sample', () => {
  // The log prints the roll for every decision; a forced step must not read as
  // "roll: undefined" and look like a failure.
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 1, toEffort: 'high' }
  const decision = decideWeighted(mode({ pity: rule }), OFFERED, {}, () => 0.42, 1)
  assert.equal(typeof decision.roll, 'number')
})

// ---------------------------------------------------------------------------
// The streak: memory only, and reset wherever it stops meaning anything
// ---------------------------------------------------------------------------

/** The agent state is created lazily on first use. */
function agentStub() {
  return { id: 's1', session: { id: 's1' } }
}

test('the streak starts at zero and never leaves memory', () => {
  const agent = agentStub()
  assert.equal(streakOf(agent), 0, 'a conversation with no history has no run')
  const state = stateOf(agent)
  assert.equal(state.streak, 0)
  // Nothing about a run belongs in the state file; it describes this moment only.
  assert.equal('pity' in state, false)
})

test('resetStreak clears the run', () => {
  const agent = agentStub()
  stateOf(agent).streak = 7
  assert.equal(streakOf(agent), 7)
  resetStreak(agent)
  assert.equal(streakOf(agent), 0)
})

test('an unusable stored streak reads as zero instead of poisoning the count', () => {
  const agent = agentStub()
  stateOf(agent).streak = Number.NaN
  assert.equal(streakOf(agent), 0, 'NaN must not make the comparison never true')
  stateOf(agent).streak = -5
  assert.equal(streakOf(agent), 0, 'a negative run is not a run')
})

// ---------------------------------------------------------------------------
// End to end: the controller counts, fires, and clears
// ---------------------------------------------------------------------------

function fakeContext({ efforts = ['off', 'low', 'high', 'max'], resolveModelInfo } = {}) {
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
          listModels: async () => [{ id: 'm', name: 'm' }],
          resolveModelInfo: resolveModelInfo ?? (async (provider, model) => ({
            provider,
            id: model,
            name: model,
            reasoning: { efforts: efforts.map(id => ({ id, name: id })) },
          })),
        }
      }
      return undefined
    },
    inject() { return () => {} },
  }
  // Listeners may return promises now that a draw asks the adapter for the tier
  // list; awaiting them keeps an assertion after `emit` from racing the decision.
  const emit = async (event, ...args) => {
    const returned = []
    for (const listener of listeners[event]) returned.push(listener(...args))
    await Promise.all(returned)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  let settle = []
  ctx.effect = (fn) => { settle.push(fn); return () => {} }
  /** Wait for the async capability prime to settle. */
  const ready = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const makeAgent = () => {
    let selection = { provider: 'p', model: 'm', reasoningEffort: efforts[0] }
    const agent = {
      id: `s${agents.length + 1}`,
      session: { id: `s${agents.length + 1}`, append: () => {} },
      model: {
        current: () => ({ ...selection }),
        select: next => {
          // Mirrors the host: an unchanged SELECTION (route included) appends
          // nothing, but a route change is a change even at the same tier.
          if (next.reasoningEffort !== selection.reasoningEffort
            || next.provider !== selection.provider
            || next.model !== selection.model) selection = { ...next }
        },
      },
    }
    agents.push(agent)
    return agent
  }
  return { ctx, emit, ready, makeAgent, listeners }
}

/** Drive N continuation steps, one per distinct `turn:step`. */
async function runSteps(env, agent, count, startAt = 1) {
  const reasons = []
  for (let index = 0; index < count; index += 1) {
    const step = startAt + index
    await env.emit('session/event', agent.session, { type: 'turn/start', data: { turn: step } })
    await env.emit('session/event', agent.session, { type: 'step/end', data: { turn: step, step } })
    reasons.push({
      effort: agent.model.current().reasoningEffort,
      streak: streakOf(agent),
      last: stateOf(agent).lastEffort,
    })
  }
  return reasons
}

/** A conversation sampling one tier only, so every step is predictable. */
async function pityEnv({ efforts, weights, pity }) {
  const env = fakeContext({ efforts })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  // The strict guard compares KEY SETS, not just values: a profile must name
  // every tier this model advertises. Extend the fixture's sparse weights with
  // explicit zeros for the rest, and name a live tier for both forced controls.
  const full = Object.fromEntries(efforts.map((tier) => [tier, weights[tier] ?? 0]))
  plugin.sessions.patch(agent.session.id, 'p/m', {
    stochasticActive: true,
    weights: full,
    firstTurnEffort: efforts[efforts.length - 1],
    toolErrorEffort: efforts[efforts.length - 1],
    pity,
  })
  return { env, agent, plugin }
}

test('X steps at A force the next step to B and clear the count', async () => {
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 3, toEffort: 'high' }
  const { env, agent } = await pityEnv({ efforts: OFFERED, weights: { minimal: 1 }, pity: rule })
  // Three steps at `minimal` build the run to the threshold.
  const three = await runSteps(env, agent, 3)
  assert.deepEqual(three.map(s => s.effort), ['minimal', 'minimal', 'minimal'])
  assert.deepEqual(three.map(s => s.streak), [1, 2, 3], 'the run counts up one per step')
  // The fourth is the forced one.
  const fourth = await runSteps(env, agent, 1, 4)
  assert.equal(fourth[0].effort, 'high', 'the guard forces the target tier')
  assert.equal(fourth[0].streak, 0, 'a pity step clears the run')
})

test('a natural non-A tier clears the run and counting starts over', async () => {
  // Weights pick `low` half the time; the run is watched on `minimal` only, so
  // any step at another tier resets the count instead of accumulating.
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 2, toEffort: 'high' }
  const { plugin, env, agent } = await pityEnv({ efforts: OFFERED, weights: { low: 1 }, pity: rule })
  // `minimal` is never drawn, so the run must stay flat at zero.
  const steps = await runSteps(env, agent, 4)
  assert.deepEqual(steps.map(s => s.effort), ['low', 'low', 'low', 'low'])
  assert.deepEqual(steps.map(s => s.streak), [0, 0, 0, 0], 'a step at another tier is not a run')
  assert.equal((await plugin.statePayload(agent.session.id)).last.reason, 'sample', 'the guard never fired')
})

test('the run counts the tier that actually ran, not the one that was wanted', async () => {
  // A hand-picked tier lowers a draw but never raises it. Counting the wanted
  // tier would build a run of tiers the model never used.
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 2, toEffort: 'max' }
  const { plugin, env, agent } = await pityEnv({ efforts: OFFERED, weights: { max: 1 }, pity: rule })
  // The user picked `minimal` by hand, which caps every draw at that tier.
  noteManualEffort(agent, 'minimal')
  const steps = await runSteps(env, agent, 3)
  // The draw names `max` but the ceiling keeps the step at `minimal`.
  assert.deepEqual(steps.map(s => s.effort), ['minimal', 'minimal', 'max'])
  assert.deepEqual(steps.map(s => s.streak), [1, 2, 0], 'the applied tier is what counts')
  assert.equal((await plugin.statePayload(agent.session.id)).last.reason, 'pity', 'the guard fired on the third step')
})

test('turning sampling off clears the run', async () => {
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 3, toEffort: 'high' }
  const { plugin, env, agent } = await pityEnv({ efforts: OFFERED, weights: { minimal: 1 }, pity: rule })
  await runSteps(env, agent, 2)
  assert.equal(streakOf(agent), 2, 'the run is in progress')
  await plugin.applyStatePatch(agent.session.id, { stochasticActive: false })
  assert.equal(streakOf(agent), 0, 'a run counted under sampling says nothing once it is off')
})

test('turning sampling back on does not resume a frozen run', async () => {
  // While sampling is off no step is decided, so the count neither grows nor
  // clears. Resuming it would count steps that did not all run under this rule.
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 3, toEffort: 'high' }
  const { plugin, env, agent } = await pityEnv({ efforts: OFFERED, weights: { minimal: 1 }, pity: rule })
  await runSteps(env, agent, 2)
  await plugin.applyStatePatch(agent.session.id, { stochasticActive: false })
  stateOf(agent).streak = 2
  await plugin.applyStatePatch(agent.session.id, { stochasticActive: true })
  assert.equal(streakOf(agent), 0, 're-enabling starts a new run')
})

test('editing the rule clears the run', async () => {
  // The run was counted against one conditional tier; changing the rule makes
  // that count describe a tier nobody is watching any more.
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 5, toEffort: 'high' }
  const { plugin, env, agent } = await pityEnv({ efforts: OFFERED, weights: { minimal: 1 }, pity: rule })
  await runSteps(env, agent, 3)
  assert.equal(streakOf(agent), 3)
  await plugin.applyStatePatch(agent.session.id, { pity: { ...rule, maxStreak: 2 } })
  assert.equal(streakOf(agent), 0, 'a new rule starts a new run')
})

test('a model switch clears the run, because the tiers are not the same', async () => {
  const rule = { enabled: true, fromEffort: 'minimal', maxStreak: 3, toEffort: 'max' }
  const env = fakeContext({ efforts: OFFERED })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  const stored = (weights) => ({
    stochasticActive: true,
    weights,
    firstTurnEffort: 'max',
    toolErrorEffort: 'max',
    pity: rule,
  })
  plugin.sessions.patch(agent.session.id, 'p/m', stored(Object.fromEntries(OFFERED.map(t => [t, t === 'minimal' ? 1 : 0]))))
  await runSteps(env, agent, 2)
  assert.equal(streakOf(agent), 2, 'the run is in progress')
  // The new model draws `max`, not the tier this run was counting, so a carried
  // run would be a count of steps that never happened on this route.
  plugin.sessions.patch(agent.session.id, 'p/m2', stored(Object.fromEntries(OFFERED.map(t => [t, t === 'max' ? 1 : 0]))))
  agent.model.select({ provider: 'p', model: 'm2', reasoningEffort: 'minimal' })
  await env.emit('session/event', agent.session, {
    type: 'model/selection',
    data: { provider: 'p', model: 'm2', reasoningEffort: 'minimal' },
  })
  // The adoption is async (the adapter is asked for the new model's tiers).
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(streakOf(agent), 0, 'the old run does not carry over to another route')
})

test('the guard works on any vocabulary, as long as its stored tiers are valid', async () => {
  // The rule is configured in the vocabulary of THIS model. A provider that
  // renames its tiers is a different case, handled by the fail-fast check above:
  // here the point is that no tier name is hard-coded in the guard itself.
  const otherVocabulary = ['none', 'low', 'medium']
  const rule = { enabled: true, fromEffort: 'none', maxStreak: 2, toEffort: 'medium' }
  const { env, agent } = await pityEnv({ efforts: otherVocabulary, weights: { none: 1 }, pity: rule })
  const steps = await runSteps(env, agent, 3)
  assert.deepEqual(steps.map(s => s.streak), [1, 2, 0])
  assert.equal(steps[2].effort, 'medium', 'the configured escalation tier is forced')
  assert.ok(otherVocabulary.includes(steps[2].effort), 'never a tier this model does not offer')
})

test('the payload carries the rule so the panel can render it', async () => {
  const rule = { enabled: true, fromEffort: '', maxStreak: 4, toEffort: '' }
  const { plugin, agent } = await pityEnv({ efforts: OFFERED, weights: { minimal: 1 }, pity: rule })
  const payload = await plugin.statePayload(agent.session.id)
  assert.deepEqual(payload.pity, rule, 'the panel renders exactly what the server will act on')
})

test('an old record with no rule resolves to the shipped default', async () => {
  const env = fakeContext()
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  // A conversation configured before the guard existed has no `pity` at all.
  plugin.sessions.patch(agent.session.id, 'p/m', { stochasticActive: true, weights: { minimal: 1 } })
  assert.deepEqual((await plugin.statePayload(agent.session.id)).pity, DEFAULT_PITY)
})

// ---------------------------------------------------------------------------
// The log and the stats card must not mistake a guard step for a failure
// ---------------------------------------------------------------------------

test('a guard step is logged as itself, not as a tool error', () => {
  const decision = { think: true, reason: 'pity', roll: 0, effort: 'high', forced: true }
  const line = formatDecision(decision, 'high')
  assert.ok(line.includes('保底'), `the guard names itself, got ${line}`)
  assert.ok(!line.includes('工具报错'), 'a guard step is not a failure')
  assert.ok(!line.includes('首步'), 'a guard step is not a first step')
})

test('the stats card keeps a guard bucket so the counts add up', () => {
  const stats = createStats()
  stats.record({ think: true, reason: 'pity', roll: 0, effort: 'high', forced: true })
  const snapshot = stats.snapshot()
  assert.equal(snapshot.reasons.pity, 1)
  assert.equal(snapshot.draws, 1, 'a forced step is still a decision')
  // Reset must clear that bucket like every other one.
  stats.reset()
  assert.equal(stats.snapshot().reasons.pity, 0)
})

test('the guard’s two ends fall back to OPPOSITE ends of the model’s list', () => {
  const vocabularies = [
    ['minimal', 'low', 'high', 'max'],
    ['none', 'low', 'medium', 'high', 'max'],
    ['off', 'low', 'high'],
  ]
  for (const offered of vocabularies) {
    // '' means "not chosen yet". Both ends resolving to the same tier would make
    // the guard force the tier that already ran — enabled, but a no-op.
    assert.equal(resolvePityFrom('', offered), offered[0], 'A watches the model’s LOWEST tier')
    assert.equal(resolvePityTo('', offered), offered[offered.length - 1], 'B escalates to its HIGHEST tier')
    assert.notEqual(resolvePityFrom('', offered), resolvePityTo('', offered), 'the two ends never coincide')
    // A tier this model does not offer is stale, and resolves exactly like unset.
    assert.equal(resolvePityFrom('not-this-model', offered), offered[0])
    assert.equal(resolvePityTo('not-this-model', offered), offered[offered.length - 1])
    // A tier it does offer is kept verbatim, whichever end it belongs to.
    assert.equal(resolvePityFrom(offered[0], offered), offered[0])
    assert.equal(resolvePityTo(offered[offered.length - 1], offered), offered[offered.length - 1])
  }
  // A model with no tiers has nothing to resolve to, in either direction.
  assert.equal(resolvePityFrom('high', []), undefined)
  assert.equal(resolvePityTo('high', []), undefined)
})

test('an all-unset rule is materialized at activation, not resolved at draw time', () => {
  // The shipped default contains '' for both ends. The sampler uses the stored
  // value verbatim — resolving it here would hide a profile that was never
  // configured. Activation (or the panel) is what turns '' into concrete tiers.
  const rule = { enabled: true, fromEffort: '', maxStreak: 2, toEffort: '' }
  // A configured target is forced verbatim. Activation is what turns the shipped
  // '' into a concrete tier such as the model's highest one.
  const configured = { ...rule, toEffort: OFFERED[OFFERED.length - 1] }
  const decision = decideWeighted({ weights: { [OFFERED[0]]: 1 }, pity: configured }, OFFERED, {}, () => 0, 2)
  assert.equal(decision.reason, 'pity', 'a configured target is forced')
  assert.equal(decision.effort, OFFERED[OFFERED.length - 1], 'the configured target is used verbatim')
  // An UNSET rule is different: '' is never a legal effort to hand the host, so
  // the sampler falls through to the draw instead of forcing an empty tier.
  const unset = decideWeighted({ weights: { [OFFERED[0]]: 1 }, pity: rule }, OFFERED, {}, () => 0, 2)
  assert.equal(unset.reason, 'sample', 'an unset target cannot be forced')
  // The materialized form is what actually runs, and it escalates to the top.
  const store = createSessionStore({ weightInitMode: 'equal' })
  store.patch('s1', 'p/m', { stochasticActive: true, pity: rule }, { offered: OFFERED })
  const entry = store.read('s1', 'p/m', { offered: OFFERED })
  assert.equal(entry.firstTurnEffort, OFFERED[OFFERED.length - 1])
  assert.equal(entry.toolErrorEffort, OFFERED[OFFERED.length - 1])
})


// ---------------------------------------------------------------------------
// Activating writes a concrete profile; a stale one fails fast at draw time
// ---------------------------------------------------------------------------

/** The vocabulary a saved record was written for, and the one it now sees. */
const MODERN = ['none', 'low', 'medium', 'high']

test('first-step and tool-error tiers both default to the model’s LAST tier', () => {
  // A rule that means "think harder" resolving to the cheapest tier would do the
  // opposite of what it says, so all three escalation controls share the high end.
  const mode = {
    weights: Object.fromEntries(MODERN.map(tier => [tier, 1])),
    firstTurnEffort: '',
    toolErrorEffort: '',
    pity: { enabled: true, fromEffort: '', maxStreak: 3, toEffort: '' },
  }
  assert.equal(resolveFirstTurnEffort(mode.firstTurnEffort, MODERN), MODERN[MODERN.length - 1])
  assert.equal(resolveToolErrorEffort(mode.toolErrorEffort, MODERN), MODERN[MODERN.length - 1])
  assert.equal(resolvePityTo('', MODERN), MODERN[MODERN.length - 1])
  assert.equal(resolvePityFrom('', MODERN), MODERN[0], 'only the watched tier uses the low end')
})

test('activation generates concrete equal weights and the two high tiers immediately', () => {
  const store = createSessionStore({ weightInitMode: 'equal' })
  // A first-ever session with no saved record, activated on a model that offers
  // four tiers. Nothing may be left for the sampler to resolve later.
  store.patch('s1', 'p/m', { stochasticActive: true }, { offered: MODERN })
  const entry = store.read('s1', 'p/m', { offered: MODERN })
  assert.equal(entry.stochasticActive, true)
  assert.deepEqual(entry.weights, { none: 1, low: 1, medium: 1, high: 1 }, 'a real table, not {}')
  assert.equal(entry.firstTurnEffort, 'high', 'the model’s last tier')
  assert.equal(entry.toolErrorEffort, 'high', 'the model’s last tier')
  assert.equal(entry.source, 'session', 'the generated profile is a saved record')
  // The generated profile passes the same guard a step will run.
  assert.doesNotThrow(() => assertConfigMatchesOffered(entry, MODERN))
})

test('random activation also materializes concrete weights', () => {
  const store = createSessionStore({ weightInitMode: 'random' })
  store.patch('s1', 'p/m', { stochasticActive: true }, { offered: MODERN })
  const entry = store.read('s1', 'p/m', { offered: MODERN })
  assert.deepEqual(Object.keys(entry.weights).sort(), [...MODERN].sort())
  assert.ok(Object.values(entry.weights).every((weight) => weight >= 0.5))
  assert.doesNotThrow(() => assertConfigMatchesOffered(entry, MODERN))
})

test('a complete profile passes the guard', () => {
  const mode = {
    weights: Object.fromEntries(MODERN.map(tier => [tier, 1])),
    firstTurnEffort: 'high',
    toolErrorEffort: 'high',
    pity: { enabled: true, fromEffort: 'none', maxStreak: 3, toEffort: 'high' },
  }
  assert.doesNotThrow(() => assertConfigMatchesOffered(mode, MODERN))
  // An explicit zero is still a configured tier: keys, not values, are compared.
  assert.doesNotThrow(() => assertConfigMatchesOffered({ ...mode, weights: { none: 0, low: 1, medium: 1, high: 1 } }, MODERN))
})

test('a missing or extra weight key rejects the profile', () => {
  const base = {
    weights: Object.fromEntries(MODERN.map(tier => [tier, 1])),
    firstTurnEffort: 'high',
    toolErrorEffort: 'high',
    pity: DEFAULT_PITY,
  }
  const message = '当前模型的思考档位列表与已保存配置不一致，请在 Stochastic 面板中重新配置'
  const missing = { ...base, weights: { none: 1, low: 1 } }
  assert.throws(() => assertConfigMatchesOffered(missing, MODERN), error => error.message.includes(message))
  const extra = { ...base, weights: { ...base.weights, off: 1 } }
  assert.throws(() => assertConfigMatchesOffered(extra, MODERN), error => error.message.includes(message))
})

test('a stale first-step, tool-error or guard tier rejects the profile', () => {
  const base = {
    weights: Object.fromEntries(MODERN.map(tier => [tier, 1])),
    firstTurnEffort: 'high',
    toolErrorEffort: 'high',
    pity: DEFAULT_PITY,
  }
  const message = '当前模型的思考档位列表与已保存配置不一致，请在 Stochastic 面板中重新配置'
  for (const change of [{ firstTurnEffort: 'off' }, { toolErrorEffort: 'off' }]) {
    assert.throws(() => assertConfigMatchesOffered({ ...base, ...change }, MODERN), error => error.message.includes(message))
  }
  // The guard is only checked while enabled; an inert rule cannot be stale.
  assert.doesNotThrow(() => assertConfigMatchesOffered({
    ...base, pity: { enabled: false, fromEffort: 'off', maxStreak: 3, toEffort: 'off' },
  }, MODERN))
  assert.throws(() => assertConfigMatchesOffered({
    ...base, pity: { enabled: true, fromEffort: 'off', maxStreak: 3, toEffort: 'high' },
  }, MODERN), error => error.message.includes(message))
  assert.throws(() => assertConfigMatchesOffered({
    ...base, pity: { enabled: true, fromEffort: 'none', maxStreak: 3, toEffort: 'off' },
  }, MODERN), error => error.message.includes(message))
})

test('the guard never mutates the profile or a model with no advertised tiers', () => {
  const mode = {
    weights: { off: 1 },
    firstTurnEffort: 'off',
    toolErrorEffort: 'off',
    pity: { enabled: true, fromEffort: 'off', maxStreak: 3, toEffort: 'off' },
  }
  const frozen = JSON.stringify(mode)
  assert.throws(() => assertConfigMatchesOffered(mode, MODERN))
  assert.equal(JSON.stringify(mode), frozen, 'pure: the same object survives a failed check')
  assert.doesNotThrow(() => assertConfigMatchesOffered(mode, []), 'nothing to compare against')
})

test('a stale record throws in the pre-step hook, leaving memory and the saved file untouched', async () => {
  // `agent/inbox/claimed` and `session/event` swallow listener errors, so the
  // guard now lives in `agent/pre-step` — the one waterfall the host runs without
  // try/catch. A throw there ends the turn and becomes a client-visible error.
  const env = fakeContext({ efforts: MODERN })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  // A profile saved for a vocabulary that has since lost `off`.
  plugin.sessions.patch(agent.session.id, 'p/m', {
    stochasticActive: true,
    weights: { off: 1 },
    firstTurnEffort: 'off',
    toolErrorEffort: 'off',
    pity: DEFAULT_PITY,
  })
  const before = JSON.stringify(plugin.sessions.read(agent.session.id, 'p/m', { offered: MODERN }))
  const beforeSelection = agent.model.current().reasoningEffort
  const preStep = env.listeners['agent/pre-step'][0]
  assert.equal(typeof preStep, 'function', 'the guard is registered on the one hook that can abort')
  let reachedNext = false
  // The listener is async now (it awaits the adapter), so the failure arrives as
  // a rejection — the host awaits this same promise inside turn()'s catch.
  await assert.rejects(
    () => preStep(
      { agent, modelSelection: { provider: 'p', model: 'm' } },
      () => { reachedNext = true },
    ),
    error => error.message.includes('当前模型的思考档位列表与已保存配置不一致，请在 Stochastic 面板中重新配置'),
  )
  assert.equal(reachedNext, false, 'the step is never entered, so the turn stops here')
  const after = JSON.stringify(plugin.sessions.read(agent.session.id, 'p/m', { offered: MODERN }))
  assert.equal(after, before, 'the in-memory record is byte-for-byte unchanged')
  assert.equal(agent.model.current().reasoningEffort, beforeSelection, 'no tier was applied')
  assert.equal(plugin.sessions.lastDecision(), null, 'no decision was recorded for the failed step')
})

test('a consistent profile passes the pre-step hook and the step proceeds', async () => {
  const env = fakeContext({ efforts: MODERN })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  plugin.sessions.patch(agent.session.id, 'p/m', {
    stochasticActive: true,
    weights: Object.fromEntries(MODERN.map(tier => [tier, 1])),
    firstTurnEffort: 'high',
    toolErrorEffort: 'high',
    pity: DEFAULT_PITY,
  })
  const preStep = env.listeners['agent/pre-step'][0]
  let reachedNext = false
  await assert.doesNotReject(() => preStep(
    { agent, modelSelection: { provider: 'p', model: 'm' } },
    () => { reachedNext = true },
  ))
  assert.equal(reachedNext, true, 'a valid profile lets the step through')
})

// ---------------------------------------------------------------------------
// The one invariant: a saved tier SET must equal the model's offered SET
// ---------------------------------------------------------------------------

test('isConfigConsistent compares sets exactly, not sums or overlaps', () => {
  const pity = { enabled: false, fromEffort: '', maxStreak: 3, toEffort: '' }
  const offered = ['low', 'high', 'max']
  const consistent = { weights: { low: 0.5, high: 0.3, max: 0.2 }, firstTurnEffort: 'max', toolErrorEffort: 'high', pity }
  assert.equal(isConfigConsistent(consistent, offered), true, 'a complete table with live controls is consistent')

  // The reported bug: a tier the model no longer offers is still in the saved
  // table. Sizes differ (4 vs 3), so the table must be rejected outright.
  const deleted = { ...consistent, weights: { minimal: 0.7, low: 0.15, high: 0.1, max: 0.05 } }
  assert.equal(isConfigConsistent(deleted, offered), false, 'a deleted tier makes the sizes differ')
  assert.equal(isConfigConsistent({ ...consistent, weights: { low: 1, high: 1 } }, offered), false, 'a missing tier')

  // All keys present but a control points at a dead tier.
  assert.equal(isConfigConsistent({ ...consistent, firstTurnEffort: 'minimal' }, offered), false)
  assert.equal(isConfigConsistent({ ...consistent, toolErrorEffort: 'minimal' }, offered), false)
  const live = { enabled: true, fromEffort: 'minimal', maxStreak: 3, toEffort: 'high' }
  assert.equal(isConfigConsistent({ ...consistent, pity: live }, offered), false, 'an enabled guard names a dead tier')
  assert.equal(isConfigConsistent({ ...consistent, pity: { ...live, enabled: false } }, offered), true, 'an inert guard is ignored')

  // '' means "not chosen" and is allowed; it is not a stale name.
  assert.equal(isConfigConsistent({ ...consistent, firstTurnEffort: '', toolErrorEffort: '' }, offered), true)
  // A model with no offered tiers has no set to compare; the caller skips it.
  assert.equal(isConfigConsistent(deleted, []), false, 'a saved table never matches an empty vocabulary')
})

// ---------------------------------------------------------------------------
// No cache: the adapter is asked every time, so an edit is visible immediately
// ---------------------------------------------------------------------------

test('a tier deleted between two calls is visible at once, with no refresh event', async () => {
  // The bug this pins: a cached row kept advertising `minimal` after the user
  // removed it, because the host publishes NO event when `reasoningEfforts`
  // changes (pi-ai never re-registers for a tier edit). The fix is that nothing
  // is cached — the second call must simply see the second answer.
  let efforts = ['minimal', 'low', 'high', 'max']
  const table = createCapabilityTable(() => ({
    resolveModelInfo: async (provider, model) => ({
      provider,
      id: model,
      reasoning: { efforts: efforts.map(id => ({ id })) },
    }),
  }))

  assert.deepEqual(await table.offered('p', 'm'), ['minimal', 'low', 'high', 'max'], 'the first call sees four tiers')

  // The user deletes `minimal` in the settings panel. Nothing is emitted, nothing
  // is invalidated, no timer elapses — the adapter's answer is simply different.
  efforts = ['low', 'high', 'max']

  assert.deepEqual(await table.offered('p', 'm'), ['low', 'high', 'max'], 'the very next call sees three')
  assert.equal(await table.supportsReasoning('p', 'm'), true)
})

test('the pre-step guard blocks the very next step after a tier is deleted', async () => {
  // Same scenario end to end: the saved table still names four tiers, the model
  // now advertises three, and the next step is rejected — no event in between.
  let efforts = ['minimal', 'low', 'high', 'max']
  const env = fakeContext({
    resolveModelInfo: async (provider, model) => ({
      provider,
      id: model,
      reasoning: { efforts: efforts.map(id => ({ id })) },
    }),
  })
  const plugin = apply(env.ctx, { ...DEFAULT_CONFIG, log: false })
  await env.ready()
  const agent = env.makeAgent()
  plugin.sessions.patch(agent.session.id, 'p/m', {
    stochasticActive: true,
    weights: { minimal: 0.4, low: 1, high: 1, max: 1 },
    firstTurnEffort: 'max',
    toolErrorEffort: 'high',
    pity: DEFAULT_PITY,
  })

  const preStep = env.listeners['agent/pre-step'][0]
  const args = () => [
    { agent, modelSelection: { provider: 'p', model: 'm' } },
    () => {},
  ]
  // Consistent while the model still advertises all four.
  await assert.doesNotReject(() => preStep(...args()), 'four tiers still match the saved table')

  efforts = ['low', 'high', 'max']

  const before = JSON.stringify(plugin.sessions.read(agent.session.id, 'p/m', { offered: efforts }))
  await assert.rejects(
    () => preStep(...args()),
    error => error.message.includes('当前模型的思考档位列表与已保存配置不一致'),
    'the next step is rejected without any refresh event',
  )
  const after = JSON.stringify(plugin.sessions.read(agent.session.id, 'p/m', { offered: efforts }))
  assert.equal(after, before, 'the record is untouched by the rejection')
})
