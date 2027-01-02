import { useEffect, useState } from 'react'
import { CircleAlert, FileDown, PencilLine, Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { SettingsPageHeader } from '@/components/settings/SettingsSection'
import { useTranslation } from '@/i18n'
import type { SystemPromptModePresetId, SystemPromptResponse } from '@/api/systemPrompt'
import {
  selectIsDirty,
  useSystemPromptStore,
  type SystemPromptSlotKey,
} from '@/stores/systemPromptStore'

const MODE_SLOTS: readonly SystemPromptModePresetId[] = ['unrestricted', 'redteam']

function presetIdOf(slot: SystemPromptSlotKey): string | null {
  return slot.startsWith('preset:') ? slot.slice('preset:'.length) : null
}

function slotIsCustom(data: SystemPromptResponse, slot: SystemPromptSlotKey): boolean {
  if (slot === 'default') return data.isCustom
  if (slot === 'unrestricted' || slot === 'redteam') return data.modePresets?.[slot]?.isCustom === true
  return false
}

/**
 * Editor for the session's main system prompt — the base prompt that REPLACES
 * the built-in one (unlike the orchestration prompts, which append to it).
 *
 * Because it replaces rather than appends, setting an override drops the
 * built-in environment/memory/skill sections, so the panel carries a standing
 * warning rather than a soft hint.
 *
 * Presets: the left rail switches between the normal slot, the two mode-owned
 * slots (unrestricted / redteam — only sessions in that mode read them), and
 * user-named presets (add/delete/edit). Editing a mode slot or a named preset
 * never touches the normal override.
 */
export function SystemPromptSettings() {
  const t = useTranslation()
  const data = useSystemPromptStore((s) => s.data)
  const selected = useSystemPromptStore((s) => s.selected)
  const draft = useSystemPromptStore((s) => s.draft)
  const nameDraft = useSystemPromptStore((s) => s.nameDraft)
  const isLoading = useSystemPromptStore((s) => s.isLoading)
  const isSaving = useSystemPromptStore((s) => s.isSaving)
  const error = useSystemPromptStore((s) => s.error)
  const lastSavedAt = useSystemPromptStore((s) => s.lastSavedAt)
  const isDirty = useSystemPromptStore(selectIsDirty)
  const fetch = useSystemPromptStore((s) => s.fetch)
  const selectSlot = useSystemPromptStore((s) => s.selectSlot)
  const updateDraft = useSystemPromptStore((s) => s.updateDraft)
  const updateName = useSystemPromptStore((s) => s.updateName)
  const save = useSystemPromptStore((s) => s.save)
  const resetToDefault = useSystemPromptStore((s) => s.resetToDefault)
  const addPreset = useSystemPromptStore((s) => s.addPreset)
  const deletePreset = useSystemPromptStore((s) => s.deletePreset)
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [confirm, setConfirm] = useState<null | { kind: 'reset' } | { kind: 'deletePreset'; id: string }>(null)

  useEffect(() => {
    void fetch()
  }, [fetch])

  const maxChars = data?.maxChars ?? 200_000
  const isTooLong = draft.length > maxChars
  const isBlank = draft.trim().length === 0
  const currentPresetId = presetIdOf(selected)
  const isNamedPreset = currentPresetId !== null
  const nameIsBlank = nameDraft.trim().length === 0
  const canSave = Boolean(data) && isDirty && !isTooLong && !isSaving && !isBlank && (!isNamedPreset || !nameIsBlank)
  const canLoadDefault = Boolean(data?.default) && draft !== data?.default && !isSaving
  const isCustomCurrent = data !== null && slotIsCustom(data, selected)

  const handleSelectSlot = (slot: SystemPromptSlotKey) => {
    if (slot === selected) return
    if (isDirty && !window.confirm(t('settings.systemPrompt.discardUnsavedConfirm'))) return
    selectSlot(slot)
    setIsPreviewing(false)
  }

  const handleReset = async () => {
    const reset = await resetToDefault()
    if (reset) setConfirm(null)
  }

  const handleDeletePreset = async (id: string) => {
    const deleted = await deletePreset(id)
    if (deleted) setConfirm(null)
  }

  const slotTitle = (() => {
    if (selected === 'default') return t('settings.systemPrompt.presetDefault')
    if (selected === 'unrestricted') return t('settings.systemPrompt.presetUnrestricted')
    if (selected === 'redteam') return t('settings.systemPrompt.presetRedteam')
    return (data?.namedPresets ?? []).find((preset) => preset.id === currentPresetId)?.name ?? t('settings.systemPrompt.namedPresets')
  })()

  return (
    <div className="w-full min-w-0">
      <SettingsPageHeader
        title={t('settings.systemPrompt.title')}
        description={t('settings.systemPrompt.description')}
      />

      {data === null && (isLoading || error === null) ? (
        // `error === null` covers the first paint, before the mount effect has
        // set `isLoading` — otherwise the panel flashes a load failure for one
        // frame every time it opens.
        <LoadingState label={t('common.loading')} labelHidden size="md" />
      ) : data === null ? (
        <ErrorState
          title={t('settings.systemPrompt.loadFailed')}
          detail={error}
          onRetry={() => void fetch()}
          retryLabel={t('common.retry')}
          size="lg"
        />
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside
            role="tablist"
            aria-orientation="vertical"
            aria-label={t('settings.systemPrompt.title')}
            className="flex min-w-0 flex-col gap-1 rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-2"
          >
            <SlotTab
              slot="default"
              label={t('settings.systemPrompt.presetDefault')}
              active={selected === 'default'}
              custom={data.isCustom}
              onSelect={handleSelectSlot}
            />
            {MODE_SLOTS.map((mode) => (
              <SlotTab
                key={mode}
                slot={mode}
                label={mode === 'unrestricted'
                  ? t('settings.systemPrompt.presetUnrestricted')
                  : t('settings.systemPrompt.presetRedteam')}
                active={selected === mode}
                custom={data.modePresets?.[mode]?.isCustom === true}
                onSelect={handleSelectSlot}
              />
            ))}
            <div className="mt-2 px-2 text-xs font-medium uppercase tracking-normal text-[var(--color-text-tertiary)]">
              {t('settings.systemPrompt.namedPresets')}
            </div>
            {(data.namedPresets ?? []).map((preset) => (
              <SlotTab
                key={preset.id}
                slot={`preset:${preset.id}`}
                label={preset.name}
                active={selected === `preset:${preset.id}`}
                onSelect={handleSelectSlot}
              />
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 justify-start"
              disabled={isSaving}
              onClick={() => void addPreset()}
              icon={<Plus size={14} aria-hidden="true" />}
            >
              {t('settings.systemPrompt.addPreset')}
            </Button>
          </aside>

          <section className="flex min-h-[560px] min-w-0 flex-col overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs font-medium uppercase tracking-normal text-[var(--color-text-tertiary)]">
                  {slotTitle}
                </span>
                {isNamedPreset ? null : <ModeBadge isCustom={isCustomCurrent} />}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={isPreviewing}
                  onClick={() => setIsPreviewing((previous) => !previous)}
                  icon={<PencilLine size={14} aria-hidden="true" />}
                >
                  {isPreviewing ? t('settings.systemPrompt.edit') : t('settings.systemPrompt.preview')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!canLoadDefault}
                  onClick={() => updateDraft(data.default)}
                  icon={<FileDown size={14} aria-hidden="true" />}
                >
                  {t('settings.systemPrompt.loadDefault')}
                </Button>
                {!isNamedPreset && isCustomCurrent ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSaving}
                    onClick={() => setConfirm({ kind: 'reset' })}
                    icon={<RotateCcw size={14} aria-hidden="true" />}
                  >
                    {t('settings.systemPrompt.resetToDefault')}
                  </Button>
                ) : null}
                {isNamedPreset && currentPresetId ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSaving}
                    onClick={() => setConfirm({ kind: 'deletePreset', id: currentPresetId })}
                    icon={<Trash2 size={14} aria-hidden="true" />}
                  >
                    {t('settings.systemPrompt.deletePreset')}
                  </Button>
                ) : null}
              </div>
            </div>

            {isNamedPreset ? (
              <div className="border-b border-[var(--color-border)] px-3 py-2">
                <input
                  aria-label={t('settings.systemPrompt.presetNameLabel')}
                  value={nameDraft}
                  onChange={(event) => updateName(event.target.value)}
                  spellCheck={false}
                  className="w-full rounded-[var(--radius-md)] border border-[var(--color-border)] bg-transparent px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none"
                />
              </div>
            ) : null}

            {selected !== 'default' ? (
              <p
                role="status"
                className="flex items-start gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-container)] px-3 py-2 text-xs leading-5 text-[var(--color-text-secondary)]"
              >
                <CircleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  {selected === 'unrestricted' || selected === 'redteam'
                    ? t('settings.systemPrompt.modeFallbackHint')
                    : t('settings.systemPrompt.namedPresetHint')}
                </span>
              </p>
            ) : (
              <p
                role="status"
                className="flex items-start gap-2 border-b border-[var(--color-border)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-5 text-[var(--color-on-warning-container)]"
              >
                <CircleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0">{t('settings.systemPrompt.replaceWarning')}</span>
              </p>
            )}

            {isPreviewing ? (
              <div className="min-h-0 flex-1 overflow-y-auto p-6">
                <MarkdownRenderer content={draft || ' '} variant="document" />
              </div>
            ) : (
              <textarea
                aria-label={t('settings.systemPrompt.editorLabel')}
                aria-describedby={isTooLong ? 'system-prompt-too-long' : undefined}
                value={draft}
                onChange={(event) => updateDraft(event.target.value)}
                spellCheck={false}
                placeholder={isNamedPreset ? undefined : t('settings.systemPrompt.placeholder')}
                className="min-h-0 flex-1 w-full resize-none overflow-auto bg-transparent p-5 font-mono text-[13px] leading-6 text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-tertiary)]"
              />
            )}

            {error && data !== null ? (
              <ErrorState title={t('settings.systemPrompt.saveFailed')} detail={error} size="sm" className="m-3" />
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3 py-2.5">
              <div className="flex min-w-0 flex-col gap-1 text-xs text-[var(--color-text-tertiary)]">
                <span className="flex flex-wrap items-center gap-2">
                  {isDirty ? <Badge tone="warning">{t('settings.systemPrompt.unsaved')}</Badge> : null}
                  {lastSavedAt && !isDirty ? <Badge tone="success">{t('settings.systemPrompt.saved')}</Badge> : null}
                  {isCustomCurrent ? <span>{t('settings.systemPrompt.applyHint')}</span> : <span>{t('settings.systemPrompt.editDefaultHint')}</span>}
                </span>
                {isTooLong ? (
                  <span id="system-prompt-too-long" role="alert" className="text-[var(--color-error)]">
                    {t('settings.systemPrompt.tooLong', { max: maxChars })}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs tabular-nums text-[var(--color-text-tertiary)]">
                  {draft.length} / {maxChars}
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={!canSave}
                  loading={isSaving}
                  onClick={() => void save()}
                  icon={<Save size={14} aria-hidden="true" />}
                >
                  {t('settings.systemPrompt.save')}
                </Button>
              </div>
            </div>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm?.kind === 'reset') void handleReset()
          else if (confirm?.kind === 'deletePreset') void handleDeletePreset(confirm.id)
        }}
        title={confirm?.kind === 'deletePreset'
          ? t('settings.systemPrompt.deletePreset')
          : t('settings.systemPrompt.resetToDefault')}
        body={confirm?.kind === 'deletePreset'
          ? t('settings.systemPrompt.deletePresetConfirm')
          : t('settings.systemPrompt.resetConfirm')}
        confirmLabel={confirm?.kind === 'deletePreset'
          ? t('settings.systemPrompt.deletePreset')
          : t('settings.systemPrompt.resetToDefault')}
        cancelLabel={t('common.cancel')}
        loading={isSaving}
      />
    </div>
  )
}

function SlotTab({
  slot,
  label,
  active,
  custom,
  onSelect,
}: {
  slot: SystemPromptSlotKey
  label: string
  active: boolean
  custom?: boolean
  onSelect: (slot: SystemPromptSlotKey) => void
}) {
  const t = useTranslation()
  return (
    <button
      type="button"
      role="tab"
      id={`system-prompt-tab-${slot}`}
      aria-selected={active}
      aria-controls="system-prompt-panel"
      onClick={() => onSelect(slot)}
      className={`flex min-h-10 w-full items-center gap-2 rounded-[var(--radius-md)] px-3 py-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
        active
          ? 'bg-[var(--color-surface)] text-[var(--color-text-primary)] shadow-[var(--shadow-dropdown)]'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
      }`}
    >
      <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{label}</span>
      {custom === undefined ? null : custom ? (
        <Badge tone="brand">{t('settings.systemPrompt.customBadge')}</Badge>
      ) : (
        <Badge tone="neutral">{t('settings.systemPrompt.defaultBadge')}</Badge>
      )}
    </button>
  )
}

function ModeBadge({ isCustom }: { isCustom: boolean }) {
  const t = useTranslation()
  return isCustom ? (
    <Badge tone="brand">{t('settings.systemPrompt.customBadge')}</Badge>
  ) : (
    <Badge tone="neutral">{t('settings.systemPrompt.defaultBadge')}</Badge>
  )
}
