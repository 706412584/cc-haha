import { describe, expect, test } from 'bun:test'

import { CLAUDE_CODE_COMPAT_VERSION } from '../constants/claudeCodeCompatibility.js'
import { OPENAI_CODEX_CLIENT_VERSION } from '../services/openaiAuth/client.js'
import { gt } from '../utils/semver.js'
import {
  CLAUDE_CODE_IDENTITY_HEADERS,
  CODEX_IDENTITY_TEMPLATE_VERSION,
  codexIdentityHeaders,
  detectIdentityTemplate,
  findStaleIdentityTemplate,
  mergeIdentityHeaders,
  opencodeIdentityHeaders,
  rotateCodexSessionId,
} from './clientIdentityTemplates.js'

const HEADER_LINE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+:[^\r\n]*$/
const SESSION_ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'

describe('client identity templates', () => {
  test('emits curl-style Name: Value lines only', () => {
    for (const text of [CLAUDE_CODE_IDENTITY_HEADERS, codexIdentityHeaders(), opencodeIdentityHeaders('0.9.11', SESSION_ID)]) {
      const lines = text.split('\n')
      expect(lines.length).toBeGreaterThan(1)
      for (const line of lines) {
        expect(line).toMatch(HEADER_LINE)
        expect(line.trim()).toBe(line)
        const [name] = line.split(':')
        expect(name).not.toBe('')
      }
    }
  })

  test('the Claude template mirrors the CLI identity the wire sends', () => {
    expect(CLAUDE_CODE_IDENTITY_HEADERS).toContain(
      `User-Agent: claude-cli/${CLAUDE_CODE_COMPAT_VERSION} (external, cli)`,
    )
    expect(CLAUDE_CODE_IDENTITY_HEADERS).toContain(`X-Client-Version: ${CLAUDE_CODE_COMPAT_VERSION}`)
  })

  test('the Codex template version never drops below the pinned floor', () => {
    // Gateways reject stale Codex builds before rejecting unknown ones, so a
    // template below the floor would fail where the official-login path
    // succeeds.
    expect(gt(CODEX_IDENTITY_TEMPLATE_VERSION, OPENAI_CODEX_CLIENT_VERSION)).toBe(true)
  })

  test('carries the whole Codex identity set the gateways check', () => {
    const text = codexIdentityHeaders()
    expect(text).toContain('originator: codex_cli_rs')
    expect(text).toContain('OpenAI-Beta: responses=experimental')
    expect(text).toContain('X-Codex-Beta-Features: remote_compaction_v2')
    expect(text).toContain('x-codex-exclude: tools,usage.attribution')
    // Hyphenated only: the CLI dropped the underscored spelling in #22193
    // because some proxies reject underscore header names.
    expect(text).toContain('session-id: $SESSION_ID')
    expect(text).not.toContain('session_id')
    // Every id-carrying line derives from the same placeholder.
    expect(text).toContain('thread-id: $SESSION_ID')
    expect(text).toContain('x-client-request-id: $SESSION_ID')
    expect(text).toContain('x-codex-window-id: $SESSION_ID:0')
    expect(text).toContain(
      `User-Agent: codex_cli_rs/${CODEX_IDENTITY_TEMPLATE_VERSION} (Windows 11; x86_64) xterm-256color`,
    )
  })

  test('the OpenCode template mirrors the preset upstreamHeaders contract', () => {
    const text = opencodeIdentityHeaders('0.9.11', SESSION_ID)
    expect(text).toContain('User-Agent: cc-haha/0.9.11')
    expect(text).toContain(`x-opencode-session: ${SESSION_ID}`)
  })

  test('detects the template a text came from', () => {
    expect(detectIdentityTemplate(CLAUDE_CODE_IDENTITY_HEADERS)).toBe('claude-code')
    expect(detectIdentityTemplate(codexIdentityHeaders())).toBe('codex')
    expect(detectIdentityTemplate(opencodeIdentityHeaders('0.9.11', 'abc'))).toBe('opencode')
    expect(detectIdentityTemplate('X-Whatever: 1')).toBe('custom')
    expect(detectIdentityTemplate(undefined)).toBe('custom')
    expect(detectIdentityTemplate('')).toBe('custom')
    // Extra user lines survive a merge, so "template + X-Extra" still echoes
    // the template (the dropdown stays on it and the stale check keeps
    // applying). What demotes to custom is removing/renaming a template line.
    expect(detectIdentityTemplate(`${CLAUDE_CODE_IDENTITY_HEADERS}\nX-Extra: 1`)).toBe('claude-code')
    expect(detectIdentityTemplate(`${codexIdentityHeaders()}\nX-Extra: 1`)).toBe('codex')
    // A renamed template header (role tweak) is a custom set too.
    expect(detectIdentityTemplate(CLAUDE_CODE_IDENTITY_HEADERS.replace('X-Client-Name: Claude Code', 'X-Client-Name: My Fork'))).toBe('custom')
    // A removed template line is a custom set.
    expect(detectIdentityTemplate(CLAUDE_CODE_IDENTITY_HEADERS.split('\n').slice(0, 2).join('\n'))).toBe('custom')
  })

  test('detect survives version drift inside the UA line', () => {
    // The version is structural: an older build's baked set still echoes its
    // template instead of silently falling back to "custom".
    const oldClaude = CLAUDE_CODE_IDENTITY_HEADERS.replaceAll(
      CLAUDE_CODE_COMPAT_VERSION,
      '0.0.1-old',
    )
    expect(detectIdentityTemplate(oldClaude)).toBe('claude-code')

    const oldCodex = codexIdentityHeaders().replaceAll(
      CODEX_IDENTITY_TEMPLATE_VERSION,
      '0.0.1-old',
    )
    expect(detectIdentityTemplate(oldCodex)).toBe('codex')

    const oldOpencode = opencodeIdentityHeaders('0.0.1-old', 'abc')
    expect(detectIdentityTemplate(oldOpencode)).toBe('opencode')
  })

  test('findStaleIdentityTemplate flags a drifted version and reports it', () => {
    const oldClaude = CLAUDE_CODE_IDENTITY_HEADERS.replaceAll(
      CLAUDE_CODE_COMPAT_VERSION,
      '0.0.1-old',
    )
    expect(findStaleIdentityTemplate(oldClaude)).toEqual({
      template: 'claude-code',
      savedVersion: '0.0.1-old',
    })

    const oldCodex = codexIdentityHeaders().replaceAll(
      CODEX_IDENTITY_TEMPLATE_VERSION,
      '0.0.1-old',
    )
    expect(findStaleIdentityTemplate(oldCodex)).toEqual({
      template: 'codex',
      savedVersion: '0.0.1-old',
    })

    // OpenCode compares against the caller-supplied app version.
    const saved = opencodeIdentityHeaders('0.9.10', 'abc')
    expect(findStaleIdentityTemplate(saved, '0.9.11')).toEqual({
      template: 'opencode',
      savedVersion: '0.9.10',
    })
    expect(findStaleIdentityTemplate(saved, '0.9.10')).toBeNull()
    expect(findStaleIdentityTemplate(opencodeIdentityHeaders('0.9.10', 'abc'))).toBeNull()

    // Current templates and hand-built sets never report stale.
    expect(findStaleIdentityTemplate(CLAUDE_CODE_IDENTITY_HEADERS)).toBeNull()
    expect(findStaleIdentityTemplate('X-Whatever: 1')).toBeNull()
    expect(findStaleIdentityTemplate(undefined)).toBeNull()
  })

  test('mergeIdentityHeaders keeps unrelated user lines', () => {
    const existing = ['User-Agent: old-agent/1.0', 'X-Title: myapp', 'X-Client-Version: 0.0.1'].join('\n')
    const merged = mergeIdentityHeaders(existing, CLAUDE_CODE_IDENTITY_HEADERS)
    // The template's lines replace same-named ones; X-Title survives.
    expect(merged).toContain('X-Title: myapp')
    expect(merged).toContain(`User-Agent: claude-cli/${CLAUDE_CODE_COMPAT_VERSION} (external, cli)`)
    expect(merged).toContain(`X-Client-Version: ${CLAUDE_CODE_COMPAT_VERSION}`)
    expect(merged).not.toContain('old-agent')
    // A detect→merge round-trip still echoes the template.
    expect(detectIdentityTemplate(merged)).toBe('claude-code')
  })

  test('mergeIdentityHeaders appends when the text is empty or malformed', () => {
    expect(mergeIdentityHeaders('', codexIdentityHeaders())).toBe(codexIdentityHeaders())
    expect(mergeIdentityHeaders(undefined, codexIdentityHeaders())).toBe(codexIdentityHeaders())
    // Malformed lines survive verbatim rather than being silently dropped.
    const merged = mergeIdentityHeaders('not a header line', codexIdentityHeaders())
    expect(merged).toContain('not a header line')
    expect(merged).toContain('session-id: $SESSION_ID')
  })

  test('mergeIdentityHeaders replaces case-insensitively like Headers folding', () => {
    const merged = mergeIdentityHeaders('user-agent: old-agent/1.0', 'User-Agent: new-agent/2.0')
    expect(merged).toBe('User-Agent: new-agent/2.0')
  })

  test('detects pre-0.9.12 codex sets saved with the underscored session header', () => {
    // Saved by builds before this template aligned with Codex #22193: the
    // set carried `session_id:` and no `x-codex-exclude`. It still echoes the
    // codex template (no silent "custom" fallback), and merging the current
    // template over it upgrades both — hyphenated name, exclude header —
    // while dropping the legacy line.
    const legacy = [
      `User-Agent: codex_cli_rs/${CODEX_IDENTITY_TEMPLATE_VERSION} (Windows 11; x86_64) xterm-256color`,
      'originator: codex_cli_rs',
      'OpenAI-Beta: responses=experimental',
      'X-Codex-Beta-Features: remote_compaction_v2',
      'session_id: old-id',
    ].join('\n')
    expect(detectIdentityTemplate(legacy)).toBe('codex')

    const merged = mergeIdentityHeaders(legacy, codexIdentityHeaders())
    expect(merged).toContain('session-id: $SESSION_ID')
    expect(merged).not.toContain('session_id')
    expect(merged).toContain('x-codex-exclude: tools,usage.attribution')
    expect(detectIdentityTemplate(merged)).toBe('codex')

    // Rotation also upgrades the legacy spelling in place.
    const rotated = rotateCodexSessionId(legacy, 'fresh-id')
    expect(rotated).toContain('session-id: fresh-id')
    expect(rotated).not.toContain('session_id')
  })

  test('rotateCodexSessionId swaps every id-carrying line together', () => {
    // On a derived ($SESSION_ID) set, rotation pins a fresh literal id — the
    // escape hatch from per-conversation derivation.
    const text = codexIdentityHeaders()
    const rotated = rotateCodexSessionId(text, 'new-session')
    expect(rotated).toContain('session-id: new-session')
    expect(rotated).toContain('thread-id: new-session')
    expect(rotated).toContain('x-client-request-id: new-session')
    expect(rotated).toContain('x-codex-window-id: new-session:0')
    expect(rotated).not.toContain('$SESSION_ID')
    // Non-id lines are untouched.
    expect(rotated?.split('\n').filter(line => !line.includes('new-session')).join('\n')).toBe(
      text.split('\n').filter(line => !line.includes('$SESSION_ID')).join('\n'),
    )
    // A legacy set rotates its single underscored line and normalizes the name.
    expect(rotateCodexSessionId('session_id: legacy-id', 'new-session')).toBe('session-id: new-session')
    // No session line → null (nothing to rotate).
    expect(rotateCodexSessionId('User-Agent: x', 'new-session')).toBeNull()
    expect(rotateCodexSessionId(undefined, 'new-session')).toBeNull()
  })
})
