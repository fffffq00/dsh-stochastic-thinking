/**
 * Tool-call facts: which `tool/result` payloads count as a failure, and whether a
 * queued message is the human's own prompt.
 *
 * Both questions are asked from `session-state.ts` and `hooks.ts`; they live in
 * their own module because they are pure predicates over host payloads.
 */

/**
 * Detect the marker DSH appends when a command finishes with a non-zero code.
 * @param data - `tool/result` event data.
 * @returns true when the result text reports a non-zero exit.
 */
export function hasNonZeroExit(data: unknown): boolean {
  const content = (data as { message?: { content?: unknown } })?.message?.content
  if (!Array.isArray(content)) return false
  return content.some((block: { type?: string; text?: string }) => block?.type === 'text'
    && typeof block.text === 'string'
    && /\[Command finished with exit code (?!0\])-?\d+\]|\[shell exited: code (?!0\])-?\d+\]/.test(block.text))
}

/**
 * Whether a `tool/result` payload reports a failure.
 * @param data - `tool/result` event data.
 * @returns true for a tool error or a non-zero command exit code.
 */
export function isToolFailure(data: unknown): boolean {
  if (data === null || typeof data !== 'object') return false
  const payload = data as { error?: unknown; message?: { isError?: boolean } }
  if (payload.error !== undefined) return true
  if (payload.message?.isError === true) return true
  return hasNonZeroExit(data)
}

/** Whether a queued message is the human's own prompt rather than injected context. */
export function isHumanMessage(message: unknown): boolean {
  const candidate = message as { role?: string; source?: { kind?: string } } | null | undefined
  return candidate?.role === 'user' && candidate.source?.kind === 'user'
}
