import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleSystemPromptApi } from '../api/system-prompt.js'
import { MAX_SYSTEM_PROMPT_CHARS } from '../services/systemPromptPreferencesService.js'

let tmpDir: string
let originalConfigDir: string | undefined

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'system-prompt-api-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  // The real CLI process gets `MACRO` from preload.ts. In tests the prompt
  // module needs it to build the built-in snapshot, so inject the same shape.
  ;(globalThis as typeof globalThis & { MACRO?: unknown }).MACRO ??= {
    VERSION: 'test',
    PACKAGE_URL: 'test',
    NATIVE_PACKAGE_URL: 'test',
    BUILD_TIME: 'test',
    FEEDBACK_CHANNEL: 'local',
    VERSION_CHANGELOG: '',
    ISSUES_EXPLAINER: '',
  }
})

afterEach(async () => {
  if (originalConfigDir !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  } else {
    delete process.env.CLAUDE_CONFIG_DIR
  }
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function api(method: string, pathname: string, body?: Record<string, unknown>) {
  const url = new URL(pathname, 'http://localhost:3456')
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return handleSystemPromptApi(
    new Request(url.toString(), init),
    url,
    url.pathname.split('/').filter(Boolean),
  )
}

type GetResponse = { custom: string | null; isCustom: boolean; default: string; maxChars: number }

describe('system prompt API', () => {
  test('GET reports no override and a built-in snapshot with no file', async () => {
    const response = await api('GET', '/api/system-prompt')
    expect(response.status).toBe(200)

    const body = await response.json() as GetResponse
    expect(body.custom).toBeNull()
    expect(body.isCustom).toBe(false)
    expect(body.maxChars).toBe(MAX_SYSTEM_PROMPT_CHARS)
    // The built-in snapshot is the seed for the "load built-in default" button,
    // so it must carry the standard intro identity line.
    expect(body.default).toContain('You are an interactive agent that helps users')
  })

  test('PUT stores an override and GET reflects it', async () => {
    const put = await api('PUT', '/api/system-prompt', { text: 'You are a custom assistant.' })
    expect(put.status).toBe(200)
    expect(await put.json()).toEqual({ ok: true, isCustom: true })

    const body = await (await api('GET', '/api/system-prompt')).json() as GetResponse
    expect(body.custom).toBe('You are a custom assistant.')
    expect(body.isCustom).toBe(true)
  })

  test('DELETE restores the built-in prompt', async () => {
    await api('PUT', '/api/system-prompt', { text: 'CUSTOM' })

    const del = await api('DELETE', '/api/system-prompt')
    expect(del.status).toBe(200)
    expect(await del.json()).toEqual({ ok: true, isCustom: false })

    const body = await (await api('GET', '/api/system-prompt')).json() as GetResponse
    expect(body.isCustom).toBe(false)
    expect(body.custom).toBeNull()
  })

  test('PUT with whitespace-only text reports the reset that actually happened', async () => {
    await api('PUT', '/api/system-prompt', { text: 'CUSTOM' })

    const put = await api('PUT', '/api/system-prompt', { text: '   ' })
    expect(await put.json()).toEqual({ ok: true, isCustom: false })
  })

  test('rejects an oversized prompt', async () => {
    const response = await api('PUT', '/api/system-prompt', { text: 'x'.repeat(MAX_SYSTEM_PROMPT_CHARS + 1) })
    expect(response.status).toBe(400)
  })

  test('rejects a missing or non-string text field', async () => {
    expect((await api('PUT', '/api/system-prompt', {})).status).toBe(400)
    expect((await api('PUT', '/api/system-prompt', { text: 42 })).status).toBe(400)
  })

  test('rejects methods other than GET/PUT/DELETE', async () => {
    expect((await api('POST', '/api/system-prompt')).status).toBe(405)
  })

  test('GET exposes the mode slots and named presets alongside the normal override', async () => {
    const body = await (await api('GET', '/api/system-prompt')).json() as {
      modePresets: Record<string, { custom: string | null; isCustom: boolean }>
      namedPresets: unknown[]
    }
    expect(body.modePresets).toEqual({
      unrestricted: { custom: null, isCustom: false },
      redteam: { custom: null, isCustom: false },
    })
    expect(body.namedPresets).toEqual([])
  })

  test('mode slot routes store and clear only that slot', async () => {
    await api('PUT', '/api/system-prompt', { text: 'GLOBAL' })

    const put = await api('PUT', '/api/system-prompt/modes/unrestricted', { text: 'UNRESTRICTED PROMPT' })
    expect(put.status).toBe(200)
    expect(await put.json()).toEqual({ ok: true, isCustom: true })

    const body = await (await api('GET', '/api/system-prompt')).json() as {
      custom: string
      modePresets: Record<string, { custom: string | null; isCustom: boolean }>
    }
    expect(body.custom).toBe('GLOBAL')
    expect(body.modePresets.unrestricted).toEqual({ custom: 'UNRESTRICTED PROMPT', isCustom: true })
    expect(body.modePresets.redteam.isCustom).toBe(false)

    // Whitespace-only is a reset, like the normal slot.
    const reset = await api('PUT', '/api/system-prompt/modes/unrestricted', { text: '  ' })
    expect(await reset.json()).toEqual({ ok: true, isCustom: false })
    expect((await (await api('GET', '/api/system-prompt')).json() as typeof body).modePresets.unrestricted.isCustom).toBe(false)

    await api('PUT', '/api/system-prompt/modes/redteam', { text: 'R' })
    const del = await api('DELETE', '/api/system-prompt/modes/redteam')
    expect(del.status).toBe(200)
    expect((await (await api('GET', '/api/system-prompt')).json() as typeof body).modePresets.redteam.isCustom).toBe(false)
  })

  test('named preset library: create, update, delete', async () => {
    const created = await api('POST', '/api/system-prompt/presets', { name: 'Preset A', text: 'TEXT' })
    expect(created.status).toBe(200)
    const createdBody = await created.json() as { preset: { id: string; name: string; text: string } }
    expect(createdBody.preset.name).toBe('Preset A')
    const id = createdBody.preset.id

    const updated = await api('PUT', `/api/system-prompt/presets/${id}`, { text: 'TEXT 2' })
    expect(updated.status).toBe(200)
    expect((await updated.json() as { preset: { text: string } }).preset.text).toBe('TEXT 2')

    const listed = await (await api('GET', '/api/system-prompt')).json() as {
      namedPresets: Array<{ id: string; name: string; text: string }>
    }
    expect(listed.namedPresets).toEqual([{ id, name: 'Preset A', text: 'TEXT 2' }])

    const del = await api('DELETE', `/api/system-prompt/presets/${id}`)
    expect(del.status).toBe(200)
    const after = await (await api('GET', '/api/system-prompt')).json() as { namedPresets: unknown[] }
    expect(after.namedPresets).toEqual([])
  })

  test('rejects unknown modes and malformed preset payloads', async () => {
    expect((await api('PUT', '/api/system-prompt/modes/solo', { text: 'x' })).status).toBe(400)
    expect((await api('PUT', '/api/system-prompt/modes/unrestricted', {})).status).toBe(400)
    expect((await api('POST', '/api/system-prompt/presets', { name: '' })).status).toBe(400)
    expect((await api('PUT', '/api/system-prompt/presets/missing', { text: 'x' })).status).toBe(404)
    expect((await api('DELETE', '/api/system-prompt/presets/missing')).status).toBe(404)
    expect((await api('GET', '/api/system-prompt/unknown')).status).toBe(404)
  })
})
