import { apply, DEFAULT_CONFIG, stateOf } from './dist/index.js'
const listeners = { 'agent/inbox/claimed': [], 'session/event': [], 'llm/models-updated': [], 'llm/adapters-updated': [], 'llm/stream': [] }
const agents = []
const ctx = {
  on(e, l) { listeners[e].push(l); return () => {} },
  get(s) {
    if (s === 'agents') return { get: id => agents.find(a => a.id === id), list: () => [...agents] }
    if (s === 'llm') return { listProviders: () => [{ name: 'p' }], listModels: async () => [{ id: 'm' }], resolveModelInfo: async (p, m) => ({ provider: p, id: m, reasoning: { efforts: [{ id: 'minimal' }, { id: 'low' }, { id: 'high' }, { id: 'max' }] } }) }
    return undefined
  },
}
const emit = (e, ...a) => { for (const l of listeners[e]) l(...a) }
const plugin = apply(ctx, { ...DEFAULT_CONFIG, log: false, stochasticActive: true, weights: { minimal: 1 } })
for (let i = 0; i < 20; i++) await Promise.resolve()
await new Promise(r => setTimeout(r, 5))
let sel = { provider: 'p', model: 'm', reasoningEffort: 'minimal' }
const agent = { id: 's1', session: { id: 's1' }, model: { current: () => ({ ...sel }), select: n => { sel = { ...n } } } }
agents.push(agent)
emit('session/event', agent.session, { type: 'tool/result', data: { message: { isError: true } } })
console.log('state after tool/result:', JSON.stringify(stateOf(agent)))
emit('session/event', agent.session, { type: 'step/end', data: { turn: 1, step: 1 } })
await new Promise(r => setTimeout(r, 20))
console.log('selected:', sel.reasoningEffort, 'state:', JSON.stringify(stateOf(agent)))
