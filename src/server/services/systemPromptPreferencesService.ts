/**
 * Main system-prompt preference — a user-level override for the session's base
 * system prompt (the "You are Claude Code / an interactive agent that helps
 * users…" text plus the behaviour rules that follow it).
 *
 * This is distinct from `orchestrationPromptPreferencesService`: those three
 * prompts are per-mode ADDENDA appended to the default prompt, while this one
 * REPLACES the default prompt wholesale via `--system-prompt-file`.
 *
 * Replacing — rather than appending — is a deliberate, lossy choice: the
 * built-in prompt is assembled at runtime from a dozen sections, several of
 * which depend on the session (working directory, git state, platform, model,
 * memory, skills, language, output style). Setting an override therefore drops
 * every one of them, including the environment block. That is why the settings
 * UI shows a standing warning rather than a soft one.
 *
 * Presets: the editor supports per-mode slots (`unrestricted` / `redteam`) plus
 * a library of user-named presets. Mode slots are owned by their mode: only a
 * session running that mode uses the slot, and only when the slot is non-empty
 * (otherwise the normal `custom` → built-in chain applies, unchanged). Editing
 * either preset never touches `custom`, so normal sessions are unaffected.
 *
 * Storage: ~/.claude/cc-haha/system-prompt.json
 *   { "schemaVersion": 1, "custom"?: string,
 *     "modePresets"?: { "unrestricted"?: string, "redteam"?: string },
 *     "namedPresets"?: [{ "id": string, "name": string, "text": string }] }
 *
 * A present, non-empty `custom` means the user replaced the prompt. A missing
 * key means "use the built-in default".
 *
 * Follows the OrchestrationPromptPreferencesService pattern deliberately: static
 * write lock, tmp-file + rename atomic write, recoverable read (corrupt JSON is
 * quarantined rather than silently reading as "no override").
 */

import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { getCcHahaDir } from '../../utils/envUtils.js'
import { ApiError } from '../middleware/errorHandler.js'
import { readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ensurePersistentStorageUpgraded } from './persistentStorageMigrations.js'
import { writeFileAtomic } from '../storage/atomicWrite.js'

const CURRENT_SCHEMA_VERSION = 1

/**
 * Ceiling for the prompt. The file channel has no argv limit, so this is not
 * about the OS — it is a guard against pasting something so large that it
 * swamps the context window on every turn of every session.
 */
export const MAX_SYSTEM_PROMPT_CHARS = 200_000

/** Named-preset display name ceiling (long enough to describe, short enough to list). */
export const MAX_PRESET_NAME_CHARS = 120

/** The two modes that own a system-prompt slot. */
export const SYSTEM_PROMPT_MODE_PRESETS = ['unrestricted', 'redteam'] as const

export type SystemPromptModePreset = (typeof SYSTEM_PROMPT_MODE_PRESETS)[number]

export function isSystemPromptModePreset(value: unknown): value is SystemPromptModePreset {
  return typeof value === 'string' && (SYSTEM_PROMPT_MODE_PRESETS as readonly string[]).includes(value)
}

export type NamedSystemPromptPreset = {
  id: string
  name: string
  text: string
}

export type SystemPromptPreferences = {
  schemaVersion: number
  custom?: string
  modePresets?: Partial<Record<SystemPromptModePreset, string>>
  namedPresets?: NamedSystemPromptPreset[]
}

export type ResolvedSystemPrompt = {
  /** The user's override, or null when the built-in prompt is in effect. */
  custom: string | null
  isCustom: boolean
}

export type ResolvedSystemPromptSource = 'mode-preset' | 'custom' | 'builtin'

export type ResolvedModeSystemPrompt = ResolvedSystemPrompt & {
  source: ResolvedSystemPromptSource
}

function normalizeNamedPresets(value: unknown): NamedSystemPromptPreset[] | null | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) return null
  const out: NamedSystemPromptPreset[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || record.id.trim().length === 0) return null
    if (typeof record.name !== 'string' || record.name.trim().length === 0) return null
    if (typeof record.text !== 'string') return null
    if (record.text.length > MAX_SYSTEM_PROMPT_CHARS) return null
    if (seen.has(record.id)) return null
    seen.add(record.id)
    out.push({ id: record.id, name: record.name, text: record.text })
  }
  return out
}

function normalizePreferences(value: unknown): SystemPromptPreferences | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const normalized: SystemPromptPreferences = { schemaVersion: CURRENT_SCHEMA_VERSION }
  const entry = record.custom
  if (entry !== undefined && entry !== null) {
    // A non-string override is a shape error, not something to silently drop:
    // falling back to the built-in would hide a corrupted file.
    if (typeof entry !== 'string') return null
    if (entry.trim().length > 0) normalized.custom = entry
  }
  const rawModePresets = record.modePresets
  if (rawModePresets !== undefined && rawModePresets !== null) {
    if (typeof rawModePresets !== 'object' || Array.isArray(rawModePresets)) return null
    const modePresets: Partial<Record<SystemPromptModePreset, string>> = {}
    for (const mode of SYSTEM_PROMPT_MODE_PRESETS) {
      const modeEntry = (rawModePresets as Record<string, unknown>)[mode]
      if (modeEntry === undefined || modeEntry === null) continue
      if (typeof modeEntry !== 'string') return null
      if (modeEntry.trim().length > 0) modePresets[mode] = modeEntry
    }
    if (Object.keys(modePresets).length > 0) normalized.modePresets = modePresets
  }
  const named = normalizeNamedPresets(record.namedPresets)
  if (named === null) return null
  if (named !== undefined) normalized.namedPresets = named
  return normalized
}

export class SystemPromptPreferencesService {
  private static writeLocks = new Map<string, Promise<void>>()

  private getPreferencesPath(): string {
    return path.join(getCcHahaDir(), 'system-prompt.json')
  }

  private async withWriteLock<T>(filePath: string, task: () => Promise<T>): Promise<T> {
    const previousWrite = SystemPromptPreferencesService.writeLocks.get(filePath) ?? Promise.resolve()
    const nextWrite = previousWrite.catch(() => {}).then(task)
    const trackedWrite = nextWrite.then(() => {}, () => {})

    SystemPromptPreferencesService.writeLocks.set(filePath, trackedWrite)

    try {
      return await nextWrite
    } finally {
      if (SystemPromptPreferencesService.writeLocks.get(filePath) === trackedWrite) {
        SystemPromptPreferencesService.writeLocks.delete(filePath)
      }
    }
  }

  private async writePreferences(preferences: SystemPromptPreferences): Promise<void> {
    const filePath = this.getPreferencesPath()
    try {
      await writeFileAtomic(filePath, `${JSON.stringify(preferences, null, 2)}\n`, {
        snapshot: true,
      })
    } catch (error) {
      throw ApiError.internal(`Failed to write system-prompt.json: ${error}`)
    }
  }

  async readPreferences(): Promise<SystemPromptPreferences> {
    await ensurePersistentStorageUpgraded()
    return readRecoverableJsonFile({
      filePath: this.getPreferencesPath(),
      label: 'cc-haha system prompt preferences',
      defaultValue: { schemaVersion: CURRENT_SCHEMA_VERSION },
      normalize: normalizePreferences,
    })
  }

  /**
   * Read-modify-write under the file lock, so the presets added by one
   * operation (e.g. saving a mode slot) are never wiped by another (e.g.
   * saving the normal override).
   */
  private async mutatePreferences(
    update: (current: SystemPromptPreferences) => SystemPromptPreferences,
  ): Promise<SystemPromptPreferences> {
    const filePath = this.getPreferencesPath()
    let next: SystemPromptPreferences = { schemaVersion: CURRENT_SCHEMA_VERSION }
    await this.withWriteLock(filePath, async () => {
      const current = await this.readPreferences()
      next = update(current)
      await this.writePreferences(next)
    })
    return next
  }

  /** Resolve the override to the text the CLI should receive, or null for the built-in. */
  async getResolvedPrompt(): Promise<ResolvedSystemPrompt> {
    const preferences = await this.readPreferences()
    const custom = preferences.custom ?? null
    return { custom, isCustom: custom !== null }
  }

  /**
   * Resolve the system prompt for a session running one of the two modes:
   * the mode's own slot first, then the normal `custom` override, then the
   * built-in prompt. `source` tells the caller which tier won (logged for
   * acceptance).
   */
  async getResolvedPromptForMode(flavor: SystemPromptModePreset): Promise<ResolvedModeSystemPrompt> {
    const preferences = await this.readPreferences()
    const modePrompt = preferences.modePresets?.[flavor]
    if (modePrompt) {
      return { custom: modePrompt, isCustom: true, source: 'mode-preset' }
    }
    const custom = preferences.custom ?? null
    if (custom) return { custom, isCustom: true, source: 'custom' }
    return { custom: null, isCustom: false, source: 'builtin' }
  }

  async setPrompt(text: string): Promise<void> {
    if (typeof text !== 'string') {
      throw ApiError.badRequest('"text" must be a string')
    }
    if (text.length > MAX_SYSTEM_PROMPT_CHARS) {
      throw ApiError.badRequest(
        `Prompt is too long (${text.length} characters). The limit is ${MAX_SYSTEM_PROMPT_CHARS}.`,
      )
    }
    // Whitespace-only is the same intent as "no override"; treat it as a reset
    // so the UI can never persist a state that reads as custom but renders blank.
    if (text.trim().length === 0) {
      await this.clearPrompt()
      return
    }

    await this.mutatePreferences((current) => ({
      ...current,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      custom: text,
    }))
  }

  async clearPrompt(): Promise<void> {
    await this.mutatePreferences((current) => {
      const next: SystemPromptPreferences = {
        ...current,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      }
      delete next.custom
      return next
    })
  }

  /** Save one of the two mode-owned system prompt slots; whitespace-only clears it. */
  async setModePreset(flavor: string, text: string): Promise<void> {
    if (!isSystemPromptModePreset(flavor)) {
      throw ApiError.badRequest('"mode" must be one of unrestricted, redteam')
    }
    if (typeof text !== 'string') {
      throw ApiError.badRequest('"text" must be a string')
    }
    if (text.length > MAX_SYSTEM_PROMPT_CHARS) {
      throw ApiError.badRequest(
        `Prompt is too long (${text.length} characters). The limit is ${MAX_SYSTEM_PROMPT_CHARS}.`,
      )
    }
    if (text.trim().length === 0) {
      await this.clearModePreset(flavor)
      return
    }
    await this.mutatePreferences((current) => ({
      ...current,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      modePresets: { ...(current.modePresets ?? {}), [flavor]: text },
    }))
  }

  async clearModePreset(flavor: SystemPromptModePreset): Promise<void> {
    await this.mutatePreferences((current) => {
      const next: SystemPromptPreferences = {
        ...current,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      }
      if (current.modePresets && flavor in current.modePresets) {
        const modePresets = { ...current.modePresets }
        delete modePresets[flavor]
        if (Object.keys(modePresets).length > 0) next.modePresets = modePresets
        else delete next.modePresets
      }
      return next
    })
  }

  async listNamedPresets(): Promise<NamedSystemPromptPreset[]> {
    const preferences = await this.readPreferences()
    return preferences.namedPresets ?? []
  }

  async createNamedPreset(input: { name?: unknown; text?: unknown }): Promise<NamedSystemPromptPreset> {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (name.length === 0 || name.length > MAX_PRESET_NAME_CHARS) {
      throw ApiError.badRequest(
        `"name" must be 1-${MAX_PRESET_NAME_CHARS} characters`,
      )
    }
    const text = input.text === undefined || input.text === null ? '' : input.text
    if (typeof text !== 'string') {
      throw ApiError.badRequest('"text" must be a string')
    }
    if (text.length > MAX_SYSTEM_PROMPT_CHARS) {
      throw ApiError.badRequest(
        `Prompt is too long (${text.length} characters). The limit is ${MAX_SYSTEM_PROMPT_CHARS}.`,
      )
    }
    const preset: NamedSystemPromptPreset = { id: randomUUID(), name, text }
    await this.mutatePreferences((current) => ({
      ...current,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      namedPresets: [...(current.namedPresets ?? []), preset],
    }))
    return preset
  }

  async updateNamedPreset(
    id: string,
    patch: { name?: unknown; text?: unknown },
  ): Promise<NamedSystemPromptPreset> {
    if (typeof patch.name !== 'undefined') {
      if (typeof patch.name !== 'string') throw ApiError.badRequest('"name" must be a string')
      const trimmed = patch.name.trim()
      if (trimmed.length === 0 || trimmed.length > MAX_PRESET_NAME_CHARS) {
        throw ApiError.badRequest(`"name" must be 1-${MAX_PRESET_NAME_CHARS} characters`)
      }
    }
    if (typeof patch.text !== 'undefined') {
      if (typeof patch.text !== 'string') throw ApiError.badRequest('"text" must be a string')
      if (patch.text.length > MAX_SYSTEM_PROMPT_CHARS) {
        throw ApiError.badRequest(
          `Prompt is too long (${patch.text.length} characters). The limit is ${MAX_SYSTEM_PROMPT_CHARS}.`,
        )
      }
    }
    let updated: NamedSystemPromptPreset | null = null
    await this.mutatePreferences((current) => {
      const list = current.namedPresets ?? []
      const index = list.findIndex((preset) => preset.id === id)
      if (index < 0) return current
      const nextPreset: NamedSystemPromptPreset = {
        ...list[index]!,
        ...(typeof patch.name === 'string' ? { name: patch.name.trim() } : {}),
        ...(typeof patch.text === 'string' ? { text: patch.text } : {}),
      }
      updated = nextPreset
      const namedPresets = [...list]
      namedPresets[index] = nextPreset
      return { ...current, schemaVersion: CURRENT_SCHEMA_VERSION, namedPresets }
    })
    if (updated === null) {
      throw ApiError.notFound(`No named preset with id ${id}`)
    }
    return updated
  }

  async deleteNamedPreset(id: string): Promise<void> {
    let found = false
    await this.mutatePreferences((current) => {
      const list = current.namedPresets ?? []
      const namedPresets = list.filter((preset) => preset.id !== id)
      if (namedPresets.length === list.length) return current
      found = true
      const next: SystemPromptPreferences = {
        ...current,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      }
      if (namedPresets.length > 0) next.namedPresets = namedPresets
      else delete next.namedPresets
      return next
    })
    if (!found) {
      throw ApiError.notFound(`No named preset with id ${id}`)
    }
  }
}

export const systemPromptPreferencesService = new SystemPromptPreferencesService()
