/**
 * The client and the server are handed a session id by two DIFFERENT hosts with
 * different shapes and field orders, so there is one reader per side and the
 * first non-nullish field wins. Types only — nothing here reaches a bundle.
 */

/** A slot's props, as far as the session id is concerned (client side). */
export interface SessionIdProps {
  /** Standard `session`-scoped prop: the bound Session id. */
  sessionId?: string
  /** Nested shapes some hosts hand down instead of `sessionId`. */
  session?: { sessionId?: string; id?: string }
}

/** An object that may carry a session id (server side). */
export interface SessionIdFields {
  sessionId?: unknown
  /** The live `Session` the agent drives; its `id` is the authoritative one. */
  session?: { id?: unknown }
  /** The agent's own id, the last fallback. */
  id?: unknown
}

/**
 * The registration's own `id` is the slot cell key, never a session, so it must
 * not be read here — doing so produced `?session=stochastic-thinking` requests
 * for a session that does not exist. Returns '' when the slot is not bound yet.
 */
export function slotSessionIdOf(props: SessionIdProps | undefined): string {
  const candidate = props?.sessionId ?? props?.session?.sessionId ?? props?.session?.id
  return typeof candidate === 'string' ? candidate : ''
}

/** Returns '' when the object carries no id. */
export function agentSessionIdOf(value: SessionIdFields | undefined): string {
  const id = value?.session?.id ?? value?.sessionId ?? value?.id
  return typeof id === 'string' ? id : ''
}
