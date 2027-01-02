import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleModeHardcoreApi } from '../api/mode-hardcore.js'
import { modeHardcorePreferencesService } from '../services/modeHardcorePreferencesService.js'

let tmpDir: string
let originalConfigDir: string | undefined

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mode-hardcore-api-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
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
  return handleModeHardcoreApi(
    new Request(url.toString(), init),
    url,
    url.pathname.split('/').filter(Boolean),
  )
}

describe('mode hardcore API', () => {
  test('GET reports the default toggle (off) and position (tail)', async () => {
    const response = await api('GET', '/api/mode-hardcore')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ enabled: false, position: 'tail', refusalRetry: false })
  })

  test('PUT toggles enabled and position independently and persists them', async () => {
    const enabled = await api('PUT', '/api/mode-hardcore', { enabled: true })
    expect(enabled.status).toBe(200)
    expect(await enabled.json()).toEqual({ ok: true, enabled: true, position: 'tail', refusalRetry: false })

    const both = await api('PUT', '/api/mode-hardcore', { position: 'both' })
    expect(await both.json()).toEqual({ ok: true, enabled: true, position: 'both', refusalRetry: false })

    const reread = await (await api('GET', '/api/mode-hardcore')).json() as {
      enabled: boolean
      position: string
      refusalRetry: boolean
    }
    expect(reread).toEqual({ enabled: true, position: 'both', refusalRetry: false })

    // The refusal-retry switch is independent from the 强注入 toggle.
    const refusal = await api('PUT', '/api/mode-hardcore', { refusalRetry: true })
    expect(await refusal.json()).toEqual({ ok: true, enabled: true, position: 'both', refusalRetry: true })
    expect((await (await api('GET', '/api/mode-hardcore')).json() as typeof reread).refusalRetry).toBe(true)

    // The service read path agrees with the API (single source of truth).
    expect(await modeHardcorePreferencesService.getPreferences()).toMatchObject({
      enabled: true,
      position: 'both',
    })
  })

  test('PUT rejects a non-boolean enabled and unknown positions', async () => {
    expect((await api('PUT', '/api/mode-hardcore', { enabled: 'yes' })).status).toBe(400)
    expect((await api('PUT', '/api/mode-hardcore', { position: 'middle' })).status).toBe(400)
    expect((await api('PUT', '/api/mode-hardcore', { refusalRetry: 'on' })).status).toBe(400)
    const badBody = await api('PUT', '/api/mode-hardcore')
    expect(badBody.status).toBe(400)
  })

  test('rejects methods other than GET and PUT', async () => {
    const response = await api('POST', '/api/mode-hardcore', {})
    expect(response.status).toBe(405)
  })

  test('PUT rejects a malformed JSON body', async () => {
    const url = new URL('/api/mode-hardcore', 'http://localhost:3456')
    const response = await handleModeHardcoreApi(
      new Request(url.toString(), { method: 'PUT', body: '{not json', headers: { 'Content-Type': 'application/json' } }),
      url,
      ['api', 'mode-hardcore'],
    )
    expect(response.status).toBe(400)
  })

  test('router exposes GET /api/mode-hardcore', async () => {
    const { handleApiRequest } = await import('../router.js')
    const url = new URL('/api/mode-hardcore', 'http://localhost:3456')
    const response = await handleApiRequest(new Request(url.toString()), url)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ enabled: false, position: 'tail', refusalRetry: false })
  })

  test('an invalid stored position falls back to tail; wrong-typed files fall back to defaults', async () => {
    const ccDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccDir, { recursive: true })
    const file = path.join(ccDir, 'mode-hardcore.json')
    await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, enabled: true, position: 'middle' }))
    expect(await modeHardcorePreferencesService.getPreferences()).toMatchObject({
      enabled: true,
      position: 'tail',
    })
    await fs.writeFile(file, JSON.stringify({ enabled: 'yes' }))
    expect(await modeHardcorePreferencesService.getPreferences()).toMatchObject({
      enabled: false,
      position: 'tail',
    })
    await fs.writeFile(file, JSON.stringify([1, 2]))
    expect(await modeHardcorePreferencesService.getPreferences()).toMatchObject({
      enabled: false,
      position: 'tail',
    })
  })
})
