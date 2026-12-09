import { describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { MCP_FIXTURE_CERT, MCP_FIXTURE_KEY } from '../../services/mcp/__tests__/networkProxyTls.js'
import { startRecordingProxy } from '../../services/mcp/__tests__/networkProxyFixtures.js'
import { resolveRemoteAccessProxy, verifyRemoteAccessGateway } from './remoteAccessConnectivity.js'
import type { NetworkSettings } from './networkSettings.js'
import type { DiagnosticEventInput } from './diagnosticsService.js'

const direct = async (): Promise<NetworkSettings> => ({ aiRequestTimeoutMs: 30000, proxy: { mode: 'direct', url: '' } })
describe('remote access connectivity', () => {
  test('records the failing probe stage and nested transport code without credentials or response bodies', async () => {
    const events: DiagnosticEventInput[] = []
    const settings = async (): Promise<NetworkSettings> => ({ aiRequestTimeoutMs: 30000, proxy: { mode: 'manual', url: 'http://fixture-user:fixture-password@127.0.0.1:12345' } })
    const cause = Object.assign(new Error('connect ECONNREFUSED http://fixture-user:fixture-password@127.0.0.1:12345'), { code: 'ECONNREFUSED', syscall: 'connect' })
    const fetchError = new TypeError('fetch failed', { cause })
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', {
      settings,
      fetch: (async () => { throw fetchError }) as typeof fetch,
      attemptId: '81d5559c-a61e-4871-a185-4e7aaf02c693',
      recordDiagnostic: input => { events.push(input) },
    })).toBe(false)
    expect(events.at(-1)?.details).toMatchObject({
      attemptId: '81d5559c-a61e-4871-a185-4e7aaf02c693', stage: 'gateway_request', outcome: 'failed', reason: 'request_failed', proxyMode: 'manual', proxyUsed: true,
      error: { name: 'TypeError', cause: { code: 'ECONNREFUSED', syscall: 'connect' } },
    })
    expect(JSON.stringify(events)).not.toContain('fixture-user')
    expect(JSON.stringify(events)).not.toContain('fixture-password')
    expect(events.at(-1)?.details).toHaveProperty('durationMs')
  })

  test('distinguishes HTTP rejection, response format, identity mismatch and invalid JSON', async () => {
    const cases = [
      [new Response('PRIVATE_RESPONSE_BODY', { status: 502 }), 'gateway_response', 'http_status', 502],
      [new Response('PRIVATE_RESPONSE_BODY', { headers: { 'Content-Type': 'text/html' } }), 'gateway_response', 'unexpected_content_type', 200],
      [Response.json({ status: 'ok', gatewayId: 'wrong-gateway', secret: 'PRIVATE_RESPONSE_BODY' }), 'gateway_identity', 'gateway_identity_mismatch', 200],
      [new Response('PRIVATE_RESPONSE_BODY', { headers: { 'Content-Type': 'application/json' } }), 'gateway_body_parse', 'invalid_json', 200],
    ] as const
    for (const [response, stage, reason, status] of cases) {
      const events: DiagnosticEventInput[] = []
      expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', { settings: direct, fetch: (async () => response) as typeof fetch, recordDiagnostic: input => { events.push(input) } })).toBe(false)
      expect(events.at(-1)?.details).toMatchObject({ stage, outcome: 'failed', reason, status })
      expect(JSON.stringify(events)).not.toContain('PRIVATE_RESPONSE_BODY')
      expect(JSON.stringify(events)).not.toContain('wrong-gateway')
    }
  })

  test('records proxy resolution failure and never lets a failed diagnostic write change connectivity', async () => {
    const events: DiagnosticEventInput[] = []
    const error = new Error('system proxy bridge unavailable')
    await expect(resolveRemoteAccessProxy({ settings: async () => { throw error }, recordDiagnostic: input => { events.push(input) } })).rejects.toBe(error)
    expect(events.at(-1)?.details).toMatchObject({ stage: 'proxy_settings', outcome: 'failed', reason: 'settings_load_failed', error: { description: 'system proxy bridge unavailable' } })
    expect(await resolveRemoteAccessProxy({ settings: direct, recordDiagnostic: () => { throw new Error('read-only disk') } })).toEqual({ proxyUrl: null })
  })

  test('logs invalid target construction without changing the existing rejected-request behavior', async () => {
    const events: DiagnosticEventInput[] = []
    await expect(verifyRemoteAccessGateway('not-a-url', 'fixture', { settings: direct, recordDiagnostic: input => { events.push(input) } })).rejects.toBeInstanceOf(TypeError)
    expect(events.at(-1)?.details).toMatchObject({ stage: 'gateway_target_validation', reason: 'invalid_origin', outcome: 'failed' })
  })

  test('retains the network codes inside AggregateError causes', async () => {
    const events: DiagnosticEventInput[] = []
    const error = new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }), Object.assign(new Error('no network route'), { code: 'ENETUNREACH' })]) })
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', { settings: direct, fetch: (async () => { throw error }) as typeof fetch, recordDiagnostic: input => { events.push(input) } })).toBe(false)
    expect(events.at(-1)?.details).toMatchObject({ error: { name: 'TypeError', cause: { name: 'AggregateError', errors: [{ code: 'ECONNREFUSED' }, { code: 'ENETUNREACH' }] } } })
  })

  test('uses the existing saved proxy policy for both tunnel setup and the public probe', async () => {
    const settings = async (): Promise<NetworkSettings> => ({ aiRequestTimeoutMs: 30000, proxy: { mode: 'manual', url: 'http://fixture:fake@127.0.0.1:12345' } })
    expect(await resolveRemoteAccessProxy({ settings })).toEqual({ proxyUrl: 'http://fixture:fake@127.0.0.1:12345' })
    expect(await resolveRemoteAccessProxy({ settings: direct })).toEqual({ proxyUrl: null })
    const calls: unknown[] = []
    const fakeFetch = (async (url: unknown, init: unknown) => {
      calls.push([String(url), init])
      return Response.json({ status: 'ok', gatewayId: 'fixture-gateway' })
    }) as typeof fetch
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture-gateway', { settings, fetch: fakeFetch })).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject(['https://phone.example.test/health', { method: 'GET', redirect: 'manual', proxy: 'http://fixture:fake@127.0.0.1:12345' }])
  })

  test('direct H5 probing skips global settings and locally disables Bun environment proxy fallback', async () => {
    const events: DiagnosticEventInput[] = []
    const environment = { ...process.env }
    const calls: unknown[] = []
    let settingsRead = false
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', {
      proxyMode: 'direct',
      settings: async () => { settingsRead = true; throw new Error('Global settings must not be read') },
      fetch: (async (url, init) => { calls.push([String(url), init]); return Response.json({ status: 'ok', gatewayId: 'fixture' }) }) as typeof fetch,
      recordDiagnostic: input => { events.push(input) },
    })).toBe(true)
    expect(settingsRead).toBe(false)
    expect(calls).toMatchObject([['https://phone.example.test/health', { method: 'GET', redirect: 'manual', proxy: false }]])
    expect(events.at(-1)?.details).toMatchObject({ tunnelProxyMode: 'direct', proxyUsed: false, reason: 'verified' })
    expect(process.env).toEqual(environment)
  })

  test('an explicit follow-global probe retains the saved proxy without changing it', async () => {
    const settings: NetworkSettings = { aiRequestTimeoutMs: 30000, proxy: { mode: 'manual', url: 'http://fixture-proxy.test:8888' } }
    let received: unknown
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', {
      proxyMode: 'follow_global', settings: async () => settings,
      fetch: (async (_url, init) => { received = init; return Response.json({ status: 'ok', gatewayId: 'fixture' }) }) as typeof fetch,
    })).toBe(true)
    expect(received).toMatchObject({ proxy: settings.proxy.url })
    expect(settings).toEqual({ aiRequestTimeoutMs: 30000, proxy: { mode: 'manual', url: 'http://fixture-proxy.test:8888' } })
  })

  test('real Bun direct probes bypass inherited proxy variables while retaining certificate verification', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'h5-direct-transport-'))
    const paths: string[] = []
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0,
      tls: { cert: MCP_FIXTURE_CERT, key: MCP_FIXTURE_KEY },
      fetch(request) { paths.push(new URL(request.url).pathname); return Response.json({ status: 'ok', gatewayId: 'fixture' }) },
    })
    const proxy = await startRecordingProxy(server.port!)
    try {
      const certificate = join(directory, 'fixture-ca.pem')
      await writeFile(certificate, MCP_FIXTURE_CERT)
      const moduleUrl = new URL('./remoteAccessConnectivity.ts', import.meta.url).href
      const origin = `https://127.0.0.1:${server.port}`
      const script = `
        const { verifyRemoteAccessGateway } = await import(${JSON.stringify(moduleUrl)});
        const before = JSON.stringify(process.env);
        let inheritedProxyFailed = false;
        if (process.env.NODE_EXTRA_CA_CERTS) {
          try { await fetch(${JSON.stringify(origin)}, { signal: AbortSignal.timeout(3000) }); }
          catch { inheritedProxyFailed = true; }
        }
        let settingsReads = 0;
        const events = [];
        const ok = await verifyRemoteAccessGateway(${JSON.stringify(origin)}, 'fixture', {
          proxyMode: 'direct',
          settings: async () => { settingsReads++; throw new Error('Global routing must not be read'); },
          recordDiagnostic: event => { events.push(event); },
        });
        console.log(JSON.stringify({ ok, inheritedProxyFailed, settingsReads,
          environmentUnchanged: before === JSON.stringify(process.env), details: events.at(-1)?.details }));
      `
      for (const trusted of [true, false]) {
        const child = Bun.spawn([process.execPath, '--no-env-file', '-e', script], {
          cwd: fileURLToPath(new URL('../../../', import.meta.url)),
          env: createSandboxedTestEnvironment(directory, {
            HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, ALL_PROXY: proxy.url,
            http_proxy: proxy.url, https_proxy: proxy.url, all_proxy: proxy.url, NO_PROXY: '', no_proxy: '',
            ...(trusted ? { NODE_EXTRA_CA_CERTS: certificate } : {}),
          }), stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(20000),
        })
        const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
        expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
        const result = JSON.parse(stdout.trim())
        expect(result).toMatchObject({ ok: trusted, settingsReads: 0, environmentUnchanged: true,
          details: { tunnelProxyMode: 'direct', proxyUsed: false } })
        if (trusted) expect(result.inheritedProxyFailed).toBe(true)
      }
      expect(proxy.requests).toEqual([`CONNECT 127.0.0.1:${server.port}`])
      expect(paths).toEqual(['/health'])
    } finally {
      await proxy.close()
      await server.stop(true)
      await rm(directory, { recursive: true, force: true })
    }
  }, 60000)

  test.each(['follow_global', 'direct'] as const)('%s keeps the bounded timeout signal on public probes', async proxyMode => {
    const controller = new AbortController()
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    const events: DiagnosticEventInput[] = []
    try {
      expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', {
        proxyMode, settings: direct,
        fetch: (async (_url, init) => {
          expect(init?.signal).toBe(controller.signal)
          return await new Promise<Response>((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })
            queueMicrotask(() => controller.abort(new DOMException('Fixture timeout', 'TimeoutError')))
          })
        }) as typeof fetch,
        recordDiagnostic: input => { events.push(input) },
      })).toBe(false)
      expect(timeout).toHaveBeenCalledWith(6000)
      expect(events.at(-1)?.details).toMatchObject({ tunnelProxyMode: proxyMode, reason: 'request_failed', error: { name: 'TimeoutError' } })
    } finally { timeout.mockRestore() }
  })

  test.each(['follow_global', 'direct'] as const)('%s rejects an oversized declared response before reading its body', async proxyMode => {
    let cancelled = false
    const response = new Response(new ReadableStream({ cancel() { cancelled = true } }), {
      headers: { 'Content-Type': 'application/json', 'Content-Length': '4097' },
    })
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', {
      proxyMode, settings: direct, fetch: (async () => response) as typeof fetch, recordDiagnostic: () => {},
    })).toBe(false)
    expect(cancelled).toBe(true)
  })

  test.each(['follow_global', 'direct'] as const)('%s requires this gateway identity, rejects redirects and bounds the response', async proxyMode => {
    for (const response of [
      Response.json({ status: 'ok', gatewayId: 'another-gateway' }),
      Response.json({ status: 'ok' }),
      new Response('<html>Cloudflare error</html>', { headers: { 'Content-Type': 'text/html' } }),
      new Response(null, { status: 302, headers: { Location: 'https://other.example.test' } }),
      Response.json({ status: 'ok', gatewayId: 'fixture', padding: 'x'.repeat(5000) }),
    ]) {
      expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture', { proxyMode, settings: direct, fetch: (async () => response) as typeof fetch })).toBe(false)
    }
    let called = false
    expect(await verifyRemoteAccessGateway('http://phone.example.test', 'fixture', { proxyMode, settings: direct, fetch: (async () => { called = true; return Response.json({}) }) as typeof fetch })).toBe(false)
    expect(called).toBe(false)
  })

  test('quiet mode suppresses routine healthy diagnostics while still recording probe failures', async () => {
    const events: DiagnosticEventInput[] = []
    const attemptId = '81d5559c-a61e-4871-a185-4e7aaf02c693'
    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture-gateway', {
      settings: direct,
      attemptId,
      quiet: true,
      fetch: (async () => Response.json({ status: 'ok', gatewayId: 'fixture-gateway' })) as typeof fetch,
      recordDiagnostic: input => { events.push(input) },
    })).toBe(true)
    expect(events).toEqual([])

    expect(await verifyRemoteAccessGateway('https://phone.example.test', 'fixture-gateway', {
      settings: direct,
      attemptId,
      quiet: true,
      fetch: (async () => new Response('Bad Gateway', { status: 502 })) as typeof fetch,
      recordDiagnostic: input => { events.push(input) },
    })).toBe(false)
    expect(events).toHaveLength(1)
    expect(events[0]?.details).toMatchObject({ attemptId, stage: 'gateway_response', outcome: 'failed', reason: 'http_status', status: 502 })
  })
})
