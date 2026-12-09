import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, getDefaultBaseUrl, setBaseUrl } from './client'
import { providersApi } from './providers'

describe('providersApi.fetchModels', () => {
  afterEach(() => {
    setBaseUrl(getDefaultBaseUrl())
    vi.restoreAllMocks()
  })

  // The whole point of this client method existing is that the renderer
  // CANNOT call upstream `/v1/models` directly — webview mixed-content
  // and missing CORS both kill that path. The client must POST to the
  // local server proxy and let the server make the upstream call.
  // This test locks the renderer→server contract: same-origin, JSON
  // body carrying baseUrl/apiKey/apiFormat, no leak of the upstream URL
  // into the renderer's outbound request.
  it('routes through the local server with the expected JSON body', async () => {
    setBaseUrl('http://127.0.0.1:3456')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 200,
          data: { data: [{ id: 'gpt-4o' }] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const result = await providersApi.fetchUpstreamModels({
      // The user's broken case: plain HTTP relay with bare IP, which
      // the previous renderer-direct fetch path could not reach.
      baseUrl: 'http://47.116.22.0:3000',
      apiKey: 'sk-relay',
      apiFormat: 'openai_chat',
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ data: [{ id: 'gpt-4o' }] })

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    // Critical: same-origin local server. The upstream URL must NOT be
    // the request target — it goes inside the body for the server to
    // call. Asserting same-origin guards against any future regression
    // where a refactor accidentally reintroduces the renderer-direct
    // fetch and reopens the mixed-content / CORS class of bugs.
    expect(url).toBe('http://127.0.0.1:3456/api/providers/fetch-models')
    expect(init).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({
        'Content-Type': 'application/json',
      }),
    })
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body).toEqual({
      baseUrl: 'http://47.116.22.0:3000',
      apiKey: 'sk-relay',
      apiFormat: 'openai_chat',
    })
  })

  it('surfaces server 502 errors so the UI can display the upstream message', async () => {
    setBaseUrl('http://127.0.0.1:3456')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'UPSTREAM_FAILED',
          message: 'Upstream returned HTTP 401: invalid_api_key',
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await expect(
      providersApi.fetchUpstreamModels({
        baseUrl: 'https://api.example.com',
        apiKey: 'sk-bad',
        apiFormat: 'openai_chat',
      }),
    ).rejects.toThrow(/invalid_api_key/)
  })
})

const apiGetMock = vi.hoisted(() => vi.fn())
const apiPutMock = vi.hoisted(() => vi.fn())

// Partial mock: keep the real module so the fetchModels tests above can use
// setBaseUrl/getDefaultBaseUrl, and only intercept api.get/api.put for
// authStatus. `post` must stay real — the fetchModels group above drives the
// real request path through a fetch spy, and Antigravity post routes are
// covered by local vi.spyOn(api, 'post') spies instead.
vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>()
  return {
    ...actual,
    api: { ...actual.api, get: apiGetMock, put: apiPutMock },
  }
})

describe('providersApi.authStatus', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('asks about the global default when no provider is named', () => {
    providersApi.authStatus()
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status')
  })

  it('asks about one provider when the composer chose it', () => {
    providersApi.authStatus('claude-official')
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status?providerId=claude-official')
  })

  it('encodes a saved provider id into the query', () => {
    providersApi.authStatus('team a/b&c')
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status?providerId=team%20a%2Fb%26c')
  })

  it('sends settings ownership as an encoded query, leaving the settings payload unchanged', () => {
    const settings = { futureSetting: true }
    providersApi.updateSettings(settings, 'team a/b&c')
    expect(apiPutMock).toHaveBeenCalledWith('/api/providers/settings?expectedActiveProviderId=team%20a%2Fb%26c', settings)
    expect(settings).toEqual({ futureSetting: true })
  })

  it('preserves the unconditional settings API for callers without an owner', () => {
    providersApi.updateSettings({ futureSetting: true })
    expect(apiPutMock).toHaveBeenCalledWith('/api/providers/settings', { futureSetting: true })
  })

  it('discovers local Antigravity ACP status via POST /api/providers/antigravity-acp/discover', () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    try {
      providersApi.discoverAntigravity()
      expect(post).toHaveBeenCalledWith('/api/providers/antigravity-acp/discover')
    } finally {
      post.mockRestore()
    }
  })

  it('routes Antigravity CLI update check, update, login, and logout calls', () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    try {
      providersApi.checkAntigravityUpdate()
      expect(apiGetMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/update-check')

      providersApi.checkAntigravityUpdate({ force: true })
      expect(apiGetMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/update-check?force=1')

      providersApi.updateAntigravityCli()
      expect(post).toHaveBeenCalledWith(
        '/api/providers/antigravity-acp/update',
        undefined,
        { timeout: 300_000 },
      )

      providersApi.startAntigravityLogin()
      expect(post).toHaveBeenCalledWith('/api/providers/antigravity-acp/login/start')

      providersApi.completeAntigravityLogin('flow-1', 'code-abc')
      expect(post).toHaveBeenCalledWith('/api/providers/antigravity-acp/login/complete', {
        flowId: 'flow-1',
        code: 'code-abc',
      })

      providersApi.cancelAntigravityLogin('flow-1')
      expect(post).toHaveBeenCalledWith('/api/providers/antigravity-acp/login/cancel', { flowId: 'flow-1' })

      providersApi.logoutAntigravity()
      expect(post).toHaveBeenCalledWith('/api/providers/antigravity-acp/logout')
    } finally {
      post.mockRestore()
    }
  })
})
