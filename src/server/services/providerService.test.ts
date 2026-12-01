/**
 * The "test connection" and "fetch models" probes call the upstream directly
 * instead of going through the proxy. A gateway that gates on the client
 * identity (agentrouter, xingchiapi) therefore needs the provider's own
 * `customHeaders` on the probe too, or the probe reports a false 401 for a
 * provider whose real chat works.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getClaudeCliUserAgent } from '../../utils/userAgent.js'
import { ProviderService } from './providerService.js'

type FetchCall = { url: string; init: RequestInit | undefined }

let tmpDir: string
let originalFetch: typeof globalThis.fetch
let originalConfigDir: string | undefined
let calls: FetchCall[]

/** Answer every probe with 401 so `testProviderConfig` stops after step 1. */
function stubRejectingFetch(): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init })
    return Response.json({ error: { message: 'client rejected' } }, { status: 401 })
  }) as typeof globalThis.fetch
}

const probe = (customHeaders?: string) => ({
  baseUrl: 'https://agentrouter.org/v1',
  apiKey: 'sk-test-key-123456',
  modelId: 'gpt-6.1-sol',
  apiFormat: 'openai_chat' as const,
  ...(customHeaders === undefined ? {} : { customHeaders }),
})

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(tmpdir(), 'provider-service-test-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  originalFetch = globalThis.fetch
  calls = []
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  await rm(tmpDir, { recursive: true, force: true })
})

describe('testProviderConfig custom headers', () => {
  test('sends the provider customHeaders on the direct probe', async () => {
    stubRejectingFetch()

    const result = await new ProviderService().testProviderConfig(
      probe('user-agent: codex_cli_rs/0.20.0 (external; cli)'),
    )

    expect(result.connectivity.success).toBe(false)
    expect(calls.length).toBe(1)
    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('user-agent')).toBe('codex_cli_rs/0.20.0 (external; cli)')
    // The probe credential is written after the declared headers and wins.
    expect(headers.get('authorization')).toBe('Bearer sk-test-key-123456')
  })

  test('falls back to the CLI identity when customHeaders is absent or blank', async () => {
    stubRejectingFetch()

    await new ProviderService().testProviderConfig(probe())
    await new ProviderService().testProviderConfig(probe('   \n  '))

    expect(calls.length).toBe(2)
    for (const call of calls) {
      const headers = new Headers(call.init?.headers)
      expect(headers.get('user-agent')).toBe(getClaudeCliUserAgent())
      expect(headers.get('x-app')).toBe('cli')
    }
  })

  test('the user header wins over a preset-declared one without duplicating it', async () => {
    // opencode-go declares `User-Agent: cc-haha/$VERSION`; a user that needs a
    // different identity must be able to replace it, and only one value may
    // reach the wire (Headers would otherwise join them with a comma).
    stubRejectingFetch()

    await new ProviderService().testProviderConfig({
      ...probe('User-Agent: codex_cli_rs/0.20.0 (external; cli)'),
      presetId: 'opencode-go',
    })

    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('user-agent')).toBe('codex_cli_rs/0.20.0 (external; cli)')
    expect(headers.get('user-agent')).not.toContain(',')
  })

  test('a credential-shaped custom header cannot replace the probe credential', async () => {
    stubRejectingFetch()

    await new ProviderService().testProviderConfig(
      probe('Authorization: Bearer attacker\nx-api-key: attacker'),
    )

    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('authorization')).toBe('Bearer sk-test-key-123456')
    expect(headers.get('x-api-key')).toBeNull()
  })
})

/**
 * The probes go straight to the upstream, so as far as the gateway can tell
 * they are the client. Left without an identity they arrive as `Bun/x.y.z`:
 * xingchiapi answers 403 `client_not_allowed` (and its OpenAI endpoints
 * `仅支持编程客户端使用`) to the probe while chat, which the CLI sends, works.
 * xingchiapi's Claude models go further and check the body: a `claude-cli/`
 * User-Agent alone is still refused (verified 2026-12-01).
 */
describe('testProviderConfig client identity', () => {
  let timeout: ReturnType<typeof spyOn> | undefined

  afterEach(() => { timeout?.mockRestore(); timeout = undefined })

  test('a preset-declared identity still replaces the default one', async () => {
    stubRejectingFetch()

    await new ProviderService().testProviderConfig({ ...probe(), presetId: 'opencode-go' })

    expect(new Headers(calls[0]!.init?.headers).get('user-agent')).toMatch(/^cc-haha\//)
  })

  test('an Anthropic probe names the CLI in its system prompt too', async () => {
    stubRejectingFetch()

    await new ProviderService().testProviderConfig({
      ...probe(), baseUrl: 'https://api.xingchiapi.com', modelId: 'claude-opus-5-5', apiFormat: 'anthropic',
    })

    const body = JSON.parse(calls[0]!.init?.body as string) as { system?: unknown }
    expect(body.system).toEqual([{ type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." }])
  })

  test('gives up after 15 seconds rather than the AI request timeout', async () => {
    // AbortSignal.timeout is real time: fire it at once and let fetch honour it.
    timeout = spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController()
      controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      return controller.signal
    })
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      init?.signal?.throwIfAborted()
      return Response.json({})
    }) as typeof globalThis.fetch

    const result = await new ProviderService().testProviderConfig(probe())

    expect(timeout).toHaveBeenCalledWith(15_000)
    expect(result.connectivity).toMatchObject({ success: false, error: 'Request timed out (15s)' })
  })

  test('the proxy-pipeline step gets the same 15 seconds', async () => {
    timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal)
    let served = 0
    globalThis.fetch = (async () => {
      served += 1
      return served === 1
        ? Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] })
        : Response.json({ error: { message: 'client rejected' } }, { status: 401 })
    }) as typeof globalThis.fetch

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.proxy?.success).toBe(false)
    expect(timeout.mock.calls.map(call => call[0])).toEqual([15_000, 15_000])
  })
})

describe('fetchUpstreamModels client identity', () => {
  test('presents the CLI as the client when the provider declares no headers', async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calls.push({ url, init })
      return Response.json({ data: [] })
    }) as typeof globalThis.fetch

    await new ProviderService().fetchUpstreamModels({ baseUrl: 'https://agentrouter.org', apiKey: 'sk-test-key-123456' })

    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('user-agent')).toBe(getClaudeCliUserAgent())
    expect(headers.get('x-app')).toBe('cli')
  })
})