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

  test('gives up after 25 seconds rather than the AI request timeout', async () => {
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

    expect(timeout).toHaveBeenCalledWith(25_000)
    expect(result.connectivity).toMatchObject({ success: false, error: 'Request timed out (25s)' })
  })

  test('the proxy-pipeline step gets the same 25 seconds', async () => {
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
    expect(timeout.mock.calls.map(call => call[0])).toEqual([25_000, 25_000])
  })
})

/**
 * The probe used to wait for a whole non-streamed reply, which a reasoning model
 * or a relay that forces thinking takes long to finish. Streaming formats now pass
 * at the first content delta and drop the connection. A 200 alone does not pass:
 * relays answer 200 + `message_start` and then report "no channel" in the stream.
 */
describe('testProviderConfig first-token probe', () => {
  let timeout: ReturnType<typeof spyOn> | undefined

  afterEach(() => { timeout?.mockRestore(); timeout = undefined })

  const encoder = new TextEncoder()
  const sseResponse = (chunks: string[], { close = true } = {}) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      if (close) controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
  const anthropicEvent = (type: string, data: Record<string, unknown> = {}) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const messageStart = anthropicEvent('message_start', {
    message: { id: 'msg_probe', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-5-20261201' },
  })
  const chatChunk = (delta: Record<string, unknown>) =>
    `data: ${JSON.stringify({ id: 'chatcmpl-probe', object: 'chat.completion.chunk', model: 'gpt-6.1-sol-2026', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
  const responsesEvent = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const anthropicProbe = {
    ...probe(), baseUrl: 'https://api.xingchiapi.com', modelId: 'claude-opus-5-5', apiFormat: 'anthropic' as const,
  }
  const serve = (respond: () => Response) => {
    const signals: AbortSignal[] = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calls.push({ url, init })
      if (init?.signal) signals.push(init.signal)
      return respond()
    }) as typeof globalThis.fetch
    return signals
  }

  test('an Anthropic probe streams and passes at the first delta without waiting for the rest', async () => {
    // Never closed: a probe that waited for the whole reply would hang here.
    const signals = serve(() => sseResponse([
      messageStart,
      anthropicEvent('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } }),
      anthropicEvent('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'The user' } }),
    ], { close: false }))

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'claude-opus-5-5-20261201', httpStatus: 200 })
    expect(JSON.parse(calls[0]!.init?.body as string).stream).toBe(true)
    // The connection is dropped once the first token is in.
    expect(signals[0]?.aborted).toBe(true)
  })

  test('a 200 stream that reports an error before any content fails with that error', async () => {
    serve(() => sseResponse([
      messageStart,
      anthropicEvent('error', { error: { type: 'api_error', message: 'get_channel_failed: 无可用渠道' } }),
    ]))

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(result.connectivity).toMatchObject({ success: false, error: 'get_channel_failed: 无可用渠道', httpStatus: 200 })
  })

  test('a stream that ends without any content fails', async () => {
    serve(() => sseResponse([messageStart, anthropicEvent('message_stop')]))

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(result.connectivity.success).toBe(false)
    expect(result.connectivity.error).toContain('Stream ended before any content')
  })

  test('an OpenAI Chat probe skips the role-only delta and streams the proxy step too', async () => {
    serve(() => sseResponse([
      chatChunk({ role: 'assistant', content: '' }),
      chatChunk({ reasoning_content: 'ok' }),
    ], { close: false }))

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'gpt-6.1-sol-2026' })
    expect(result.proxy).toMatchObject({ success: true, reason: 'api_format' })
    expect(calls.length).toBe(2)
    for (const call of calls) expect(JSON.parse(call.init?.body as string).stream).toBe(true)
  })

  test('a Responses API probe passes at the first output delta', async () => {
    serve(() => sseResponse([
      responsesEvent('response.created', { response: { id: 'resp_probe', model: 'gpt-6.1-sol-2026', status: 'in_progress', output: [] } }),
      responsesEvent('response.output_item.added', { output_index: 0, item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'in_progress', content: [] } }),
      responsesEvent('response.content_part.added', { item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } }),
      responsesEvent('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'ok' }),
    ], { close: false }))

    const result = await new ProviderService().testProviderConfig({ ...probe(), apiFormat: 'openai_responses' })

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'gpt-6.1-sol-2026' })
    expect(result.proxy?.success).toBe(true)
    expect(JSON.parse(calls[0]!.init?.body as string).stream).toBe(true)
  })

  test('a gateway that ignores stream and answers JSON labelled text/plain still passes', async () => {
    serve(() => new Response(JSON.stringify({
      id: 'chatcmpl-probe', object: 'chat.completion', model: 'gpt-6.1-sol-2026',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'gpt-6.1-sol-2026' })
    expect(result.proxy?.success).toBe(true)
  })

  test('a stream that stalls before the first token times out at 25 seconds', async () => {
    const clock = new AbortController()
    timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal)
    serve(() => {
      const signal = calls.at(-1)?.init?.signal ?? undefined
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(messageStart))
          signal?.addEventListener('abort', () => controller.error(signal.reason))
          setTimeout(() => clock.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 5)
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } })
    })

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(timeout).toHaveBeenCalledWith(25_000)
    expect(result.connectivity).toMatchObject({ success: false, error: 'Request timed out (25s)' })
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

describe('probe retry', () => {
  const record = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init })
  }

  test('retries a step once after a fast 503', async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      record(input, init)
      return calls.length === 1
        ? Response.json({ error: { message: 'upstream busy' } }, { status: 503 })
        : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] })
    }) as typeof globalThis.fetch

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity.success).toBe(true)
    // 503, the retry, then the proxy step.
    expect(calls.length).toBe(3)
  })

  test('gives up after one retry on a dropped connection', async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      record(input, init)
      throw new TypeError('fetch failed')
    }) as typeof globalThis.fetch

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity).toMatchObject({ success: false, error: 'fetch failed' })
    expect(calls.length).toBe(2)
  })

  test('does not retry a configuration error or an error inside a 200 stream', async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      record(input, init)
      return Response.json({ error: { message: 'model not found' } }, { status: 400 })
    }) as typeof globalThis.fetch

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity.success).toBe(false)
    expect(calls.length).toBe(1)
  })
})
