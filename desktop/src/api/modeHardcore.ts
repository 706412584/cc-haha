import { api } from './client'

/** Where the 强注入 layer sits relative to the mode prompt. */
export type HardcorePosition = 'head' | 'tail' | 'both'

/**
 * 强注入 preference — a user-level toggle + placement that only applies to
 * unrestricted / redteam sessions. Mirrors dsh-purge's tuning (`boost` /
 * `injectPosition`) through android-acs's hardcore switch.
 */
export type ModeHardcorePreferences = {
  enabled: boolean
  position: HardcorePosition
  /** 拒绝自动拦截/重试 (refusal-retry) — mode-gated, default off. */
  refusalRetry: boolean
}

export const modeHardcoreApi = {
  get() {
    return api.get<ModeHardcorePreferences>('/api/mode-hardcore')
  },

  save(patch: Partial<ModeHardcorePreferences>) {
    return api.put<ModeHardcorePreferences & { ok: true }>('/api/mode-hardcore', patch)
  },
}
