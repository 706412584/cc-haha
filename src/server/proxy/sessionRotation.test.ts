import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProviderService } from '../services/providerService.js'
import { traceCaptureService } from '../services/traceCaptureService.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { handleProxyRequest } from './handler.js'
import {
  getEffectiveUpstreamSessionId,
  isRotatableSessionLimitError,
  markUpstreamSessionSuccess,
  recordSessionLimitExceeded,
  resetSessionRotationForTests,
  templateCarriesSessionId,
} from './sessionRotation.js'

describe('upstream session-id rotation state', () => {
  beforeEach(() => resetSessionRotationForTests())
  afterEach(() => resetSessionRotationForTests())

  test('a template without the session placeholder does not opt in', () => {
    expect(templateCarriesSessionId(undefined)).toBe(false)
    expect(templateCarriesSessionId({ 'User-Agent': 'cc-haha/$VERSION' })).toBe(false)
  })

  test('a template with the session placeholder opts in', () => {
    expect(templateCarriesSessionId({ 'x-opencode-session': '$SESSION_ID' })).toBe(true)
  })

  test('returns the inbound id until a rotation is recorded', () => {
    expect(getEffectiveUpstreamSessionId('sess-a')).toBe('sess-a')
    expect(recordSessionLimitExceeded('sess-a', 'sess-a')).toBe('sess-a-r1')
    expect(getEffectiveUpstreamSessionId('sess-a')).toBe('sess-a-r1')
    // An unrelated conversation is untouched.
    expect(getEffectiveUpstreamSessionId('sess-b')).toBe('sess-b')
  })

  test('refusing a rotated id disables rotation for the conversation', () => {
    expect(recordSessionLimitExceeded('sess-a', 'sess-a')).toBe('sess-a-r1')
    // The relay refused the rotated id too: it counts on something else.
    expect(recordSessionLimitExceeded('sess-a', 'sess-a-r1')).toBeNull()
    expect(getEffectiveUpstreamSessionId('sess-a')).toBe('sess-a')
    // Disabled stays disabled, even when attempted with the original id again.
    expect(recordSessionLimitExceeded('sess-a', 'sess-a')).toBeNull()
  })

  test('rotations are bounded per conversation', () => {
    let next = recordSessionLimitExceeded('sess-a', 'sess-a')
    let count = 1
    while (next !== null) {
      // Each rotated id serves successful requests before its counter, too,
      // runs out — that is the path that keeps rotating instead of disabling.
      markUpstreamSessionSuccess('sess-a')
      next = recordSessionLimitExceeded('sess-a', getEffectiveUpstreamSessionId('sess-a'))
      count += 1
    }
    // 25 successful rotations (r1…r25) plus the 26th that returned null.
    expect(count).toBe(26)
    // At the cap the conversation stops rotating: the inbound id passes through.
    expect(getEffectiveUpstreamSessionId('sess-a')).toBe('sess-a')
  })

  test('a rotated id that served successfully rotates onward instead of disabling', () => {
    expect(recordSessionLimitExceeded('sess-a', 'sess-a')).toBe('sess-a-r1')
    markUpstreamSessionSuccess('sess-a')
    expect(recordSessionLimitExceeded('sess-a', 'sess-a-r1')).toBe('sess-a-r2')
    expect(getEffectiveUpstreamSessionId('sess-a')).toBe('sess-a-r2')
  })

  test('an empty session id never rotates', () => {
    expect(recordSessionLimitExceeded('', '')).toBeNull()
  })

  test('recognizes both request-limit and turn-limit refusal codes', () => {
    expect(isRotatableSessionLimitError('{"error":{"code":"session_request_limit_exceeded"}}')).toBe(true)
    expect(isRotatableSessionLimitError('{"error":{"code":"session_turn_limit_exceeded"}}')).toBe(true)
    expect(isRotatableSessionLimitError('{"error":{"message":"Invalid tools array"}}')).toBe(false)
  })
})

/**
 * Relay-side caps (e.g. OpenCode Zen Go's 100-requests-per-conversation limit)
 * used to strand a healthy conversation: every further request, including
 * /compact, was refused with `400 session_request_limit_exceeded` until the
 * user exported the transcript and started over. The proxy now retries the
 * refused request once under a rotated id, because the request body already
 * carries the full history — only the upstream identity changes.
 */
describe('proxy retries a session-limit refusal under a rotated id', () => {
  let fixture: string
  let previous: string | undefined
  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'session-rotation-handler-'))
    previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = fixture
    resetSettingsCache()
    resetSessionRotationForTests()
  })
  afterEach(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    resetSettingsCache()
    resetSessionRotationForTests()
    await rm(fixture, { recursive: true, force: true })
  })

  const LIMIT_BODY = JSON.stringify({
    error: { code: 'session_request_limit_exceeded', message: '当前会话已达到 100 次请求上限，请新开一个会话后继续' },
  })

  async function addRotatingProvider() {
    // opencode-go is the preset whose upstream headers carry `$SESSION_ID`;
    // the anthropic format plus the nested-media opt-out is the smallest way
    // to route a request through the proxy against a mocked upstream.
    return new ProviderService().addProvider({
      presetId: 'opencode-go',
      name: 'Fixture',
      baseUrl: 'https://fixture.invalid',
      apiKey: 'fake-key',
      apiFormat: 'anthropic',
      models: { main: 'fixture-model', haiku: 'fixture-model', sonnet: 'fixture-model', opus: 'fixture-model' },
      supportsNestedToolResultMedia: false,
    })
  }

  function mockSessionLimitFetch(calls: string[], limitResponses: number) {
    return spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const headers = new Headers(init?.headers as HeadersInit)
      calls.push(headers.get('x-opencode-session') ?? '')
      if (calls.length <= limitResponses) {
        return new Response(LIMIT_BODY, { status: 400 })
      }
      // opencode-go's per-model rules make the preset authoritative for the
      // wire format (openai_chat here), so the success response is Chat-style.
      return new Response(JSON.stringify({
        id: 'chatcmpl-fixture',
        object: 'chat.completion',
        created: 0,
        model: 'fixture-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
  }

  async function sendRequest(providerId: string) {
    const request = new Request(`http://localhost/proxy/providers/${providerId}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-claude-code-session-id': 'sess-abc' },
      body: JSON.stringify({ model: 'fixture-model', max_tokens: 1024, messages: [{ role: 'user', content: 'fixture' }] }),
    })
    const response = await handleProxyRequest(request, new URL(request.url))
    return { status: response.status, text: await response.text() }
  }

  test('rotates the session id and the retried request succeeds transparently', async () => {
    const provider = await addRotatingProvider()
    const calls: string[] = []
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const fetchMock = mockSessionLimitFetch(calls, 1)
    try {
      const { status, text } = await sendRequest(provider.id)

      expect(status).toBe(200)
      expect(text).toContain('"text":"ok"')
      // First attempt under the inbound id, retry under the rotated one.
      expect(calls).toEqual(['sess-abc', 'sess-abc-r1'])
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })

  test('the next request of the same conversation keeps the rotated id', async () => {
    const provider = await addRotatingProvider()
    const calls: string[] = []
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const fetchMock = mockSessionLimitFetch(calls, 1)
    try {
      await sendRequest(provider.id)
      await sendRequest(provider.id)

      // The rotation persists across requests: no second refusal needed.
      expect(calls).toEqual(['sess-abc', 'sess-abc-r1', 'sess-abc-r1'])
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })

  test('a relay that refuses the rotated id too is left alone afterwards', async () => {
    const provider = await addRotatingProvider()
    const calls: string[] = []
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    // Every attempt hits the cap: rotation cannot help this relay.
    const fetchMock = mockSessionLimitFetch(calls, Number.POSITIVE_INFINITY)
    try {
      const first = await sendRequest(provider.id)
      expect(first.status).toBe(400)
      expect(first.text).toContain('session_request_limit_exceeded')
      expect(calls).toEqual(['sess-abc', 'sess-abc-r1'])

      // The next request still probes the rotated id once — that refusal is
      // what marks rotation as useless for this relay.
      const second = await sendRequest(provider.id)
      expect(second.status).toBe(400)
      expect(calls).toEqual(['sess-abc', 'sess-abc-r1', 'sess-abc-r1'])

      // From then on the inbound id passes through with no retry paid.
      const third = await sendRequest(provider.id)
      expect(third.status).toBe(400)
      expect(calls).toEqual(['sess-abc', 'sess-abc-r1', 'sess-abc-r1', 'sess-abc'])
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })

  test('a preset without a session placeholder never rotates', async () => {
    const provider = await new ProviderService().addProvider({
      presetId: 'custom',
      name: 'Fixture',
      baseUrl: 'https://fixture.invalid',
      apiKey: 'fake-key',
      apiFormat: 'anthropic',
      models: { main: 'fixture-model', haiku: 'fixture-model', sonnet: 'fixture-model', opus: 'fixture-model' },
      supportsNestedToolResultMedia: false,
    })
    const calls: string[] = []
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const fetchMock = mockSessionLimitFetch(calls, Number.POSITIVE_INFINITY)
    try {
      const { status } = await sendRequest(provider.id)

      // The relay identifies conversations by something the proxy does not
      // control here; rotating nothing and retrying would only double traffic.
      expect(status).toBe(400)
      expect(calls).toEqual([''])
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })

  test('an unrelated 400 from a session-aware relay is passed through untouched', async () => {
    const provider = await addRotatingProvider()
    const calls: string[] = []
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'bad parameter' } }), { status: 400 })
    })
    try {
      const request = new Request(`http://localhost/proxy/providers/${provider.id}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-claude-code-session-id': 'sess-abc' },
        body: JSON.stringify({ model: 'fixture-model', max_tokens: 1024, messages: [{ role: 'user', content: 'fixture' }] }),
      })
      const response = await handleProxyRequest(request, new URL(request.url))
      const text = await response.text()

      expect(response.status).toBe(400)
      expect(text).toContain('bad parameter')
      expect(text).not.toContain('session_request_limit_exceeded')
      expect(calls).toEqual([])
      // No rotation was recorded, so nothing changes for the next request.
      expect(getEffectiveUpstreamSessionId('sess-abc')).toBe('sess-abc')
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })
})

/**
 * 星驰/keyruo cap model replies per conversation (`session_turn_limit_exceeded`)
 * and may key the cap on the Responses `prompt_cache_key` rather than the
 * header template. Rotating both identities lets the same conversation keep
 * going; when the rotated id is refused too, the 400 still reaches the SDK so
 * automatic compaction can take over.
 */
describe('proxy rotates turn-limit refusals and prompt_cache_key together', () => {
  let fixture: string
  let previous: string | undefined
  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'turn-limit-rotation-'))
    previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = fixture
    resetSettingsCache()
    resetSessionRotationForTests()
  })
  afterEach(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    resetSettingsCache()
    resetSessionRotationForTests()
    await rm(fixture, { recursive: true, force: true })
  })

  const TURN_LIMIT_BODY = JSON.stringify({
    error: {
      code: 'session_turn_limit_exceeded',
      message: '当前会话模型已回复 100 轮，达到上限。Codex 请输入 /compact 压缩上下文后继续，或输入 /new 新开会话；其他客户端请新建对话。',
      type: 'invalid_request_error',
    },
  })
  const RESPONSES_OK = {
    id: 'resp_fixture', object: 'response', created_at: 0, model: 'fixture-model', status: 'completed',
    output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok' }] }],
    usage: { input_tokens: 1, output_tokens: 1 },
  }
  const CODEX_HEADERS = [
    'User-Agent: codex_cli_rs/0.180.0 (Windows 11; x86_64) xterm-256color',
    'originator: codex_cli_rs',
    'session-id: $SESSION_ID',
    'thread-id: $SESSION_ID',
    'x-client-request-id: $SESSION_ID',
    'x-codex-window-id: $SESSION_ID:0',
  ].join('\n')

  async function addResponsesProvider() {
    return new ProviderService().addProvider({
      presetId: 'custom',
      name: 'Fixture',
      baseUrl: 'https://fixture.invalid',
      apiKey: 'fake-key',
      apiFormat: 'openai_responses',
      models: { main: 'fixture-model', haiku: 'fixture-model', sonnet: 'fixture-model', opus: 'fixture-model' },
      customHeaders: CODEX_HEADERS,
    })
  }

  async function sendTurnRequest(providerId: string, extraBody: Record<string, unknown> = {}) {
    const request = new Request(`http://localhost/proxy/providers/${providerId}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-claude-code-session-id': 'sess-turn-abc',
        'User-Agent': 'codex_cli_rs/0.180.0 (Windows 11; x86_64) xterm-256color',
        'originator': 'codex_cli_rs',
        'session-id': '$SESSION_ID',
        'thread-id': '$SESSION_ID',
        'x-client-request-id': '$SESSION_ID',
        'x-codex-window-id': '$SESSION_ID:0',
      },
      body: JSON.stringify({
        model: 'fixture-model', max_tokens: 1024, stream: false,
        messages: [{ role: 'user', content: 'fixture' }],
        ...extraBody,
      }),
    })
    const response = await handleProxyRequest(request, new URL(request.url))
    return { status: response.status, text: await response.text() }
  }

  function captureFetch(limits: number) {
    const calls: Array<{ headers: Headers; body: Record<string, unknown> }> = []
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const headers = new Headers(init?.headers as HeadersInit)
      calls.push({ headers, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
      if (calls.length <= limits) {
        return new Response(TURN_LIMIT_BODY, { status: 400, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(RESPONSES_OK), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    return { calls, fetchMock }
  }

  function expectRotatedIdentity(call: { headers: Headers; body: Record<string, unknown> }, id: string) {
    expect(call.headers.get('session-id')).toBe(id)
    expect(call.headers.get('thread-id')).toBe(id)
    expect(call.headers.get('x-client-request-id')).toBe(id)
    expect(call.headers.get('x-codex-window-id')).toBe(`${id}:0`)
    expect(call.body.prompt_cache_key).toBe(id)
  }

  test('rotates the session headers and prompt_cache_key on session_turn_limit_exceeded', async () => {
    const provider = await addResponsesProvider()
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const { calls, fetchMock } = captureFetch(1)
    try {
      const { status } = await sendTurnRequest(provider.id)

      expect(status).toBe(200)
      expect(calls.length).toBe(2)
      expectRotatedIdentity(calls[0]!, 'sess-turn-abc')
      expectRotatedIdentity(calls[1]!, 'sess-turn-abc-r1')
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })

  test('keeps the rotated headers and prompt_cache_key on following requests', async () => {
    const provider = await addResponsesProvider()
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const { calls, fetchMock } = captureFetch(1)
    try {
      await sendTurnRequest(provider.id)
      const second = await sendTurnRequest(provider.id)

      expect(second.status).toBe(200)
      expect(calls.length).toBe(3)
      expectRotatedIdentity(calls[2]!, 'sess-turn-abc-r1')
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })

  test('passes the 400 through when the rotated id is refused too', async () => {
    const provider = await addResponsesProvider()
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const { calls, fetchMock } = captureFetch(Number.POSITIVE_INFINITY)
    try {
      const first = await sendTurnRequest(provider.id)
      expect(first.status).toBe(400)
      expect(first.text).toContain('session_turn_limit_exceeded')
      expect(calls.length).toBe(2)
      expectRotatedIdentity(calls[1]!, 'sess-turn-abc-r1')

      // The rotated id never succeeded, so the next refusal disables rotation
      // and automatic compaction still receives the original 400.
      const second = await sendTurnRequest(provider.id)
      expect(second.status).toBe(400)
      expect(calls.length).toBe(3)
      expectRotatedIdentity(calls[2]!, 'sess-turn-abc-r1')
      expect(getEffectiveUpstreamSessionId('sess-turn-abc')).toBe('sess-turn-abc')
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  })
})
