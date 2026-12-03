import { describe, expect, test } from 'bun:test'

import { CLAUDE_CODE_COMPAT_VERSION } from '../constants/claudeCodeCompatibility.js'
import { OPENAI_CODEX_CLIENT_VERSION } from '../services/openaiAuth/client.js'
import { gt } from '../utils/semver.js'
import {
  CLAUDE_CODE_IDENTITY_HEADERS,
  CODEX_IDENTITY_TEMPLATE_VERSION,
  codexIdentityHeaders,
  detectIdentityTemplate,
} from './clientIdentityTemplates.js'

const HEADER_LINE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+:[^\r\n]*$/

describe('client identity templates', () => {
  test('emits curl-style Name: Value lines only', () => {
    for (const text of [CLAUDE_CODE_IDENTITY_HEADERS, codexIdentityHeaders('0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')]) {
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
    const text = codexIdentityHeaders('0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')
    expect(text).toContain('originator: codex_cli_rs')
    expect(text).toContain('OpenAI-Beta: responses=experimental')
    expect(text).toContain('X-Codex-Beta-Features: remote_compaction_v2')
    expect(text).toContain('session_id: 0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')
    expect(text).toContain(
      `User-Agent: codex_cli_rs/${CODEX_IDENTITY_TEMPLATE_VERSION} (Windows 11; x86_64) xterm-256color`,
    )
  })

  test('detects the template a text came from', () => {
    expect(detectIdentityTemplate(CLAUDE_CODE_IDENTITY_HEADERS)).toBe('claude-code')
    expect(detectIdentityTemplate(codexIdentityHeaders('abc'))).toBe('codex')
    expect(detectIdentityTemplate('X-Whatever: 1')).toBe('custom')
    expect(detectIdentityTemplate(undefined)).toBe('custom')
    expect(detectIdentityTemplate('')).toBe('custom')
    // A hand-edit of the Claude set (extra header) is no longer that template.
    expect(detectIdentityTemplate(`${CLAUDE_CODE_IDENTITY_HEADERS}\nX-Extra: 1`)).toBe('custom')
  })
})
