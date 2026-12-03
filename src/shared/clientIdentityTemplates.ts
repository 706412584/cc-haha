/**
 * Client-identity header templates for the provider edit form.
 *
 * Some gateways only serve requests that identify as a supported programming
 * client (e.g. zzzcoding answers `403 This account only allows Codex official
 * clients` without Codex's `originator` + `x-codex-beta-features` headers).
 * Typing the whole set by hand is error-prone, so the custom-headers editor
 * offers these one-click templates.
 *
 * A template is a *fill-in helper*, not a persisted mode: applying one replaces
 * the headers textarea with its text, and what gets saved is plain
 * `customHeaders`. Values are literals, not preset `$VERSION` placeholders —
 * those are only substituted for a preset's declared `upstreamHeaders`, while
 * user custom headers pass through verbatim.
 *
 * Keep this module dependency-free: the desktop provider form imports it
 * directly (see ProviderSettings.tsx's other cross-tree imports).
 */

import { CLAUDE_CODE_COMPAT_VERSION } from '../constants/claudeCodeCompatibility.js'

/**
 * The identity headers the CLI itself sends with every model request
 * (see getAnthropicClient's defaultHeaders): UA plus the client name/version
 * the gateways read. `x-app` / the session id are transport-internal and are
 * added by the CLI anyway, so they deliberately stay out of the template.
 */
export const CLAUDE_CODE_IDENTITY_HEADERS = [
  `User-Agent: claude-cli/${CLAUDE_CODE_COMPAT_VERSION} (external, cli)`,
  'X-Client-Name: Claude Code',
  `X-Client-Version: ${CLAUDE_CODE_COMPAT_VERSION}`,
].join('\n')

/**
 * Codex CLI version the template reports. Follow @openai/codex releases; it
 * must stay >= OPENAI_CODEX_CLIENT_VERSION (the pinned floor used by the
 * official-login path) — the test module pins that relationship so the two
 * constants cannot drift apart silently.
 */
export const CODEX_IDENTITY_TEMPLATE_VERSION = '0.170.0'

/**
 * The Codex CLI identity set, as accepted by gateways that whitelist official
 * Codex clients (verified against api666.zzzcoding.org, whose 403 turns into
 * a pass once `originator` + `X-Codex-Beta-Features` are present). The session
 * id is per-provider and persisted, not regenerated per request: real Codex
 * keeps one session id per conversation, and the fingerprint check only needs
 * the header to exist.
 */
export function codexIdentityHeaders(sessionId: string): string {
  return [
    // `User-Agent` must match the CLI's own casing: the API client builds its
    // default headers as a plain object, so a differently-cased key would NOT
    // replace the CLI's UA — the SDK would join both values with ", ".
    `User-Agent: codex_cli_rs/${CODEX_IDENTITY_TEMPLATE_VERSION} (Windows 11; x86_64) xterm-256color`,
    'originator: codex_cli_rs',
    'OpenAI-Beta: responses=experimental',
    'X-Codex-Beta-Features: remote_compaction_v2',
    `session_id: ${sessionId}`,
  ].join('\n')
}

export type IdentityTemplate = 'custom' | 'claude-code' | 'codex'

const CODEX_ORIGINATOR_LINE = /^originator:\s*codex_cli_rs\s*$/im

/**
 * Best-effort detection of which template produced a headers text, so the
 * dropdown can echo the saved set. Hand-edited text (including a template
 * with tweaked lines) reports `custom`.
 */
export function detectIdentityTemplate(text: string | undefined | null): IdentityTemplate {
  if (!text?.trim()) return 'custom'
  if (text.trim() === CLAUDE_CODE_IDENTITY_HEADERS.trim()) return 'claude-code'
  if (CODEX_ORIGINATOR_LINE.test(text)) return 'codex'
  return 'custom'
}
