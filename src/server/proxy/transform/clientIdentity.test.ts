import { describe, expect, test } from 'bun:test'
import {
  CLAUDE_AGENT_SDK_CLAUDE_CODE_PRESET_PREFIX,
  CLAUDE_AGENT_SDK_SYSPROMPT_PREFIX,
  CLAUDE_CODE_SYSPROMPT_PREFIX,
} from '../../../constants/claudeCodeCompatibility.js'
import { anthropicToOpenaiChat } from './anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from './anthropicToOpenaiResponses.js'
import { hasCodexClientIdentity, stripClaudeCodeIdentityPrefix } from './clientIdentity.js'
import type { AnthropicRequest } from './types.js'

const BILLING_HEADER = 'x-anthropic-billing-header: cc_version=2.1.321.abc; cc_entrypoint=cli; cch=00000;'

describe('hasCodexClientIdentity', () => {
  test('recognizes the Codex identity template headers', () => {
    expect(hasCodexClientIdentity({
      'User-Agent': 'codex_cli_rs/0.180.0 (Windows 11; x86_64) xterm-256color',
      originator: 'codex_cli_rs',
    })).toBe(true)
  })

  test('matches header names case-insensitively', () => {
    expect(hasCodexClientIdentity({ originator: 'CODEX_CLI_RS' })).toBe(true)
    expect(hasCodexClientIdentity({ 'user-agent': 'codex_cli_rs/0.20.0 (external; cli)' })).toBe(true)
  })

  test('recognizes a codex User-Agent joined with the CLI default', () => {
    expect(hasCodexClientIdentity({
      'user-agent': 'claude-cli/2.1.288 (external, cli), codex_cli_rs/0.20.0 (external; cli)',
    })).toBe(true)
  })

  test('leaves Claude Code and unrelated identities alone', () => {
    expect(hasCodexClientIdentity({
      'User-Agent': 'claude-cli/2.1.288 (external, cli)',
      'X-Client-Name': 'Claude Code',
    })).toBe(false)
    expect(hasCodexClientIdentity({ originator: 'claude_cli' })).toBe(false)
    expect(hasCodexClientIdentity({})).toBe(false)
  })
})

describe('stripClaudeCodeIdentityPrefix', () => {
  test('drops each CLI identity block exactly', () => {
    expect(stripClaudeCodeIdentityPrefix(CLAUDE_CODE_SYSPROMPT_PREFIX)).toBe('')
    expect(stripClaudeCodeIdentityPrefix(CLAUDE_AGENT_SDK_CLAUDE_CODE_PRESET_PREFIX)).toBe('')
    expect(stripClaudeCodeIdentityPrefix(CLAUDE_AGENT_SDK_SYSPROMPT_PREFIX)).toBe('')
  })

  test('keeps following prompt text when the identity shares a block', () => {
    expect(stripClaudeCodeIdentityPrefix(`${CLAUDE_AGENT_SDK_SYSPROMPT_PREFIX}\n\n\nYou are an interactive agent.`))
      .toBe('You are an interactive agent.')
  })

  test('leaves unrelated or partial phrases alone', () => {
    expect(stripClaudeCodeIdentityPrefix('You are helpful')).toBe('You are helpful')
    expect(stripClaudeCodeIdentityPrefix('Intro. You are Claude Code, Anthropic\'s official CLI for Claude.'))
      .toBe('Intro. You are Claude Code, Anthropic\'s official CLI for Claude.')
  })
})

describe('OpenAI transforms drop the Claude Code identity prefix only when gated on', () => {
  const base: Omit<AnthropicRequest, 'system'> = {
    model: 'gpt-6.3-astra',
    max_tokens: 64,
    messages: [{ role: 'user', content: 'hi' }],
  }
  const gated = { stripClaudeCodeIdentity: true }

  test('responses: billing header, identity and rest blocks -> only rest remains', () => {
    const result = anthropicToOpenaiResponses({
      ...base,
      system: [
        { type: 'text', text: BILLING_HEADER },
        { type: 'text', text: CLAUDE_AGENT_SDK_SYSPROMPT_PREFIX },
        { type: 'text', text: 'You are an interactive agent.' },
      ],
    }, gated)
    expect(result.instructions).toBe('You are an interactive agent.')
  })

  test('responses: string system also drops identity and billing header', () => {
    const result = anthropicToOpenaiResponses({
      ...base,
      system: `${BILLING_HEADER}\n${CLAUDE_CODE_SYSPROMPT_PREFIX}\n\nYou are an interactive agent.`,
    }, gated)
    expect(result.instructions).toBe('You are an interactive agent.')
  })

  test('responses: omits instructions when only the identity block is present', () => {
    const result = anthropicToOpenaiResponses({
      ...base,
      system: [{ type: 'text', text: CLAUDE_CODE_SYSPROMPT_PREFIX }],
    }, gated)
    expect(result.instructions).toBeUndefined()
  })

  test('chat: system message keeps the prompt but not the identity prefix', () => {
    const result = anthropicToOpenaiChat({
      ...base,
      system: [
        { type: 'text', text: BILLING_HEADER },
        { type: 'text', text: CLAUDE_CODE_SYSPROMPT_PREFIX },
        { type: 'text', text: 'You are an interactive agent.' },
      ],
    }, gated)
    expect(result.messages[0]).toEqual({ role: 'system', content: 'You are an interactive agent.' })
  })

  test('without the gate the identity sentence stays (billing header still dropped)', () => {
    const result = anthropicToOpenaiResponses({
      ...base,
      system: [
        { type: 'text', text: BILLING_HEADER },
        { type: 'text', text: CLAUDE_CODE_SYSPROMPT_PREFIX },
        { type: 'text', text: 'You are an interactive agent.' },
      ],
    })
    expect(result.instructions).toBe(`${CLAUDE_CODE_SYSPROMPT_PREFIX}\nYou are an interactive agent.`)

    const chat = anthropicToOpenaiChat({
      ...base,
      system: [
        { type: 'text', text: BILLING_HEADER },
        { type: 'text', text: CLAUDE_CODE_SYSPROMPT_PREFIX },
        { type: 'text', text: 'You are an interactive agent.' },
      ],
    })
    expect(chat.messages[0]).toEqual({
      role: 'system',
      content: `${CLAUDE_CODE_SYSPROMPT_PREFIX}\nYou are an interactive agent.`,
    })
  })

  test('message content that mentions the phrase is untouched', () => {
    const result = anthropicToOpenaiResponses({
      ...base,
      messages: [{ role: 'user', content: `Echo: ${CLAUDE_CODE_SYSPROMPT_PREFIX}` }],
      system: 'You are an interactive agent.',
    }, gated)
    expect(JSON.stringify(result.input)).toContain(CLAUDE_CODE_SYSPROMPT_PREFIX)
  })
})
