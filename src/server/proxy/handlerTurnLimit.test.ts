import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProviderService } from '../services/providerService.js'
import { traceCaptureService } from '../services/traceCaptureService.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { handleProxyRequest } from './handler.js'

const SIZE_LIMIT_BODY = JSON.stringify({
  error: {
    code: 'session_turn_limit_exceeded',
    message: '当前会话模型已回复 105 轮，达到上限。Codex 请输入 /compact 压缩上下文后继续，或输入 /new 新开会话；其他客户端请新建对话。This conversation has reached 105 model turns. Run /compact to continue with a summarized context, or /new to start a new session.',
    type: 'invalid_request_error',
  },
})

const USER_TURN_LIMIT_BODY = JSON.stringify({
  error: {
    code: 'session_turn_limit_exceeded',
    message: '当前会话已满 20 轮对话，请新开一个会话继续。',
    type: 'invalid_request_error',
  },
})

function user(text: string) {
  return { role: 'user', content: text }
}

function toolUse(id: string) {
  return { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo' } }] }
}

function toolResult(id: string, text: string) {
  return { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }
}

function longHistory(turns: number): unknown[] {
  const messages: unknown[] = [user('TASK')]
  for (let index = 0; index < turns; index += 1) {
    messages.push(toolUse(`tool-${index}`))
    messages.push(toolResult(`tool-${index}`, 'x'.repeat(4096)))
  }
  return messages
}

describe('proxy leaves turn-limit refusals to automatic compaction', () => {
  let fixture: string
  let previous: string | undefined
  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'turn-limit-handler-'))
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

  async function runProxy(messages: unknown[], upstreamResponses: Array<() => Response>) {
    const provider = await new ProviderService().addProvider({
      presetId: 'custom',
      name: 'Fixture',
      baseUrl: 'https://fixture.invalid',
      apiKey: 'fake-key',
      apiFormat: 'openai_responses',
      models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' },
    })
    const callMock = spyOn(traceCaptureService, 'recordCall').mockResolvedValue(null)
    const eventMock = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    const bodies: string[] = []
    let index = 0
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(String(init?.body ?? ''))
      const make = upstreamResponses[Math.min(index, upstreamResponses.length - 1)]
      index += 1
      return make()
    })
    try {
      const request = new Request(`http://localhost/proxy/providers/${provider.id}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-claude-code-session-id': 'turn-limit-fixture',
        },
        body: JSON.stringify({ model: 'fixture', max_tokens: 1024, messages, stream: false }),
      })
      const response = await handleProxyRequest(request, new URL(request.url))
      return { status: response.status, bodies, text: await response.text() }
    } finally {
      fetchMock.mockRestore()
      callMock.mockRestore()
      eventMock.mockRestore()
    }
  }

  const limitResponse = (body = SIZE_LIMIT_BODY) => new Response(body, {
    status: 400,
    headers: { 'Content-Type': 'application/json' },
  })

  test('passes a size-worded turn-limit 400 through without trimming or retrying', async () => {
    const { status, bodies, text } = await runProxy(longHistory(200), [() => limitResponse()])

    expect(status).toBe(400)
    expect(text).toContain('session_turn_limit_exceeded')
    // The error reaches the SDK so conversationService can auto-compact;
    // the old path retried once with a trimmed history here.
    expect(bodies.length).toBe(1)
    const input = (JSON.parse(bodies[0]) as { input: unknown[] }).input
    expect(input.length).toBeGreaterThan(200)
    expect(JSON.stringify(input)).toContain('tool-199')
  })

  test('passes a user-turn-worded turn-limit 400 through untouched', async () => {
    const { status, bodies, text } = await runProxy(longHistory(25), [() => limitResponse(USER_TURN_LIMIT_BODY)])

    expect(status).toBe(400)
    expect(text).toContain('session_turn_limit_exceeded')
    expect(bodies.length).toBe(1)
  })

  test('still passes unrelated 400s through without a retry', async () => {
    const { status, bodies } = await runProxy(longHistory(200), [
      () => new Response(JSON.stringify({ error: { message: 'Invalid tools array' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    ])

    expect(status).toBe(400)
    expect(bodies.length).toBe(1)
  })
})
