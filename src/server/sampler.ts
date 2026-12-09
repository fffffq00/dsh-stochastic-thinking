/**
 * The samplers, and writing their result into the durable model selection.
 *
 * A step either draws one reasoning tier from the session's weight table, or is
 * forced to the tier configured for this moment (the first step of a human
 * message, the step after a failed tool). Every drawn tier comes from the list
 * the adapter advertises, so the provider always accepts it.
 *
 * `agent.model.select()` is not a plain setter: the host appends a
 * `model/selection` session event. That has two consequences:
 *
 * 1. **Reentrancy.** The `session/event step/end` listener runs inside another
 *    append's publication, so the first write is rejected with "session append
 *    cannot reenter while another append is being published". The write is
 *    therefore retried on a macrotask, which lands after the publication and
 *    before the loop reads the selection at the start of the next step.
 * 2. **Self-echo.** The appended event is indistinguishable from a user pick, so
 *    a one-shot marker is left on the agent; see `consumeSelfSelection`.
 */

import { drawWeighted, effectiveWeights, normalizeWeightsOver } from '../shared/math.ts'
import {
  DEFAULT_WEIGHTS,
  type DecisionReason,
  type StepState,
  type TierId,
  type WeightedDecision,
} from '../shared/types.ts'
import { isThinkingOff } from './effort.ts'
import { noteAppliedEffort, stateOf } from './session-state.ts'
import type { Random } from '../shared/math.ts'

interface WeightedMode {
  weights?: unknown
  firstTurnEffort?: TierId
  toolErrorEffort?: TierId
}

export function decideWeighted(
  mode: WeightedMode | undefined,
  offered: ReadonlyArray<TierId>,
  state: StepState | undefined,
  random: Random = Math.random,
): WeightedDecision {
  const normalized = normalizeWeightsOver(effectiveWeights(mode?.weights, DEFAULT_WEIGHTS), offered)
  const draw = drawWeighted(normalized.entries, random)
  const forced = (reason: DecisionReason, tier: TierId): WeightedDecision => ({
    think: true,
    reason,
    forced: true,
    roll: draw.roll,
    effort: tier,
    sampled: draw.tier,
    entries: normalized.entries,
  })
  // A forced step names its tier outright; it does not depend on the draw.
  if (state?.firstStep === true) return forced('first-step', mode?.firstTurnEffort ?? 'max')
  if (state?.toolError === true) return forced('tool-error', mode?.toolErrorEffort ?? 'high')
  if (draw.tier === undefined) {
    return {
      think: false,
      reason: 'unsupported',
      forced: false,
      roll: draw.roll,
      effort: undefined,
      entries: normalized.entries,
    }
  }
  return {
    think: !isThinkingOff(draw.tier),
    reason: 'sample',
    forced: false,
    roll: draw.roll,
    effort: draw.tier as TierId,
    sampled: draw.tier,
    probability: draw.probability,
    entries: normalized.entries,
    fallback: normalized.fallback,
  }
}

export const SELECT_RETRIES = 5

export interface CurrentSelection {
  provider?: string
  model?: string
  reasoningEffort?: string
}

interface SelectableAgent {
  model?: {
    select?: (selection: { provider?: string; model?: string; reasoningEffort: TierId }) => void
  }
}

/**
 * Write one drawn tier into the durable model selection. A refused append (see
 * the module header) is retried on a macrotask; the retry keeps the drawn tier,
 * so a step still runs at the tier that was drawn.
 */
export function applySelection(
  agent: SelectableAgent,
  current: CurrentSelection,
  effort: TierId | undefined,
  onFailure?: (message: string) => void,
  attempt = 0,
): void {
  if (effort === undefined || effort === current.reasoningEffort) return
  try {
    // Mark the write first: the resulting `model/selection` event must not be
    // mistaken for a manual pick by this plugin's own listener.
    stateOf(agent).selfSelection = effort
    noteAppliedEffort(agent, effort)
    agent.model?.select?.({ provider: current.provider, model: current.model, reasoningEffort: effort })
  } catch (error) {
    if (attempt < SELECT_RETRIES) {
      const latest = (agent as { model?: { current?: () => CurrentSelection | undefined } }).model?.current?.()
      setTimeout(
        () => applySelection(agent, latest ?? current, effort, onFailure, attempt + 1),
        0,
      )
      return
    }
    stateOf(agent).selfSelection = null
    onFailure?.(`${(error as Error)?.message ?? error}`)
  }
}
