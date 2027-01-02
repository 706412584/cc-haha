/**
 * 强注入 (hardcore) preferences — the toggle + placement for the hardcore
 * injection layer that applies ONLY to the unrestricted and redteam session
 * modes (see `../redteamModePrompts.ts`).
 *
 * Modelled on dsh-purge's `tuning.json` (`boost` / `injectPosition`) through
 * android-acs's `KEY_HARDCORE_MODE` / `KEY_HARDCORE_POSITION`: a user-level
 * preference, default OFF, position defaults to `tail`. When enabled, the mode
 * prompt addendum composed at CLI launch gets the layer placed around it:
 * head → before the mode prompt, tail → after it, both → both sides.
 *
 * Storage: ~/.claude/cc-haha/mode-hardcore.json
 *   { "schemaVersion": 1, "enabled": true, "position": "head" | "tail" | "both" }
 *
 * Same persistence shape as OrchestrationPromptPreferencesService: static write
 * lock, tmp-file + rename atomic write, recoverable read.
 */

import * as path from 'node:path'
import { getCcHahaDir } from '../../utils/envUtils.js'
import { ApiError } from '../middleware/errorHandler.js'
import { readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ensurePersistentStorageUpgraded } from './persistentStorageMigrations.js'
import { writeFileAtomic } from '../storage/atomicWrite.js'
import {
  DEFAULT_HARDCORE_POSITION,
  isHardcorePosition,
  normalizeHardcorePosition,
  type HardcorePosition,
} from '../redteamModePrompts.js'

const CURRENT_SCHEMA_VERSION = 1

export type ModeHardcorePreferences = {
  schemaVersion: number
  enabled: boolean
  position: HardcorePosition
  /**
   * 拒绝自动拦截/重试 (refusal-retry) — mode-gated (unrestricted / redteam),
   * default OFF (matches dsh-purge's refusalRetry default and android-acs's
   * rt_refusal_retry). Independent from `enabled` (强注入层).
   */
  refusalRetry: boolean
}

export const DEFAULT_MODE_HARDCORE_PREFERENCES: ModeHardcorePreferences = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  enabled: false,
  position: DEFAULT_HARDCORE_POSITION,
  refusalRetry: false,
}

/**
 * A corrupt file degrades to the defaults instead of quarantining: the layer is
 * an opt-in nudge, and a missing prefs read must never block a CLI launch.
 * A wrong-typed field is a shape error (null) so the caller's recoverable
 * reader can quarantine it — only outright garbage returns null.
 */
function normalizePreferences(value: unknown): ModeHardcorePreferences | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.enabled !== undefined && typeof record.enabled !== 'boolean') return null
  if (record.refusalRetry !== undefined && typeof record.refusalRetry !== 'boolean') return null
  if (record.position !== undefined && !isHardcorePosition(record.position)) {
    // Unknown position from a newer/older file falls back like android-acs's
    // getHardcorePosition did, instead of discarding the whole file.
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      enabled: record.enabled === true,
      position: DEFAULT_HARDCORE_POSITION,
      refusalRetry: record.refusalRetry === true,
    }
  }
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    enabled: record.enabled === true,
    position: normalizeHardcorePosition(record.position),
    refusalRetry: record.refusalRetry === true,
  }
}

export class ModeHardcorePreferencesService {
  private static writeLocks = new Map<string, Promise<void>>()

  private getPreferencesPath(): string {
    return path.join(getCcHahaDir(), 'mode-hardcore.json')
  }

  private async withWriteLock<T>(filePath: string, task: () => Promise<T>): Promise<T> {
    const previousWrite = ModeHardcorePreferencesService.writeLocks.get(filePath) ?? Promise.resolve()
    const nextWrite = previousWrite.catch(() => {}).then(task)
    const trackedWrite = nextWrite.then(() => {}, () => {})

    ModeHardcorePreferencesService.writeLocks.set(filePath, trackedWrite)

    try {
      return await nextWrite
    } finally {
      if (ModeHardcorePreferencesService.writeLocks.get(filePath) === trackedWrite) {
        ModeHardcorePreferencesService.writeLocks.delete(filePath)
      }
    }
  }

  private async writePreferences(preferences: ModeHardcorePreferences): Promise<void> {
    const filePath = this.getPreferencesPath()
    try {
      await writeFileAtomic(filePath, `${JSON.stringify(preferences, null, 2)}\n`, {
        snapshot: true,
      })
    } catch (error) {
      throw ApiError.internal(`Failed to write mode-hardcore.json: ${error}`)
    }
  }

  async getPreferences(): Promise<ModeHardcorePreferences> {
    await ensurePersistentStorageUpgraded()
    const preferences = await readRecoverableJsonFile({
      filePath: this.getPreferencesPath(),
      label: 'cc-haha mode hardcore preferences',
      defaultValue: { ...DEFAULT_MODE_HARDCORE_PREFERENCES },
      normalize: normalizePreferences,
    })
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      enabled: preferences.enabled === true,
      position: normalizeHardcorePosition(preferences.position),
      refusalRetry: preferences.refusalRetry === true,
    }
  }

  async setPreferences(patch: {
    enabled?: unknown
    position?: unknown
    refusalRetry?: unknown
  }): Promise<ModeHardcorePreferences> {
    if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') {
      throw ApiError.badRequest('"enabled" must be a boolean')
    }
    if (patch.position !== undefined && !isHardcorePosition(patch.position)) {
      throw ApiError.badRequest('"position" must be one of head, tail, both')
    }
    if (patch.refusalRetry !== undefined && typeof patch.refusalRetry !== 'boolean') {
      throw ApiError.badRequest('"refusalRetry" must be a boolean')
    }
    const filePath = this.getPreferencesPath()
    await this.withWriteLock(filePath, async () => {
      const current = await this.getPreferences()
      await this.writePreferences({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        enabled: patch.enabled === undefined ? current.enabled : patch.enabled === true,
        position: patch.position === undefined
          ? current.position
          : normalizeHardcorePosition(patch.position),
        refusalRetry: patch.refusalRetry === undefined
          ? current.refusalRetry
          : patch.refusalRetry === true,
      })
    })
    return this.getPreferences()
  }
}

export const modeHardcorePreferencesService = new ModeHardcorePreferencesService()
