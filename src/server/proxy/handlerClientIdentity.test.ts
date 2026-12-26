import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLAUDE_CODE_SYSPROMPT_PREFIX } from '../../constants/claudeCodeCompatibility.js'
import { ProviderService } from '../services/providerService.js'
import { traceCaptureService } from '../services/traceCaptureService.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { handleProxyRequest } from './handler.js'

/**
 * Fork feature: Codex-whitelisting gateways (xingchiapi, keyruo, …) check the
 * request body for Claude Code's system-prompt identity sentence and answer
 * 403 client_not_allowed. The proxy drops that sentence only when the outgoing
 * headers declare the Codex CLI identity — providers without Codex headers
 * keep the system prompt as sent.
 */
function upstreamBody(apiFormat: 'openai_chat' | 'openai_responses') {
  if (apiFormat === 'openai_chat') return {
    id: 'chatcmpl-fixture', object: 'chat.completion', created: 0, model: 'fixture',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }
  return {
    id: 'resp_fixture', object: 'response', created_at: 0, model: 'fixture', status: 'completed',
    output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok' }] }],
    usage: { input_tokens: 1, output_tokens: 1 },
  }
}

const CODEX_HEADERS = {
  'User-Agent': 'codex_cli_rs/0.180.0 (Windows 11; x86_64) xterm-256color',
  originator: 'codex_cli_rs',
}

describe('proxy drops the Claude Code identity sentence only for Codex-identity providers', () => {
  let fixture: string
  let previous: string | undefined
  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'codex-identity-handler-'))
    previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = fixture
    resetSettingsCache()
  })
  afterEach(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    resetSettingsCache()
    await rm(fixture, { recursive: true, force: true })
  })

  async function captureUpstreamBody(
    inboundHeaders: Record<string, string>,
    apiFormat: 'openai_chat' | 'openai_responses',
  ) {
    const provider = await new ProviderService().addProvider({
      presetId: 'custom',
      name: 'Fixture',
      baseUrl: 'https://fixture.invalid',
      apiKey: 'fake-key',
      apiFormat,
      models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' },
      supportsNestedToolResultMedia: false,
    })
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    let upstreamRequest: Record<string, any> | undefined
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      upstreamRequest = JSON.parse(String(init?.body))
      return new Response(JSON.stringify(upstreamBody(apiFormat)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    try {
      const request = new Request(`http://localhost/proxy/providers/${provider.id}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
          ...inboundHeaders,
        },
        body: JSON.stringify({
          model: 'fixture',
          max_tokens: 1024,
          system: [
            { type: 'text', text: CLAUDE_CODE_SYSPROMPT_PREFIX },
            { type: 'text', text: 'You are an interactive agent.' },
          ],
          messages: [{ role: 'user', content: 'fixture' }],
        }),
      })
      const response = await handleProxyRequest(request, new URL(request.url))
      expect(response.status).toBe(200)
      return upstreamRequest
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  }

  test('responses: Codex headers drop the identity sentence from instructions', async () => {
    const upstream = await captureUpstreamBody(CODEX_HEADERS, 'openai_responses')
    expect(upstream?.instructions).toBe('You are an interactive agent.')
  })

  test('responses: without Codex headers the identity sentence stays', async () => {
    const upstream = await captureUpstreamBody(
      { 'User-Agent': 'claude-cli/2.1.288 (external, cli)' },
      'openai_responses',
    )
    expect(upstream?.instructions).toBe(
      `${CLAUDE_CODE_SYSPROMPT_PREFIX}\nYou are an interactive agent.`,
    )
  })

  test('chat: Codex headers drop the identity sentence from the system message', async () => {
    const upstream = await captureUpstreamBody(CODEX_HEADERS, 'openai_chat')
    expect(upstream?.messages?.[0]).toEqual({
      role: 'system',
      content: 'You are an interactive agent.',
    })
  })

  test('chat: without Codex headers the identity sentence stays', async () => {
    const upstream = await captureUpstreamBody(
      { 'User-Agent': 'claude-cli/2.1.288 (external, cli)' },
      'openai_chat',
    )
    expect(upstream?.messages?.[0]).toEqual({
      role: 'system',
      content: `${CLAUDE_CODE_SYSPROMPT_PREFIX}\nYou are an interactive agent.`,
    })
  })

  test('a codex User-Agent alone is enough', async () => {
    const upstream = await captureUpstreamBody(
      { 'User-Agent': 'codex_cli_rs/0.180.0 (Windows 11; x86_64) xterm-256color' },
      'openai_responses',
    )
    expect(upstream?.instructions).toBe('You are an interactive agent.')
  })

  test('the originator header alone is enough', async () => {
    const upstream = await captureUpstreamBody(
      {
        'User-Agent': 'claude-cli/2.1.288 (external, cli)',
        originator: 'codex_cli_rs',
      },
      'openai_responses',
    )
    expect(upstream?.instructions).toBe('You are an interactive agent.')
  })
})
