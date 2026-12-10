/**
 * Test-only surface of the browser half.
 *
 * This module lives OUTSIDE `src/` on purpose: nothing here ships. `build.mjs`
 * bundles it into `dist/client-test.js` with the same DSH module-loader contract
 * the real client bundle uses, so the tests can render the actual components
 * without the production entry having to expose a `_test` object.
 */

import { Mount, REGISTERED_SLOTS, SLOTS } from '../../src/client/entries.tsx'
import { HitBreakdown, StochasticBadge, StochasticDock } from '../../src/client/ComposerDockBadge.tsx'
import { ModelLabel } from '../../src/client/ModelLabel.tsx'
import { ModelSeat, MODEL_SEAT_PRIORITY } from '../../src/client/seat/ModelSeat.tsx'
import { ModelPane } from '../../src/client/seat/ModelPane.tsx'
import { EffortPane } from '../../src/client/seat/EffortPane.tsx'
import { StochasticPanel } from '../../src/client/seat/StochasticPanel.tsx'
import { registerModelSeat } from '../../src/client/seat/register.ts'
import {
  createLazyDirectory,
  createSeatFace,
  directoryFor,
  installModelDirectories,
  installedModelDirectories,
  modelDirectoriesOf,
  snapshotOf,
  uninstallModelDirectories,
} from '../../src/client/seat/face.ts'
import { choiceOf, tierChoicesOf, tierNameOf } from '../../src/client/seat/tiers.ts'
import {
  ACCOUNT_PROVIDER,
  EMPTY_DIRECTORY,
  modelNameOf as seatModelNameOf,
  modelOf,
  providerNameOf,
  reasoningOf as seatReasoningOf,
  selectionFor,
  selectionForEffort,
} from '../../src/client/seat/types.ts'
import { sessionIdOf as seatSessionIdOf } from '../../src/client/seat/session.ts'
import { LABEL_PRIORITY, SEAT_SERVICES } from '../../src/client/index.tsx'
import {
  dockText,
  tierHitRows,
  modelNameOf,
  modelReasoningOf,
  pct,
  percentLabel,
  previewPatch,
  reasonLabel,
  tiersOf,
} from '../../src/client/display.ts'
import { SESSION_QUERY, cancelPendingWrites, stateStore, statsStore, withSession, WRITE_DEBOUNCE_MS } from '../../src/client/api.ts'
import { useHits } from '../../src/client/hooks.ts'
import { normalizeWeightsOver } from '../../src/shared/math.ts'

/** The components the slot router renders. */
export const components = {
  Mount,
  SLOTS,
  REGISTERED_SLOTS,
  ModelLabel,
  StochasticDock,
  StochasticBadge,
  HitBreakdown,
  ModelSeat,
  ModelPane,
  EffortPane,
  StochasticPanel,
}

/** The pure helpers a test may reach for directly. */
export const helpers = {
  pct,
  percentLabel,
  dockText,
  reasonLabel,
  withSession,
  SESSION_QUERY,
  tiersOf,
  tierHitRows,
  modelNameOf,
  modelReasoningOf,
  previewPatch,
  statsStore,
  stateStore,
  cancelPendingWrites,
  WRITE_DEBOUNCE_MS,
  normalizeWeightsOver,
  useHits,
}

/** The seat's internal helpers, exercised by the directory tests. */
export const seat = {
  MODEL_SEAT_PRIORITY,
  SEAT_SERVICES,
  LABEL_PRIORITY,
  registerModelSeat,
  createSeatFace,
  createLazyDirectory,
  installModelDirectories,
  uninstallModelDirectories,
  installedModelDirectories,
  modelDirectoriesOf,
  snapshotOf,
  directoryFor,
  modelNameOf: seatModelNameOf,
  reasoningOf: seatReasoningOf,
  providerNameOf,
  selectionFor,
  selectionForEffort,
  modelOf,
  sessionIdOf: seatSessionIdOf,
  tierChoicesOf,
  tierNameOf,
  choiceOf,
  EMPTY_DIRECTORY,
  ACCOUNT_PROVIDER,
}

/** The bridge object `build.mjs` copies onto the factory's `module.exports`. */
export const __st_test_exports = { components, helpers, seat }
