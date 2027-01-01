import type { TranslationKey } from '@/i18n'

/**
 * Metadata for the pipeline-mode chip shown in the session header. The chip is
 * the persistent affordance that the steering contract calls "明示当前模式"
 * (the `+` menu toggle only shows the state while the menu is open). Kept as a
 * pure model so the chip wiring is testable without rendering ActiveSession.
 */
export type SessionModeChip = {
  testId: string
  /** Material Symbols ligature name. */
  icon: string
  labelKey: TranslationKey
  tooltipKey: TranslationKey
}

const SESSION_MODE_CHIPS: Record<string, SessionModeChip> = {
  unrestricted: {
    testId: 'session-unrestricted-chip',
    icon: 'all_inclusive',
    labelKey: 'session.unrestrictedChip',
    tooltipKey: 'session.unrestrictedChipTooltip',
  },
  solo: {
    testId: 'session-solo-chip',
    icon: 'linear_scale',
    labelKey: 'session.soloPipelineChip',
    tooltipKey: 'session.soloPipelineChipTooltip',
  },
  redteam: {
    testId: 'session-redteam-chip',
    icon: 'shield',
    labelKey: 'session.redteamChip',
    tooltipKey: 'session.redteamChipTooltip',
  },
}

/** The chip for a pipeline mode; null for `normal` (and anything unknown). */
export function sessionModeChip(pipelineMode: string): SessionModeChip | null {
  return SESSION_MODE_CHIPS[pipelineMode] ?? null
}
