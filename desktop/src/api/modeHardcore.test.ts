import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from './client'
import { modeHardcoreApi } from './modeHardcore'

describe('modeHardcoreApi', () => {
  afterEach(() => {
    setAuthToken(null)
    setBaseUrl(getDefaultBaseUrl())
    vi.restoreAllMocks()
  })

  it('reads the preference with GET and saves patches with PUT to /api/mode-hardcore', async () => {
    setBaseUrl('http://127.0.0.1:49237')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ enabled: false, position: 'tail', refusalRetry: false }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, enabled: true, position: 'tail', refusalRetry: false }), { status: 200 }))

    await expect(modeHardcoreApi.get()).resolves.toEqual({ enabled: false, position: 'tail', refusalRetry: false })
    await expect(modeHardcoreApi.save({ enabled: true })).resolves.toEqual({ ok: true, enabled: true, position: 'tail', refusalRetry: false })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:49237/api/mode-hardcore',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'http://127.0.0.1:49237/api/mode-hardcore',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ enabled: true }) }),
    )
  })
})
