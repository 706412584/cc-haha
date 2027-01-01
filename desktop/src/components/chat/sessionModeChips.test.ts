import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n'
import { sessionModeChip } from './sessionModeChips'

describe('session mode chips', () => {
  it('maps each pipeline flavor to its header chip, and normal to none', () => {
    expect(sessionModeChip('normal')).toBeNull()
    expect(sessionModeChip('')).toBeNull()
    expect(sessionModeChip('re')).toBeNull()

    expect(sessionModeChip('unrestricted')).toEqual({
      testId: 'session-unrestricted-chip',
      icon: 'all_inclusive',
      labelKey: 'session.unrestrictedChip',
      tooltipKey: 'session.unrestrictedChipTooltip',
    })
    expect(sessionModeChip('solo')).toEqual({
      testId: 'session-solo-chip',
      icon: 'linear_scale',
      labelKey: 'session.soloPipelineChip',
      tooltipKey: 'session.soloPipelineChipTooltip',
    })
    expect(sessionModeChip('redteam')).toEqual({
      testId: 'session-redteam-chip',
      icon: 'shield',
      labelKey: 'session.redteamChip',
      tooltipKey: 'session.redteamChipTooltip',
    })
  })

  it('resolves to real localized labels in every locale', () => {
    for (const locale of ['zh', 'zh-TW', 'en', 'jp', 'kr'] as const) {
      for (const mode of ['unrestricted', 'solo', 'redteam']) {
        const chip = sessionModeChip(mode)!
        expect(translate(locale, chip.labelKey)).not.toBe(chip.labelKey)
        expect(translate(locale, chip.tooltipKey)).not.toBe(chip.tooltipKey)
      }
    }
  })
})
