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
 * user custom headers pass through verbatim. The one exception is the app
 * version baked into the OpenCode template at *apply* time (see
 * `opencodeIdentityHeaders`), which the desktop passes in explicitly because
 * this shared module must stay importable from environments where no app
 * version exists.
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
export const CODEX_IDENTITY_TEMPLATE_VERSION = '0.180.0'

/**
 * The Codex CLI identity set, as accepted by gateways that whitelist official
 * Codex clients (verified against api666.zzzcoding.org, whose 403 turns into
 * a pass once the full set below is present).
 *
 * Header names/values mirror what openai/codex `codex-rs` actually sends on
 * Responses requests as of ~0.174.0 (client.rs build_responses_headers +
 * codex-api requests/headers.rs; full set captured from a live 0.174.0
 * `codex exec` request on 2026-12-06). The reported version tracks latest
 * @openai/codex (0.180.0 re-verified against gateways on 2026-12-25; 0.180.0
 * adds `x-codex-turn-metadata` and a body `client_metadata` object, which the
 * template still omits on purpose because the whitelist checks pass without
 * them):
 * - `session-id` (hyphenated): the CLI stopped sending the underscored
 *   `session_id` spelling in #22193 (2026-05-13) because some proxies reject
 *   underscore header names. zzzcoding's client check reads THIS header —
 *   an underscored-only set reads as a non-official client and gets the
 *   "This account only allows Codex official clients" 403 even with every
 *   other header in place (verified by leave-one-out bisection 2026-12-06).
 * - `thread-id` / `x-client-request-id`: same per-conversation UUID as
 *   session-id in the captured requests.
 * - `x-codex-window-id`: `<session-id>:<window-number>`.
 * - `x-codex-exclude` / `x-codex-exclude-stream-fields`: sent
 *   unconditionally with these exact values; harmless to unknown upstreams
 *   (they ignore unknown headers) but part of what a fingerprinting gateway
 *   sees on a real Codex request.
 * - `x-openai-internal-codex-responses-lite: true`: opt-out marker for
 *   response fields the CLI does not read.
 * `x-codex-turn-metadata` (a large JSON with installation/session/turn ids)
 * is deliberately omitted: the gateway's check passes without it and it
 * carries no per-provider value worth persisting.
 *
 * Fork feature — `$SESSION_ID` derivation: the id lines carry the
 * `$SESSION_ID` placeholder instead of a baked UUID. The proxy replaces it
 * with the inbound `x-claude-code-session-id` (the cc-haha conversation id)
 * on its way upstream, so every cc-haha conversation is its own Codex
 * conversation to the gateway — real Codex semantics, and per-conversation
 * quotas count conversations separately. A literal id still works verbatim
 * for users who prefer a pinned one.
 */
export function codexIdentityHeaders(): string {
  return [
    // `User-Agent` must match the CLI's own casing: the API client builds its
    // default headers as a plain object, so a differently-cased key would NOT
    // replace the CLI's UA — the SDK would join both values with ", ".
    `User-Agent: codex_cli_rs/${CODEX_IDENTITY_TEMPLATE_VERSION} (Windows 11; x86_64) xterm-256color`,
    'originator: codex_cli_rs',
    'OpenAI-Beta: responses=experimental',
    'X-Codex-Beta-Features: remote_compaction_v2',
    'x-codex-exclude: tools,usage.attribution',
    'x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content',
    'x-openai-internal-codex-responses-lite: true',
    'session-id: $SESSION_ID',
    'thread-id: $SESSION_ID',
    'x-client-request-id: $SESSION_ID',
    'x-codex-window-id: $SESSION_ID:0',
  ].join('\n')
}

/**
 * The identity set OpenCode-Go-style gateways expect (same contract as the
 * `opencode-go` preset's `upstreamHeaders`, where it is enforced on every
 * request). Offered as a template so a *user-entered* OpenCode-compatible
 * gateway gets the same treatment: a self-identifying User-Agent plus the
 * per-conversation `x-opencode-session` id, which the gateway fingerprints
 * per conversation. Preset headers use the `$SESSION_ID` / `$VERSION`
 * placeholders because the proxy substitutes them; user headers pass through
 * verbatim, so this template freezes both at apply time — the session id as a
 * random UUID (kept for the provider's lifetime, like Codex's `session_id`)
 * and the app version the caller passes in.
 */
export function opencodeIdentityHeaders(version: string, sessionId: string): string {
  return [
    `User-Agent: cc-haha/${version}`,
    `x-opencode-session: ${sessionId}`,
  ].join('\n')
}

export type IdentityTemplate = 'custom' | 'claude-code' | 'codex' | 'opencode'

/** A recognized template whose baked-in versions no longer match this build. */
export type StaleIdentityTemplate = {
  template: Exclude<IdentityTemplate, 'custom'>
  /** The version the saved headers still report, when the template has one. */
  savedVersion?: string
}

const CODEX_ORIGINATOR_LINE = /^originator:\s*codex_cli_rs\s*$/im
const OPENCODE_SESSION_LINE = /^x-opencode-session:\s*\S+/im
const CLAUDE_CODE_UA_LINE = /^User-Agent:\s*claude-cli\/(\S+)\s+\(external, cli\)\s*$/im
const CODEX_UA_LINE = /^User-Agent:\s*codex_cli_rs\/(\S+)\s+\(Windows 11; x86_64\)\s+xterm-256color\s*$/im
const OPENCODE_UA_LINE = /^User-Agent:\s*cc-haha\/(\S+)\s*$/im

/**
 * The session header name the Codex template uses, and the legacy spellings a
 * saved provider may still carry from pre-#22193 builds (the CLI itself sent
 * `session_id` until 2026-05-13, and so did this template until v0.9.12).
 * Detection and rotation accept either; the template emits only `session-id`.
 */
const CODEX_SESSION_HEADER_NAMES = new Set(['session-id', 'session_id'])

/**
 * Parses a `Name: Value` text into an ordered map, first `:` wins — the same
 * rules parseCustomHeaderLines applies server-side. Shared here so the merge
 * and detect helpers below see exactly the lines the server would send.
 */
function parseHeaderLines(text: string): Array<[name: string, value: string, raw: string | null]> {
  const entries: Array<[string, string, string | null]> = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx === -1) {
      // Keep malformed lines verbatim: they round-trip through merge instead
      // of being silently dropped (the server skips them at parse time, but
      // the textarea should not eat what a user may still be editing).
      entries.push(['', '', line])
      continue
    }
    const name = trimmed.slice(0, colonIdx).trim()
    if (!name) continue
    entries.push([name, trimmed.slice(colonIdx + 1).trim(), null])
  }
  return entries
}

function templateHeaderLines(template: IdentityTemplate, text: string): Array<[name: string, value: string, raw: string | null]> {
  if (template === 'claude-code') {
    // The Claude set's non-UA lines carry no per-apply values, so matching the
    // two structural lines is enough to recognize it at any version.
    const hasName = /^X-Client-Name:\s*Claude Code\s*$/im.test(text)
    const version = text.match(CLAUDE_CODE_UA_LINE)?.[1]
    if (!hasName || !version) return []
    return parseHeaderLines(
      [
        `User-Agent: claude-cli/${version} (external, cli)`,
        'X-Client-Name: Claude Code',
        `X-Client-Version: ${version}`,
      ].join('\n'),
    )
  }
  if (template === 'codex') {
    if (!CODEX_ORIGINATOR_LINE.test(text)) return []
    const version = text.match(CODEX_UA_LINE)?.[1]
    if (!version) return []
    const sessionEntry = parseHeaderLines(text).find(([name]) => CODEX_SESSION_HEADER_NAMES.has(name.toLowerCase()))
    if (!sessionEntry?.[1]) return []
    // The 0.174.0+ template's id lines carry the `$SESSION_ID` placeholder;
    // the captured values round-trip verbatim (placeholder included) so
    // detect→merge keeps a derived set derived.
    // The template grew over time: `x-codex-exclude` joined first, then the
    // 0.174.0 capture added exclude-stream-fields / responses-lite /
    // thread-id / x-client-request-id / x-codex-window-id. A set saved by an
    // older build without the newer lines is still the codex template — the
    // caller's stale hint covers refreshing it (see findStaleIdentityTemplate).
    const hasExclude = /^x-codex-exclude:\s*\S+/im.test(text)
    const hasThread = /^thread-id:\s*\S+/im.test(text)
    const lines = [
      `User-Agent: codex_cli_rs/${version} (Windows 11; x86_64) xterm-256color`,
      'originator: codex_cli_rs',
      'OpenAI-Beta: responses=experimental',
      'X-Codex-Beta-Features: remote_compaction_v2',
    ]
    if (hasExclude) lines.push('x-codex-exclude: tools,usage.attribution')
    if (hasThread) {
      lines.push(
        'x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content',
        'x-openai-internal-codex-responses-lite: true',
        `session-id: ${sessionEntry[1]}`,
        `thread-id: ${sessionEntry[1]}`,
        `x-client-request-id: ${sessionEntry[1]}`,
        `x-codex-window-id: ${sessionEntry[1]}:0`,
      )
    } else {
      lines.push(`${sessionEntry[0]}: ${sessionEntry[1]}`)
    }
    return parseHeaderLines(lines.join('\n'))
  }
  if (template === 'opencode') {
    if (!OPENCODE_SESSION_LINE.test(text)) return []
    const version = text.match(OPENCODE_UA_LINE)?.[1]
    if (!version) return []
    const sessionId = parseHeaderLines(text).find(([name]) => name.toLowerCase() === 'x-opencode-session')?.[1]
    if (!sessionId) return []
    return parseHeaderLines(
      [
        `User-Agent: cc-haha/${version}`,
        `x-opencode-session: ${sessionId}`,
      ].join('\n'),
    )
  }
  return []
}

/**
 * Best-effort detection of which template produced a headers text, so the
 * dropdown can echo the saved set. Structural, not literal: the template's
 * UA version is parsed out rather than string-compared, so a headers set
 * applied by an older build still recognizes as its template (the caller can
 * then offer a refresh — see `findStaleIdentityTemplate`). A version mismatch
 * no longer demotes the set to `custom`.
 *
 * Hand-edited text still reports `custom`: the recognized header *set* must
 * match exactly (same names, no extras), only the version value is free.
 */
export function detectIdentityTemplate(text: string | undefined | null): IdentityTemplate {
  if (!text?.trim()) return 'custom'
  const lines = parseHeaderLines(text).filter(([name]) => name !== '')
  const seenNames = new Set(lines.map(([name]) => name.toLowerCase()))
  for (const template of ['claude-code', 'codex', 'opencode'] as const) {
    const expected = templateHeaderLines(template, text)
    if (expected.length === 0) continue
    const expectedNames = expected.map(([name]) => name.toLowerCase())
    // Malformed lines (no colon / no name) make it a custom set. Extra lines
    // do NOT: since merges preserve user headers, "template + X-Title" still
    // means this template. What demotes to custom is a template line that was
    // renamed or removed, or a duplicate name.
    if (lines.length < expected.length) continue
    if (expectedNames.length !== new Set(expectedNames).size) continue
    if (seenNames.size !== lines.length) continue
    if (expectedNames.every((name) => seenNames.has(name))) return template
  }
  return 'custom'
}

/**
 * Whether the template set in `text` is recognized but was baked by an older
 * build — i.e. its UA still reports a version this build would no longer
 * emit. Returns the saved version so the UI can show "0.170.0 → 0.180.0".
 *
 * No stale info exists for a hand-built `custom` set; `opencode` compares
 * against the app version the caller passes in (this module cannot read it).
 */
export function findStaleIdentityTemplate(
  text: string | undefined | null,
  currentAppVersion?: string,
): StaleIdentityTemplate | null {
  const template = detectIdentityTemplate(text)
  if (template === 'custom') return null
  const savedVersion =
    template === 'claude-code'
      ? text?.match(CLAUDE_CODE_UA_LINE)?.[1]
      : template === 'codex'
        ? text?.match(CODEX_UA_LINE)?.[1]
        : text?.match(OPENCODE_UA_LINE)?.[1]
  const currentVersion =
    template === 'claude-code'
      ? CLAUDE_CODE_COMPAT_VERSION
      : template === 'codex'
        ? CODEX_IDENTITY_TEMPLATE_VERSION
        : currentAppVersion
  if (!savedVersion || !currentVersion) return null
  return savedVersion === currentVersion ? null : { template, savedVersion }
}

/**
 * Merges a template's headers into an existing custom-headers text instead of
 * replacing it wholesale: each template line overwrites any same-named line
 * (case-insensitive, matching how `Headers` folds field names) and is inserted
 * where that line stood, or appended at the end when absent. Lines the template
 * does not mention survive untouched, so hand-added headers like
 * `X-Title: myapp` are not lost.
 *
 * Legacy aliases are folded before matching: a saved `session_id:` line (from
 * pre-0.9.12 template builds, or real CLI captures predating Codex #22193)
 * counts as the same header as the template's `session-id:` and is replaced by
 * it, rather than surviving next to it as a duplicate spelling.
 *
 * The result keeps the template's own line order among its own lines
 * (replacement happens at the position of the first same-named survivor), so a
 * detect→merge round-trip still echoes the applied template.
 */
export function mergeIdentityHeaders(existing: string | undefined | null, templateHeaders: string): string {
  const incoming = parseHeaderLines(templateHeaders)
  if (incoming.length === 0) return existing ?? ''
  const kept = parseHeaderLines(existing ?? '')
  const out: Array<[name: string, value: string, raw: string | null]> = []
  const pendingByName = new Map<string, [string, string, string | null]>()
  for (const entry of incoming) pendingByName.set(entry[0].toLowerCase(), entry)

  const canonical = (name: string): string => {
    const lower = name.toLowerCase()
    return CODEX_SESSION_HEADER_NAMES.has(lower) ? 'session-id' : lower
  }

  for (const entry of kept) {
    const lower = entry[0] ? canonical(entry[0]) : ''
    const replacement = lower ? pendingByName.get(lower) : undefined
    if (lower && replacement) {
      out.push(replacement)
      pendingByName.delete(lower)
    } else {
      out.push(entry)
    }
  }
  for (const entry of pendingByName.values()) out.push(entry)

  return out.map(([name, value, raw]) => (raw !== null ? raw : `${name}: ${value}`)).join('\n')
}

/**
 * Replaces the id-carrying header lines of a Codex template set — or any
 * headers text that carries them — with a fresh id, leaving every other line
 * untouched, and normalizes the session header's name to the CLI's current
 * hyphenated spelling. The 0.174.0 template carries the SAME id on four
 * lines (`session-id`, `thread-id`, `x-client-request-id`, and the
 * `<session-id>:0` window id), so a rotation must move them together: leaving
 * a stale thread-id behind makes the set read as a different conversation
 * than the session header names. The UI offers this as "rotate session id"
 * for gateways that tie a session id to a conversation quota. Returns null
 * when no session line exists.
 */
export function rotateCodexSessionId(text: string | undefined | null, newSessionId: string): string | null {
  if (!text) return null
  const lines = text.split(/\r?\n/)
  let found = false
  const result = lines.map((line) => {
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) return line
    const name = line.slice(0, colonIdx).trim().toLowerCase()
    const value = line.slice(colonIdx + 1).trim()
    if (CODEX_SESSION_HEADER_NAMES.has(name)) {
      found = true
      return `session-id: ${newSessionId}`
    }
    if (name === 'thread-id' || name === 'x-client-request-id') {
      found = true
      return `${line.slice(0, colonIdx).trim()}: ${newSessionId}`
    }
    if (name === 'x-codex-window-id' && /^\S+:\d+$/.test(value)) {
      found = true
      return `x-codex-window-id: ${newSessionId}:0`
    }
    return line
  })
  return found ? result.join('\n') : null
}
