import { api } from './client'

/**
 * The main system-prompt override in all its states: the user's replacement
 * (null while the built-in is in effect), the built-in static snapshot offered
 * as a starting point, the server ceiling for a stored override, plus the two
 * mode-owned presets (unrestricted / redteam) and the named preset library.
 *
 * Distinct from the orchestration prompts endpoint: those three are per-mode
 * ADDENDA, this one REPLACES the base system prompt via `--system-prompt-file`.
 */
export type SystemPromptModePresetId = 'unrestricted' | 'redteam'

export type SystemPromptSlotState = {
  custom: string | null
  isCustom: boolean
}

export type NamedSystemPromptPreset = {
  id: string
  name: string
  text: string
}

export type SystemPromptResponse = {
  custom: string | null
  isCustom: boolean
  /**
   * The built-in prompt's STATIC sections (intro, rules, tools, tone), for the
   * "load built-in default" button. Empty when the server could not build it.
   * It excludes the dynamic sections (environment, memory, skills, language) —
   * those are recomputed per session and cannot be snapshotted.
   */
  default: string
  maxChars: number
  /** Per-mode slots: only sessions running that mode consult them. */
  modePresets: Record<SystemPromptModePresetId, SystemPromptSlotState>
  /** User-named preset library (add/delete/edit). */
  namedPresets: NamedSystemPromptPreset[]
}

export type SystemPromptSaveResponse = {
  ok: true
  /** The state that actually resulted; a whitespace-only body resets it. */
  isCustom: boolean
}

export const systemPromptApi = {
  get() {
    return api.get<SystemPromptResponse>('/api/system-prompt')
  },

  save(text: string) {
    return api.put<SystemPromptSaveResponse>('/api/system-prompt', { text })
  },

  /** Drop the override so the session falls back to the built-in prompt. */
  reset() {
    return api.delete<SystemPromptSaveResponse>('/api/system-prompt')
  },

  /** Save a mode-owned slot (unrestricted / redteam); whitespace-only clears it. */
  saveMode(mode: SystemPromptModePresetId, text: string) {
    return api.put<SystemPromptSaveResponse>(`/api/system-prompt/modes/${mode}`, { text })
  },

  resetMode(mode: SystemPromptModePresetId) {
    return api.delete<SystemPromptSaveResponse>(`/api/system-prompt/modes/${mode}`)
  },

  createPreset(name: string, text: string) {
    return api.post<{ ok: true; preset: NamedSystemPromptPreset }>('/api/system-prompt/presets', { name, text })
  },

  updatePreset(id: string, patch: { name?: string; text?: string }) {
    return api.put<{ ok: true; preset: NamedSystemPromptPreset }>(
      `/api/system-prompt/presets/${encodeURIComponent(id)}`,
      patch,
    )
  },

  deletePreset(id: string) {
    return api.delete<{ ok: true }>(`/api/system-prompt/presets/${encodeURIComponent(id)}`)
  },
}
