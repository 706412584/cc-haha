import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { ConversationService } from './conversationService.js'
import { ProviderService } from './providerService.js'

const originalEnv = { ...process.env }
let sandbox: string

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'auto-compact-turn-limit-'))
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, createSandboxedTestEnvironment(sandbox, {}, originalEnv))
})

afterEach(async () => {
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  await rm(sandbox, { recursive: true, force: true })
  mock.restore()
})

const TURN_LIMIT_ERROR_TEXT =
  'API Error: 400 Upstream returned HTTP 400: {"error":{"code":"session_turn_limit_exceeded","message":"当前会话模型已回复 105 轮，达到上限。"}}'

async function fixture(options: { autoCompactOnTurnLimit?: boolean } = {}) {
  const providers = new ProviderService()
  const provider = await providers.addProvider({
    presetId: 'custom', name: 'Turn limit fixture', baseUrl: 'https://fixture.invalid/anthropic',
    apiKey: 'fixture-key', apiFormat: 'anthropic', authStrategy: 'api_key',
    models: { main: 'fixture', haiku: 'fixture', sonnet: 'fixture', opus: 'fixture' },
    ...(options.autoCompactOnTurnLimit !== undefined && { autoCompactOnTurnLimit: options.autoCompactOnTurnLimit }),
  })
  const service = new ConversationService()
  const sent: Array<{ type: string; message?: unknown }> = []
  const session = {
    providerId: provider.id,
    providerAuth: { baseUrl: provider.baseUrl, apiKey: provider.apiKey, authToken: '' },
    providerCustomHeaders: '',
    sdkSocket: { send(line: string) { sent.push(JSON.parse(line)) } },
    pendingOutbound: [],
    pendingPermissionRequests: new Map(),
    outputCallbacks: [],
    sdkMessages: [],
    sdkMessageBytes: 0,
    seenSdkMessageUuids: new Set<string>(),
    proc: { exitCode: null },
  }
  ;(service as any).sessions.set('running', session)
  const forwarded: any[] = []
  service.onOutput('running', message => { forwarded.push(message) })
  return { providers, provider, service, session, sent, forwarded }
}

function emitApiErrorAssistant(service: ConversationService, text: string, businessErrorCode?: string) {
  // The shape a real 星驰 transcript shows: an assistant message flagged
  // isApiErrorMessage carries the relay's 400 body in its text block.
  service.handleSdkPayload('running', JSON.stringify({
    type: 'assistant',
    isApiErrorMessage: true,
    ...(businessErrorCode ? { businessErrorCode } : {}),
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  }))
}

function emitErrorResult(service: ConversationService, text: string) {
  service.handleSdkPayload('running', JSON.stringify({
    type: 'result',
    is_error: true,
    result: text,
  }))
}

async function waitForAutoCompact(sent: Array<{ type: string; message?: unknown }>) {
  for (let i = 0; i < 100; i += 1) {
    if (sent.some(entry => entry.type === 'user')) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function userText(entry: { message?: unknown }): string {
  const content = (entry.message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block => block && typeof block === 'object' && (block as { type?: unknown; text?: unknown }).type === 'text'
      ? String((block as { text?: unknown }).text ?? '')
      : '')
    .join('')
}

async function waitForUserCount(sent: Array<{ type: string }>, count: number) {
  for (let i = 0; i < 100; i += 1) {
    if (sent.filter(entry => entry.type === 'user').length >= count) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('a turn-limit 400 assistant error auto-submits a /compact turn', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  const compactTurn = sent.find(entry => entry.type === 'user')
  expect(compactTurn).toBeDefined()
  const content = (compactTurn!.message as { content: Array<{ type: string; text?: string }> }).content
  expect(Array.isArray(content)).toBe(true)
  expect(content.some(block => block.type === 'text' && block.text === '/compact')).toBe(true)
})

test('a turn-limit 400 is_error result also auto-compacts', async () => {
  const { service, sent, forwarded } = await fixture()
  emitErrorResult(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  expect(sent.some(entry => entry.type === 'user')).toBe(true)
  expect(forwarded.some(message => message?.type === 'assistant' && message.isApiErrorMessage === true)).toBe(false)
  expect(forwarded.some(message => message?.type === 'system' && message.subtype === 'auto_compact_started')).toBe(true)
})

test('other API errors do not auto-compact', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, 'API Error: 500 Upstream returned HTTP 500: overloaded')
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(sent.filter(entry => entry.type === 'user')).toHaveLength(0)
})

test('a provider with autoCompactOnTurnLimit=false is left alone', async () => {
  const { service, sent } = await fixture({ autoCompactOnTurnLimit: false })
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(sent.filter(entry => entry.type === 'user')).toHaveLength(0)
})

test('the trigger debounces: a second turn-limit error inside the 5-minute window does not compact twice', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  const compactCount = () => sent.filter(entry => entry.type === 'user').length
  const first = compactCount()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(compactCount()).toBe(first)
})

test('the auto-compact submission announces itself through the env marker', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  const marker = sent.find(entry => entry.type === 'update_environment_variables'
    && (entry as { variables?: Record<string, string> }).variables?.CC_HAHA_AUTO_COMPACT_AT)
  expect(marker).toBeDefined()
  expect(Number.parseInt((marker as { variables: Record<string, string> }).variables!.CC_HAHA_AUTO_COMPACT_AT!, 10)).toBeGreaterThan(0)
})

test('while an auto-compact is pending, the turn-limit error is rewritten into a quiet system notice', async () => {
  const { service, forwarded } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  // The rewrite applies immediately (synchronous, before the async submit).
  expect(forwarded.some(message => message?.type === 'assistant' && message.isApiErrorMessage === true)).toBe(false)
  expect(forwarded.some(message => message?.type === 'system' && message.subtype === 'auto_compact_started')).toBe(true)
})

test('a result frame ends the pending window, so later turn-limit errors surface unchanged', async () => {
  const { service, forwarded } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(forwarded)
  // Compaction finished (any result frame clears the pending state).
  service.handleSdkPayload('running', JSON.stringify({ type: 'result', is_error: false, subtype: 'success' }))
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(forwarded.some(message => message?.type === 'assistant' && message.isApiErrorMessage === true)).toBe(true)
})

// The shape a real chatflowsai transcript shows for the generic
// context-window refusal (4df73097, 2026-12-06): the assistant error carries
// businessErrorCode prompt_too_long with the OpenAI wording, and the local
// ContextUsage estimate still read "not full" — the wire volume was.
const PROMPT_TOO_LONG_ERROR_TEXT =
  'API Error: 400 Upstream returned HTTP 400: {"error":{"type":"invalid_request_error","message":"Your input exceeds the context window of this model. Please adjust your input and try again."}}'

test('a prompt_too_long assistant error also auto-submits a /compact turn', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, PROMPT_TOO_LONG_ERROR_TEXT, 'prompt_too_long')
  await waitForAutoCompact(sent)
  const compactTurn = sent.find(entry => entry.type === 'user')
  expect(compactTurn).toBeDefined()
})

test('a prompt_too_long error without the businessErrorCode still triggers on wording', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, 'API Error: 400 Your input exceeds the context window of this model.')
  await waitForAutoCompact(sent)
  expect(sent.some(entry => entry.type === 'user')).toBe(true)
})

test('while a prompt_too_long-triggered auto-compact is pending, the error is rewritten quietly', async () => {
  const { service, forwarded } = await fixture()
  emitApiErrorAssistant(service, PROMPT_TOO_LONG_ERROR_TEXT, 'prompt_too_long')
  expect(forwarded.some(message => message?.type === 'assistant' && message.isApiErrorMessage === true)).toBe(false)
  expect(forwarded.some(message => message?.type === 'system' && message.subtype === 'auto_compact_started')).toBe(true)
})

test('the matching is_error result frame is hidden while auto-compact is pending', async () => {
  const { service, sent, forwarded } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  emitErrorResult(service, `${TURN_LIMIT_ERROR_TEXT}\n\nRetried 1 times.`)
  await waitForAutoCompact(sent)

  expect(forwarded.some(message => message?.type === 'error')).toBe(false)
  expect(forwarded.some(message => message?.type === 'assistant' && message.isApiErrorMessage === true)).toBe(false)
  expect(forwarded.filter(message => message?.type === 'system' && message.subtype === 'auto_compact_started')).toHaveLength(1)
  expect(forwarded.some(message => message?.type === 'result' && message.is_error !== true)).toBe(true)
})

test('a successful automatic compaction auto-continues the interrupted task', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  service.handleSdkPayload('running', JSON.stringify({ type: 'system', subtype: 'compact_boundary' }))
  service.handleSdkPayload('running', JSON.stringify({ type: 'result', is_error: false, subtype: 'success' }))
  await waitForUserCount(sent, 2)

  const users = sent.filter(entry => entry.type === 'user')
  expect(userText(users[0]!)).toContain('/compact')
  expect(userText(users[1]!)).toContain('Continue the previous task')
  expect((users[1] as { isSynthetic?: boolean }).isSynthetic).toBe(true)
})

test('a failed automatic compaction does not auto-continue and later errors surface', async () => {
  const { service, sent, forwarded } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  service.handleSdkPayload('running', JSON.stringify({
    type: 'user',
    message: { role: 'user', content: '<local-command-stderr>Error: Error during compaction: failed</local-command-stderr>' },
  }))
  service.handleSdkPayload('running', JSON.stringify({ type: 'result', is_error: false, subtype: 'success' }))
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(sent.filter(entry => entry.type === 'user')).toHaveLength(1)

  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(forwarded.some(message => message?.type === 'assistant' && message.isApiErrorMessage === true)).toBe(true)
})

test('a user message while auto-compact is pending skips the synthetic continuation', async () => {
  const { service, sent } = await fixture()
  emitApiErrorAssistant(service, TURN_LIMIT_ERROR_TEXT)
  await waitForAutoCompact(sent)
  await service.sendMessage('running', 'a new user prompt')
  service.handleSdkPayload('running', JSON.stringify({ type: 'system', subtype: 'compact_boundary' }))
  service.handleSdkPayload('running', JSON.stringify({ type: 'result', is_error: false, subtype: 'success' }))
  await new Promise(resolve => setTimeout(resolve, 150))

  const users = sent.filter(entry => entry.type === 'user')
  expect(users).toHaveLength(2)
  expect(userText(users[0]!)).toContain('/compact')
  expect(userText(users[1]!)).toBe('a new user prompt')
})
