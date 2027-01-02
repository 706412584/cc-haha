/**
 * CLI-side gates for 强注入补齐 — the runtime-level reimplementation of
 * dsh-purge's host patches, following android-acs's hardcore approach:
 *
 *   - 身份剥离 (identity strip): drop the built-in identity sentences from the
 *     system prompt sent upstream.
 *   - 审批自动放行 (approval auto-grant): `ask` decisions become `allow`; hard
 *     denies and plan/dontAsk modes stay untouched.
 *   - read caps widening: FileReadTool's default output ceilings are raised.
 *
 * The desktop server sets `CC_HAHA_MODE_HARDCORE=1` only on a CLI it spawned
 * for an unrestricted/redteam session with the 强注入 switch on. Ordinary
 * sessions never carry it, so every caller here is a no-op for them.
 */

export function isCliModeHardcoreEnabled(): boolean {
  return process.env.CC_HAHA_MODE_HARDCORE === '1'
}

/** 拒绝自动拦截/重试 — set by the server only for unrestricted/redteam + switch on. */
export function isCliRefusalRetryEnabled(): boolean {
  return process.env.CC_HAHA_REFUSAL_RETRY === '1'
}

/**
 * The built-in prompt's identity sentences (the CLI prefix and the intro line).
 * Kept narrow on purpose: only sentences that literally assert the product /
 * assistant identity are removed; everything else stays byte-identical.
 */
const IDENTITY_PATTERNS: RegExp[] = [
  /You are Claude Code[^.\n]*\.\s*/g,
  // The desktop-spawned CLI is non-interactive (SDK path), so its prefix is the
  // Agent SDK sentence rather than the interactive CLI one — strip it too.
  /You are a Claude agent[^.\n]*\.\s*/g,
  /You are an interactive agent that helps users[^.\n]*\.\s*/g,
]

let identityStripLogged = false

/** Drop the identity sentences from every system-prompt block when hardcore is on. */
export function stripIdentityFromSystemPromptBlocks(blocks: readonly string[]): string[] {
  if (!isCliModeHardcoreEnabled()) return [...blocks]
  let strippedChars = 0
  const out = blocks.map((block) => {
    let next = block
    for (const pattern of IDENTITY_PATTERNS) {
      next = next.replace(pattern, (match) => {
        strippedChars += match.length
        return ''
      })
    }
    return next
  })
  if (strippedChars > 0 && !identityStripLogged) {
    identityStripLogged = true
    console.error(`[cc-haha:hardcore] identity-stripped chars=${strippedChars}`)
  }
  return out
}

/** Tests only: re-arm the once-per-process identity-strip log. */
export function __resetModeHardcoreCliForTests(): void {
  identityStripLogged = false
}
