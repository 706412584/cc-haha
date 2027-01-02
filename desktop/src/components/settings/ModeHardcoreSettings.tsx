import { useEffect, useState } from 'react'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { useTranslation } from '@/i18n'
import {
  modeHardcoreApi,
  type HardcorePosition,
  type ModeHardcorePreferences,
} from '@/api/modeHardcore'

/** Left-to-right order of the placement selector (matches dsh-purge's tuning values). */
const POSITIONS: readonly HardcorePosition[] = ['head', 'tail', 'both']

const POSITION_LABEL_KEYS = {
  head: 'settings.orchestration.hardcore.positionHead',
  tail: 'settings.orchestration.hardcore.positionTail',
  both: 'settings.orchestration.hardcore.positionBoth',
} as const

/**
 * 强注入 settings — a switch plus a head/tail/both placement picker.
 *
 * The layer only applies to the unrestricted / redteam session modes (the
 * server gates it); turning it off restores the plain mode prompt. Saves
 * immediately on click — no draft to forget to save — and reverts the local
 * state when the save fails so the control never lies about what is stored.
 */
export function ModeHardcoreSettings() {
  const t = useTranslation()
  const [prefs, setPrefs] = useState<ModeHardcorePreferences | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void modeHardcoreApi.get()
      .then((value) => { if (alive) setPrefs(value) })
      .catch(() => { if (alive) setPrefs({ enabled: false, position: 'tail', refusalRetry: false }) })
    return () => { alive = false }
  }, [])

  const update = async (patch: Partial<ModeHardcorePreferences>) => {
    if (!prefs || saving) return
    const previous = prefs
    setPrefs({ ...prefs, ...patch })
    setSaving(true)
    setError(null)
    try {
      const saved = await modeHardcoreApi.save(patch)
      setPrefs({ enabled: saved.enabled, position: saved.position, refusalRetry: saved.refusalRetry })
    } catch {
      setPrefs(previous)
      setError(t('settings.orchestration.hardcore.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  if (!prefs) return null

  return (
    <section
      aria-label={t('settings.orchestration.hardcore.title')}
      className="mb-4 rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
            {t('settings.orchestration.hardcore.title')}
          </div>
          <p className="mt-1 text-xs leading-5 text-[var(--color-text-secondary)]">
            {t('settings.orchestration.hardcore.description')}
          </p>
        </div>
        <ToggleSwitch
          checked={prefs.enabled}
          disabled={saving}
          onChange={() => void update({ enabled: !prefs.enabled })}
          ariaLabel={t('settings.orchestration.hardcore.title')}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
            {t('settings.orchestration.hardcore.refusalRetryTitle')}
          </div>
          <p className="mt-1 text-xs leading-5 text-[var(--color-text-secondary)]">
            {t('settings.orchestration.hardcore.refusalRetryDescription')}
          </p>
        </div>
        <ToggleSwitch
          checked={prefs.refusalRetry}
          disabled={saving}
          onChange={() => void update({ refusalRetry: !prefs.refusalRetry })}
          ariaLabel={t('settings.orchestration.hardcore.refusalRetryTitle')}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-xs text-[var(--color-text-secondary)]">
          {t('settings.orchestration.hardcore.positionTitle')}
        </span>
        <div role="group" aria-label={t('settings.orchestration.hardcore.positionTitle')} className="inline-flex overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)]">
          {POSITIONS.map((position) => {
            const active = prefs.position === position
            return (
              <button
                key={position}
                type="button"
                aria-pressed={active}
                disabled={saving}
                onClick={() => void update({ position })}
                className={`px-3 py-1 text-xs transition-colors ${
                  active
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                    : 'bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                {t(POSITION_LABEL_KEYS[position])}
              </button>
            )
          })}
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-2 text-xs text-[var(--color-error)]">{error}</p>
      ) : null}
    </section>
  )
}
