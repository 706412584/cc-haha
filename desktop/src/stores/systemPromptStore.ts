import { create } from 'zustand'
import {
  systemPromptApi,
  type NamedSystemPromptPreset,
  type SystemPromptModePresetId,
  type SystemPromptResponse,
} from '../api/systemPrompt'

/**
 * Ownership counters for in-flight requests.
 *
 * Same shape as `orchestrationPromptStore`: every fetch and every mutation
 * takes a ticket, and a response only lands while its ticket is still the
 * newest one. Without this a slow GET that resolves after the user already
 * saved would repaint the editor with the pre-save text.
 */
let fetchRequest = 0
let mutationRequest = 0

/** Which editor is active: the normal slot, a mode slot, or a named preset. */
export type SystemPromptSlotKey = 'default' | SystemPromptModePresetId | `preset:${string}`

const MODE_SLOTS: readonly SystemPromptModePresetId[] = ['unrestricted', 'redteam']

function isModeSlot(key: SystemPromptSlotKey): key is SystemPromptModePresetId {
  return (MODE_SLOTS as readonly string[]).includes(key)
}

function presetIdOf(key: SystemPromptSlotKey): string | null {
  return key.startsWith('preset:') ? key.slice('preset:'.length) : null
}

/** What the server currently has for `slot` — the baseline `draft` is dirty against. */
export function savedTextForSlot(data: SystemPromptResponse, slot: SystemPromptSlotKey): string {
  if (slot === 'default') return data.custom ?? data.default
  const presetId = presetIdOf(slot)
  if (presetId !== null) {
    return data.namedPresets?.find((preset) => preset.id === presetId)?.text ?? ''
  }
  const mode = slot as SystemPromptModePresetId
  const slotState = data.modePresets?.[mode]
  // Empty mode slot: the editor is seeded from the built-in snapshot, so that
  // is also the dirty baseline (the runtime fallback — normal override →
  // built-in — is explained by the hint, not mirrored into the draft).
  return slotState?.custom ?? data.default
}

function seedDraftFor(data: SystemPromptResponse, slot: SystemPromptSlotKey): string {
  if (slot === 'default') return data.custom ?? data.default
  const presetId = presetIdOf(slot)
  if (presetId !== null) {
    return data.namedPresets?.find((preset) => preset.id === presetId)?.text ?? ''
  }
  const mode = slot as SystemPromptModePresetId
  const slotState = data.modePresets?.[mode]
  // Seed an empty slot from the built-in snapshot so the editor has a starting
  // point (same choice the normal slot makes), never from the global override.
  return slotState?.custom ?? data.default
}

function nameDraftFor(data: SystemPromptResponse, slot: SystemPromptSlotKey): string {
  const presetId = presetIdOf(slot)
  if (presetId === null) return ''
  return data.namedPresets?.find((preset) => preset.id === presetId)?.name ?? ''
}

export type SystemPromptState = {
  /** Null until the first successful load — also how the UI tells load from save failures. */
  data: SystemPromptResponse | null
  /** Active editor slot (normal / mode / named preset). */
  selected: SystemPromptSlotKey
  /** The text in the editor, before any save. */
  draft: string
  /** The preset name while editing a named preset. */
  nameDraft: string
  isLoading: boolean
  isSaving: boolean
  error: string | null
  lastSavedAt: string | null

  fetch: () => Promise<void>
  selectSlot: (slot: SystemPromptSlotKey) => void
  updateDraft: (text: string) => void
  updateName: (name: string) => void
  save: () => Promise<boolean>
  resetToDefault: () => Promise<boolean>
  addPreset: () => Promise<boolean>
  deletePreset: (id: string) => Promise<boolean>
}

export const useSystemPromptStore = create<SystemPromptState>((set, get) => ({
  data: null,
  selected: 'default',
  draft: '',
  nameDraft: '',
  isLoading: false,
  isSaving: false,
  error: null,
  lastSavedAt: null,

  fetch: async () => {
    const request = ++fetchRequest
    set({ isLoading: true, error: null })
    try {
      const data = await systemPromptApi.get()
      if (request !== fetchRequest) return
      const current = get()
      const wasDirty = current.data
        ? current.draft !== savedTextForSlot(current.data, current.selected)
        : false
      set({
        data,
        isLoading: false,
        ...(wasDirty
          ? {}
          : {
              draft: seedDraftFor(data, current.selected),
              nameDraft: nameDraftFor(data, current.selected),
            }),
      })
    } catch (err) {
      if (request !== fetchRequest) return
      set({ error: (err as Error).message, isLoading: false })
    }
  },

  selectSlot: (slot) => {
    const { data } = get()
    if (!data) {
      set({ selected: slot })
      return
    }
    set({
      selected: slot,
      draft: seedDraftFor(data, slot),
      nameDraft: nameDraftFor(data, slot),
    })
  },

  updateDraft: (text) => set({ draft: text }),
  updateName: (name) => set({ nameDraft: name }),

  save: async () => {
    const { data, selected, draft, nameDraft, isSaving } = get()
    if (!data || isSaving) return false
    const maxChars = data.maxChars
    // Mirrors the server's 400s so an invalid save never leaves the client.
    if (draft.length > maxChars) return false
    const presetId = presetIdOf(selected)
    if (presetId !== null) {
      if (nameDraft.trim().length === 0) return false
    } else if (draft.trim().length === 0) {
      return false
    }
    const request = ++mutationRequest
    set({ isSaving: true, error: null })
    try {
      if (presetId !== null) {
        const result = await systemPromptApi.updatePreset(presetId, { name: nameDraft, text: draft })
        if (request !== mutationRequest) return false
        set((state) => {
          if (!state.data) return { isSaving: false }
          const namedPresets = (state.data.namedPresets ?? []).map((preset) =>
            preset.id === presetId ? result.preset : preset,
          )
          return {
            data: { ...state.data, namedPresets },
            isSaving: false,
            lastSavedAt: new Date().toISOString(),
          }
        })
        return true
      }
      if (isModeSlot(selected)) {
        const result = await systemPromptApi.saveMode(selected, draft)
        if (request !== mutationRequest) return false
        set((state) => {
          if (!state.data) return { isSaving: false }
          const modePresets = { ...state.data.modePresets }
          modePresets[selected] = result.isCustom
            ? { custom: draft, isCustom: true }
            : { custom: null, isCustom: false }
          return {
            data: { ...state.data, modePresets },
            isSaving: false,
            lastSavedAt: new Date().toISOString(),
          }
        })
        return true
      }
      const result = await systemPromptApi.save(draft)
      if (request !== mutationRequest) return false
      set((state) => {
        if (!state.data) return { isSaving: false }
        return {
          // `custom` takes the saved text while `draft` is left alone, so an
          // editor that kept receiving keystrokes stays dirty against the server.
          data: {
            ...state.data,
            custom: result.isCustom ? draft : null,
            isCustom: result.isCustom,
          },
          isSaving: false,
          lastSavedAt: new Date().toISOString(),
        }
      })
      return true
    } catch (err) {
      if (request !== mutationRequest) return false
      set({ error: (err as Error).message, isSaving: false })
      return false
    }
  },

  resetToDefault: async () => {
    const { data, selected, isSaving } = get()
    if (!data || isSaving || presetIdOf(selected) !== null) return false
    const request = ++mutationRequest
    set({ isSaving: true, error: null })
    try {
      if (isModeSlot(selected)) {
        await systemPromptApi.resetMode(selected)
        if (request !== mutationRequest) return false
        set((state) => {
          if (!state.data) return { isSaving: false }
          const modePresets = { ...state.data.modePresets }
          modePresets[selected] = { custom: null, isCustom: false }
          return {
            data: { ...state.data, modePresets },
            draft: state.data.default,
            isSaving: false,
            lastSavedAt: new Date().toISOString(),
          }
        })
        return true
      }
      await systemPromptApi.reset()
      if (request !== mutationRequest) return false
      set((state) => {
        if (!state.data) return { isSaving: false }
        // The editor follows back to the built-in snapshot so the panel never
        // shows an override the server no longer has.
        return {
          data: { ...state.data, custom: null, isCustom: false },
          draft: state.data.default,
          isSaving: false,
          lastSavedAt: new Date().toISOString(),
        }
      })
      return true
    } catch (err) {
      if (request !== mutationRequest) return false
      set({ error: (err as Error).message, isSaving: false })
      return false
    }
  },

  addPreset: async () => {
    const { data, isSaving } = get()
    if (!data || isSaving) return false
    const request = ++mutationRequest
    set({ isSaving: true, error: null })
    try {
      const existing = data.namedPresets ?? []
      const result = await systemPromptApi.createPreset(`Preset ${existing.length + 1}`, '')
      if (request !== mutationRequest) return false
      const preset: NamedSystemPromptPreset = result.preset
      set((state) => {
        if (!state.data) return { isSaving: false }
        return {
          data: { ...state.data, namedPresets: [...(state.data.namedPresets ?? []), preset] },
          selected: `preset:${preset.id}` as SystemPromptSlotKey,
          draft: preset.text,
          nameDraft: preset.name,
          isSaving: false,
          lastSavedAt: new Date().toISOString(),
        }
      })
      return true
    } catch (err) {
      if (request !== mutationRequest) return false
      set({ error: (err as Error).message, isSaving: false })
      return false
    }
  },

  deletePreset: async (id) => {
    const { data, isSaving, selected } = get()
    if (!data || isSaving) return false
    const request = ++mutationRequest
    set({ isSaving: true, error: null })
    try {
      await systemPromptApi.deletePreset(id)
      if (request !== mutationRequest) return false
      set((state) => {
        if (!state.data) return { isSaving: false }
        const namedPresets = (state.data.namedPresets ?? []).filter((preset) => preset.id !== id)
        const nextData = { ...state.data, namedPresets }
        if (selected === `preset:${id}`) {
          return {
            data: nextData,
            selected: 'default' as SystemPromptSlotKey,
            draft: seedDraftFor(nextData, 'default'),
            nameDraft: '',
            isSaving: false,
            lastSavedAt: new Date().toISOString(),
          }
        }
        return { data: nextData, isSaving: false, lastSavedAt: new Date().toISOString() }
      })
      return true
    } catch (err) {
      if (request !== mutationRequest) return false
      set({ error: (err as Error).message, isSaving: false })
      return false
    }
  },
}))

/**
 * Whether the editor holds text that differs from what the server has.
 *
 * Derived rather than stored: `draft` and `data` are already in state, and a
 * third field kept in sync by hand is one more place to forget.
 */
export function selectIsDirty(state: SystemPromptState): boolean {
  if (!state.data) return false
  const presetId = presetIdOf(state.selected)
  if (presetId !== null) {
    const preset = (state.data.namedPresets ?? []).find((candidate) => candidate.id === presetId)
    if (!preset) return false
    return state.draft !== preset.text || state.nameDraft !== preset.name
  }
  return state.draft !== savedTextForSlot(state.data, state.selected)
}
