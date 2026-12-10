/**
 * Fail-fast guard run before a step draws. The sampler trusts its tier ids now,
 * so a profile saved for another model's vocabulary must be rejected here rather
 * than silently resolved to a tier the user never configured. Pure over its args:
 * it never touches the store, the file, or the `mode` it inspects.
 *
 * The DECISION comes from the single shared invariant `isConfigConsistent`; this
 * module only turns a false into a human-readable error. The extra detail is for
 * diagnosis only — it can never make a profile pass that the invariant rejects.
 */

import { isConfigConsistent, type ConfigShape, type TierId } from '../shared/types.ts'

const MISMATCH = '当前模型的思考档位列表与已保存配置不一致，请在 Stochastic 面板中重新配置'

/** A diagnostic suffix naming the exact difference; never affects the verdict. */
function detail(mode: ConfigShape, offered: ReadonlyArray<TierId>): string {
  const stored = new Set(Object.keys(mode.weights))
  const live = new Set(offered)
  const missing = offered.filter((tier) => !stored.has(tier))
  const extra = [...stored].filter((tier) => !live.has(tier))
  const parts: string[] = []
  if (missing.length > 0) parts.push(`缺少: ${missing.join(', ')}`)
  if (extra.length > 0) parts.push(`多余: ${extra.join(', ')}`)
  return parts.length > 0 ? ` (${parts.join('; ')})` : ''
}

export function assertConfigMatchesOffered(mode: ConfigShape, offered: ReadonlyArray<TierId>): void {
  // No advertised tier means the controller skips the step; there is no set to
  // compare against and no saved table could ever match an empty vocabulary.
  if (offered.length === 0) return
  if (isConfigConsistent(mode, offered)) return
  throw new Error(`${MISMATCH}${detail(mode, offered)}`)
}
