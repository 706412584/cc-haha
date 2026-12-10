/**
 * Tests for media-gen MCP server
 *
 * Run with: node --test plugins/media-gen/mcp/media-gen-server.test.mjs
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = join(__dirname, 'media-gen-server.mjs')

function callServer(messages, env = {}, serverPath = SERVER_PATH) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], {
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('MEDIA_GEN_'))), ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let buffer = ''
    let next = 0
    const sendNext = () => {
      while (next < messages.length) {
        const message = messages[next++]
        child.stdin.write(JSON.stringify(message) + '\n')
        if (message.id !== undefined) return
      }
      child.stdin.end()
    }
    child.stdout.on('data', d => {
      const text = d.toString()
      stdout += text
      buffer += text
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        try { if (JSON.parse(line).id !== undefined) sendNext() } catch {}
      }
    })
    child.stderr.on('data', () => {})
    sendNext()

    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('Server timeout'))
    }, 10_000)

    child.on('close', () => {
      clearTimeout(timer)
      const results = stdout.trim().split('\n').filter(Boolean).map(line => {
        try { return JSON.parse(line) } catch { return null }
      }).filter(Boolean)
      resolve(results)
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

const INIT = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
}
const NOTIFY = { jsonrpc: '2.0', method: 'notifications/initialized' }
function tool(name, args = {}, id = 2) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }
}
function listTools(id = 2) {
  return { jsonrpc: '2.0', id, method: 'tools/list', params: {} }
}

const CONFIG_ENV = {
  MEDIA_GEN_PROVIDERS_JSON: JSON.stringify({
    schemaVersion: 3,
    providers: [
      { id: 'video-provider', name: 'Video', enabled: true, apiFormat: 'openai_compatible', baseUrl: 'http://localhost:9/v1', models: { videoGeneration: 'video-default' } },
      { id: 'image-provider', name: 'Image', enabled: true, apiFormat: 'openai_compatible', baseUrl: 'http://127.0.0.1:1/v1', models: { imageGeneration: 'image-default', imageEditing: 'edit-default' } },
      { id: 'disabled', name: 'Disabled', enabled: false, apiFormat: 'openai_compatible', baseUrl: 'https://example.com/v1', models: { imageGeneration: 'disabled-model' } },
    ],
  }),
  MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ 'video-provider': 'video-key', 'image-provider': 'image-key', disabled: 'disabled-key' }),
}

const P1_ENV = {
  MEDIA_GEN_P1_NAME: 'TestProvider',
  MEDIA_GEN_P1_BASE_URL: 'https://example.com/v1',
  MEDIA_GEN_P1_API_KEY: 'sk-test',
  MEDIA_GEN_P1_MODEL: 'test-model',
}

// Helper: send messages and return only the last response (the test target)
async function callAndGetResult(messages, env) {
  const results = await callServer(messages, env)
  return results[results.length - 1]
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG0kAAAAASUVORK5CYII='

async function withImageGateway(handle, run, overrides = {}) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString()
    const body = req.headers['content-type']?.includes('application/json') && raw ? JSON.parse(raw) : raw
    requests.push({ method: req.method, url: req.url, headers: req.headers, body })
    res.setHeader('content-type', 'application/json')
    handle(requests.at(-1), res, requests)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const env = {
    MEDIA_GEN_PROVIDERS_JSON: JSON.stringify({ schemaVersion: 3, providers: [{
      id: 'fixture', name: 'Fixture', enabled: true, apiFormat: 'openai_compatible',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      models: { imageGeneration: 'image-2.6', imageEditing: 'image-2.6' }, ...overrides,
    }] }),
    MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ fixture: 'fixture-key' }),
  }
  try { await run(env, requests) } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}

function imageTask(id, status = 'success', results = [{ url: 'https://example.com/generated.png' }]) {
  return { id, status, terminal: !['queued', 'running'].includes(status), results,
    requested_count: 1, succeeded_count: results.length, failed_count: status === 'failed' ? 1 : 0,
    cancelled_count: 0, pending_count: ['queued', 'running'].includes(status) ? 1 : 0, public_error: '' }
}

// 真实 stdio + loopback HTTP；不读取用户配置，不调用付费网关。
describe('dynamic image protocol regressions', () => {
  it('negotiates an explicit URL-only rejection without dropping creative parameters', async () => {
    await withImageGateway((req, res) => {
      if (req.body.response_format !== 'url') {
        res.writeHead(400)
        res.end(JSON.stringify({ error: '站点用户 API 目前仅支持 response_format=url' }))
      } else res.end(JSON.stringify({ data: [{ url: 'https://example.com/generated.png' }] }))
    }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '  原始提示词  ', size: '1536x1024', transparent: true })], env)
      assert.equal(res.result.isError, false, JSON.stringify(res))
      assert.equal(requests.length, 2)
      assert.equal(requests[1].body.response_format, 'url')
      for (const req of requests) {
        assert.equal(req.body.prompt, '  原始提示词  ')
        assert.equal(req.body.size, '1536x1024')
        assert.equal(req.body.background, 'transparent')
      }
      assert.equal(res.result.structuredContent.actual_parameters.response_format, 'url')
    })
  })

  it('polls an accepted 202 task and never creates it twice', async () => {
    await withImageGateway((req, res) => {
      if (req.method === 'POST') { res.writeHead(202); res.end(JSON.stringify({ task_id: 'api_gen_fixture', status: 'queued' })) }
      else res.end(JSON.stringify({ items: [imageTask('api_gen_fixture')], missing_ids: [] }))
    }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原始提示词', image_protocol: 'lupi' })], env)
      assert.equal(res.result.isError, false, JSON.stringify(res))
      assert.equal(requests.filter(r => r.method === 'POST').length, 1)
      assert.equal(requests[0].body.async, true)
      assert.equal(requests[0].body.response_format, 'url')
      assert.ok(requests[0].headers['idempotency-key'])
      assert.equal(requests[1].url, '/api/image-tasks?ids=api_gen_fixture')
      assert.equal(res.result.structuredContent.task_id, 'api_gen_fixture')
    })
  })

  it('advertises adjustable parameters and the query-only tool', async () => {
    const res = await callAndGetResult([INIT, listTools()])
    for (const name of ['generate_image', 'edit_image']) {
      const schema = res.result.tools.find(t => t.name === name).inputSchema.properties
      for (const key of ['response_format', 'image_protocol', 'async', 'quality', 'background', 'output_format', 'output_compression', 'seed', 'negative_prompt', 'timeout_seconds', 'extra_body', 'omit_parameters', 'parameter_fallback']) assert.ok(schema[key], key)
    }
    assert.ok(res.result.tools.some(t => t.name === 'query_image_task'))
  })

  it('passes advanced parameters without rewriting prompt, model or count', async () => {
    await withImageGateway((_req, res) => res.end(JSON.stringify({ data: [{ b64_json: PNG }, { b64_json: PNG }] })), async (env, requests) => {
      const args = { prompt: ' 原文 ', provider_id: 'fixture', model: 'gpt-image-2.6-sunburst 原生 4k', n: 2,
        quality: 'gateway-native-4k', background: 'transparent', output_format: 'webp', output_compression: 81,
        seed: 17, negative_prompt: ' 原始负面 ', extra_body: { steps: 23, tuning: { strength: 0.4 }, tags: ['one', 'two'] } }
      const res = await callAndGetResult([INIT, tool('generate_image', args)], env)
      assert.equal(res.result.isError, false)
      const { provider_id: _id, extra_body, ...body } = args
      assert.deepEqual(requests[0].body, { ...body, size: '1024x1024', response_format: 'b64_json', ...extra_body })
      assert.equal(res.result.content.filter(c => c.type === 'image').length, 2)
      assert.equal(res.result.content.find(c => c.type === 'image').mimeType, 'image/webp')
    })
  })

  it('shares multipart parameters and permits an explicitly configured generic edit model', async () => {
    await withImageGateway((_req, res) => res.end(JSON.stringify({ data: [{ b64_json: PNG }] })), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('edit_image', { prompt: ' 原样编辑 ', image_url: `data:image/png;base64,${PNG}`,
        quality: 'native', seed: 7, response_format: 'url', extra_body: { tuning: { strength: 0.4 } } })], env)
      assert.equal(res.result.isError, false, JSON.stringify(res))
      const req = requests[0]
      assert.equal(req.url, '/v1/images/edits')
      assert.match(req.headers['content-type'], /multipart\/form-data/)
      const fields = Object.fromEntries([...req.body.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)/g)].map(match => [match[1], match[2]]))
      assert.equal(fields.model, 'image-2.6')
      assert.equal(fields.prompt, ' 原样编辑 ')
      assert.equal(fields.response_format, 'url')
      assert.equal(fields.quality, 'native')
      assert.equal(fields.tuning, '{"strength":0.4}')
      assert.match(req.body, /name="image"; filename="reference.png"/)
    })
  })

  it('omits only requested default fields and does not invent Grok size/aspect/resolution', async () => {
    await withImageGateway((_req, res) => res.end(JSON.stringify({ data: [{ url: 'https://example.com/a.png' }] })), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文', omit_parameters: ['size', 'response_format', 'n'] }),
        tool('generate_image', { prompt: 'grok', provider_id: 'fixture', model: 'grok-imagine-image' }, 3)], env)
      assert.equal(res.result.isError, false)
      assert.deepEqual(requests[0].body, { model: 'image-2.6', prompt: '原文' })
      assert.deepEqual(requests[1].body, { model: 'grok-imagine-image', prompt: 'grok', n: 1, response_format: 'url' })
    })
  })

  it('rejects conflicting, unsafe and excessive arguments before submitting', async () => {
    const invalid = [
      { transparent: true, background: 'opaque' }, { transparent: false, background: 'transparent' },
      { size: '1536x1024', omit_parameters: ['size'] }, { transparent: true, omit_parameters: ['background'] },
      { omit_parameters: ['model'] }, { n: 11 }, { n: 1.5 }, { timeout_seconds: 0 }, { output_compression: 101 },
      { extra_body: { prompt: 'overridden' } }, { extra_body: { authorization: 'secret' } },
      { extra_body: { nested: { callback_url: 'https://example.com' } } },
      { extra_body: JSON.parse('{"__proto__":{"polluted":true}}') }, { extra_body: { output_dir: 'elsewhere' } },
      { extra_body: { tags: Array(129).fill(0) } }, { extra_body: { custom: 'x'.repeat(16_385) } },
      { extra_body: { a: { b: { c: { d: { e: { f: 1 } } } } } } }, { extra_body: [] },
      { async: true, image_protocol: 'openai' }, { image_protocol: 'unknown' }, { response_format: 'raw' },
    ]
    await withImageGateway((_req, res) => res.end('{}'), async (env, requests) => {
      const results = await callServer([INIT, ...invalid.map((args, index) => tool('generate_image', { prompt: '原文', ...args }, index + 2))], env)
      for (const res of results.slice(1)) assert.equal(res.result.isError, true, JSON.stringify(res))
      assert.equal(requests.length, 0)
    })
  })

  it('respects off and returns structured suggestions instead of removing quality or transparency', async () => {
    for (const args of [{ response_format: 'b64_json', parameter_fallback: 'off' }, { quality: 'high', transparent: true }]) {
      await withImageGateway((_req, res) => {
        res.writeHead(422)
        res.end(JSON.stringify({ error: { message: 'unsupported parameter', param: args.quality ? 'quality' : 'response_format', supported_values: [args.quality ? 'medium' : 'url'] } }))
      }, async (env, requests) => {
        const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文', ...args })], env)
        assert.equal(res.result.isError, true)
        assert.equal(requests.length, 1)
        assert.equal(res.result.structuredContent.rejected_parameter, args.quality ? 'quality' : 'response_format')
        assert.deepEqual(res.result.structuredContent.suggested_arguments, args.quality ? { quality: 'medium' } : { response_format: 'url' })
      })
    }
  })

  it('learns observed formats only for the same provider, exact model and operation', async () => {
    await withImageGateway((req, res) => {
      if (req.method === 'POST' && req.body.response_format === 'b64_json') { res.writeHead(400); res.end(JSON.stringify({ error: 'only supports response_format=url' })) }
      else res.end(JSON.stringify({ data: [{ url: 'https://example.com/a.png' }] }))
    }, async (env, requests) => {
      const results = await callServer([INIT, tool('generate_image', { prompt: 'first' }), tool('generate_image', { prompt: 'second' }, 3),
        tool('list_providers', {}, 4), tool('generate_image', { prompt: 'third', model: 'other-image', provider_id: 'fixture' }, 5)], env)
      assert.deepEqual(requests.map(r => r.body.response_format), ['b64_json', 'url', 'url', 'b64_json', 'url'])
      assert.match(results.find(r => r.id === 4).result.content[0].text, /observed/)
      assert.equal(results.at(-1).result.isError, false)
    })
  })

  it('negotiates no more than once even when the gateway contradicts itself', async () => {
    await withImageGateway((req, res) => {
      res.writeHead(400)
      res.end(JSON.stringify({ error: `only supports response_format=${req.body.response_format === 'url' ? 'b64_json' : 'url'}` }))
    }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], env)
      assert.equal(res.result.isError, true)
      assert.equal(requests.length, 2)
    })
  })

  it('honors persisted protocol and response-format defaults with explicit per-call precedence', async () => {
    await withImageGateway((_req, res) => res.end(JSON.stringify({ data: [{ url: 'https://example.com/a.png' }] })), async (env, requests) => {
      const results = await callServer([INIT, tool('generate_image', { prompt: 'first' }), tool('generate_image', { prompt: 'second', image_protocol: 'openai', response_format: 'b64_json' }, 3)], env)
      assert.equal(results.at(-1).result.isError, false)
      assert.equal(requests[0].body.async, true)
      assert.equal(requests[0].body.response_format, 'url')
      assert.equal(requests[1].body.async, undefined)
      assert.equal(requests[1].body.response_format, 'b64_json')
    }, { imageProtocol: 'lupi', imageResponseFormat: 'url' })
  })

  for (const scenario of ['missing-id', 'bad-json', 'wrong-id', 'missing-task', 'unknown-status', 'invalid-terminal', 'get-503', 'connection-reset', 'body-timeout', 'post-500']) {
    it(`never re-submits or falls back after acceptance/uncertainty: ${scenario}`, async () => {
      let backup = 0
      await withImageGateway((req, res) => {
        if (req.url.startsWith('/backup')) { backup++; res.end(JSON.stringify({ data: [{ b64_json: PNG }] })); return }
        if (req.method === 'POST') {
          if (scenario === 'connection-reset') { res.destroy(); return }
          if (scenario === 'post-500') { res.writeHead(500); res.end(JSON.stringify({ error: 'temporary failure' })); return }
          res.writeHead(202)
          if (scenario === 'body-timeout') { res.flushHeaders(); res.write('{'); return }
          res.end(scenario === 'bad-json' ? '{' : JSON.stringify(scenario === 'missing-id' ? {} : { task_id: 'task-one' }))
          return
        }
        if (scenario === 'get-503') { res.writeHead(503); res.end('{}'); return }
        const task = imageTask(scenario === 'wrong-id' ? 'another-task' : 'task-one', scenario === 'unknown-status' ? 'completed' : 'success')
        if (scenario === 'invalid-terminal') task.terminal = false
        res.end(JSON.stringify({ items: scenario === 'missing-task' ? [] : [task], missing_ids: scenario === 'missing-task' ? ['task-one'] : [] }))
      }, async (env, requests) => {
        const config = JSON.parse(env.MEDIA_GEN_PROVIDERS_JSON)
        config.providers.push({ ...config.providers[0], id: 'backup', name: 'Backup', baseUrl: config.providers[0].baseUrl.replace('/v1', '/backup') })
        const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文', image_protocol: 'lupi', timeout_seconds: scenario.includes('timeout') || scenario === 'get-503' ? 0.15 : 3 })], {
          ...env, MEDIA_GEN_PROVIDERS_JSON: JSON.stringify(config), MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ fixture: 'fixture-key', backup: 'backup-key' }),
        })
        assert.equal(res.result.isError, true)
        assert.equal(requests.filter(r => r.method === 'POST').length, 1)
        assert.equal(backup, 0)
        assert.ok(['accepted', 'unknown'].includes(res.result.structuredContent.acceptance))
        if (!['missing-id', 'bad-json', 'connection-reset', 'body-timeout', 'post-500'].includes(scenario)) {
          assert.equal(res.result.structuredContent.task_id, 'task-one')
          assert.equal(res.result.structuredContent.next_action.tool, 'query_image_task')
        }
      })
    })
  }

  it('handles asynchronous multipart editing without treating the generic model name as a rejection', async () => {
    await withImageGateway((req, res) => {
      if (req.method === 'POST') { res.writeHead(202); res.end(JSON.stringify({ task_id: 'edit-task' })) }
      else res.end(JSON.stringify({ items: [imageTask('edit-task')], missing_ids: [] }))
    }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('edit_image', { prompt: '原样编辑', image_url: `data:image/png;base64,${PNG}`, image_protocol: 'lupi' })], env)
      assert.equal(res.result.isError, false)
      assert.equal(res.result.structuredContent.operation, 'edit')
      assert.equal(requests.filter(r => r.method === 'POST').length, 1)
      assert.match(requests[0].body, /name="response_format"\r\n\r\nurl/)
      assert.equal(requests[1].url, '/api/image-tasks?ids=edit-task')
    })
  })

  it('does not invent a polling protocol after an unexpected 202', async () => {
    await withImageGateway((_req, res) => { res.writeHead(202); res.end(JSON.stringify({ task_id: 'existing-task', status_url: 'https://attacker.example/query' })) }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], env)
      assert.equal(res.result.isError, true)
      assert.equal(res.result.structuredContent.task_id, 'existing-task')
      assert.equal(res.result.structuredContent.acceptance, 'accepted')
      assert.equal(requests.length, 1)
    })
  })

  it('preserves all partial results and task identity when downloads fail', async () => {
    const outputDir = await mkdtemp(join(tmpdir(), 'media-gen-task-download-'))
    try {
      await withImageGateway((req, res) => {
        if (req.method === 'POST') { res.writeHead(202); res.end(JSON.stringify({ task_id: 'partial' })); return }
        res.end(JSON.stringify({ items: [{ ...imageTask('partial', 'partial_success', [{ b64_json: PNG }, { url: 'http://127.0.0.1/private.png' }]), requested_count: 3, failed_count: 1 }], missing_ids: [] }))
      }, async (env, requests) => {
        const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文', n: 3, image_protocol: 'lupi', output_dir: outputDir })], env)
        assert.equal(res.result.isError, true)
        assert.equal(res.result.structuredContent.task_id, 'partial')
        assert.equal(res.result.structuredContent.last_status, 'partial_success')
        assert.equal(res.result.structuredContent.results.length, 2)
        assert.ok(res.result.structuredContent.results[0].saved_path)
        assert.match(res.result.structuredContent.results[1].download_error, /不允许访问内网/)
        assert.equal(requests.filter(r => r.method === 'POST').length, 1)
      })
    } finally { await rm(outputDir, { recursive: true, force: true }) }
  })

  it('uses bounded GET retries and polls queued/running with a controlled clock', async () => {
    const source = await readFile(SERVER_PATH, 'utf8')
    const polling = source.slice(source.indexOf('async function pollImageTask('), source.indexOf('async function runImageRequest('))
    const provider = { baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key' }
    const context = { task_id: 'clock-task', warnings: [] }
    let calls = 0
    let time = 0
    const statuses = [429, 503, 200, 200, 200]
    const states = ['queued', 'running', 'success']
    const scope = { signal: new AbortController().signal, remaining: () => 10000 - time, wait: async ms => { time += ms } }
    const result = await runInNewContext(`${polling}; pollImageTask(provider, context, scope)`, {
      provider, context, scope, URL,
      fetchProviderApiUrl: async () => { const status = statuses[calls++]; return { status, ok: status === 200 } },
      readJson: async res => res.ok ? { items: [imageTask('clock-task', states.shift(), states.length ? [] : [{ url: 'https://example.com/a.png' }])], missing_ids: [] } : {},
      publicImageError: error => String(error), pickError: (_data, fallback) => fallback,
      imageResults: results => results,
    })
    assert.equal(result.last_status, 'success')
    assert.equal(calls, 5)
    assert.equal(time, 5000)
  })

  it('allows cross-provider fallback only for a definite rejection and never when explicitly selected', async () => {
    await withImageGateway((req, res) => {
      if (req.url.startsWith('/backup')) res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
      else { res.writeHead(422); res.end(JSON.stringify({ error: { param: 'quality', message: 'quality unsupported' } })) }
    }, async (env, requests) => {
      const config = JSON.parse(env.MEDIA_GEN_PROVIDERS_JSON)
      config.providers.push({ ...config.providers[0], id: 'backup', baseUrl: config.providers[0].baseUrl.replace('/v1', '/backup') })
      const changedEnv = { ...env, MEDIA_GEN_PROVIDERS_JSON: JSON.stringify(config), MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ fixture: 'fixture-key', backup: 'backup-key' }) }
      const results = await callServer([INIT, tool('generate_image', { prompt: 'auto', quality: 'native' }), tool('generate_image', { prompt: 'explicit', quality: 'native', provider_id: 'fixture' }, 3)], changedEnv)
      assert.equal(results[1].result.isError, false)
      assert.equal(results[2].result.isError, true)
      assert.equal(requests.length, 3)
      assert.equal(requests.filter(r => r.url.startsWith('/backup')).length, 1)
      assert.ok(requests.every(r => r.body.quality === 'native'))
    })
  })

  it('does not follow a POST redirect with credentials or submit again', async () => {
    await withImageGateway((_req, res) => { res.writeHead(307, { location: '/v1/other' }); res.end('{}') }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], env)
      assert.equal(res.result.isError, true)
      assert.equal(res.result.structuredContent.acceptance, 'unknown')
      assert.equal(requests.length, 1)
    })
  })

  it('uses one idempotency key for format negotiation and a new key for a new task', async () => {
    await withImageGateway((req, res) => {
      if (req.body.response_format === 'b64_json') { res.writeHead(400); res.end(JSON.stringify({ error: 'only supports response_format=url' })) }
      else res.end(JSON.stringify({ data: [{ url: 'https://example.com/a.png' }] }))
    }, async (env, requests) => {
      await callServer([INIT, tool('generate_image', { prompt: 'one', image_protocol: 'lupi', response_format: 'b64_json' }), tool('generate_image', { prompt: 'two', image_protocol: 'lupi', response_format: 'b64_json' }, 3)], env)
      assert.equal(requests.length, 4)
      assert.equal(requests[0].headers['idempotency-key'], requests[1].headers['idempotency-key'])
      assert.equal(requests[2].headers['idempotency-key'], requests[3].headers['idempotency-key'])
      assert.notEqual(requests[0].headers['idempotency-key'], requests[2].headers['idempotency-key'])
    })
  })

  it('does not treat a wrapped upstream timeout mentioning a parameter as a validation rejection', async () => {
    await withImageGateway((_req, res) => {
      res.writeHead(400)
      res.end(JSON.stringify({ error: { code: 'upstream_timeout', message: 'timeout while producing response_format=b64_json', param: 'response_format', supported_values: ['url'] } }))
    }, async (env, requests) => {
      const config = JSON.parse(env.MEDIA_GEN_PROVIDERS_JSON)
      config.providers.push({ ...config.providers[0], id: 'backup' })
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], { ...env,
        MEDIA_GEN_PROVIDERS_JSON: JSON.stringify(config), MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ fixture: 'fixture-key', backup: 'backup-key' }) })
      assert.equal(res.result.isError, true)
      assert.equal(res.result.structuredContent.acceptance, 'unknown')
      assert.equal(requests.length, 1)
    })
  })

  it('recovers an explicitly chosen model task even without configured image defaults', async () => {
    await withImageGateway((req, res) => {
      if (req.method === 'POST') { res.writeHead(202); res.end(JSON.stringify({ task_id: 'override-task' })) }
      else res.end(JSON.stringify({ items: [imageTask('override-task')], missing_ids: [] }))
    }, async (env, requests) => {
      const results = await callServer([INIT, tool('generate_image', { prompt: '原文', provider_id: 'fixture', model: 'image-2.6', image_protocol: 'lupi' }),
        tool('query_image_task', { task_id: 'override-task', provider_id: 'fixture', image_protocol: 'lupi' }, 3)], env)
      assert.equal(results.at(-1).result.isError, false, JSON.stringify(results.at(-1)))
      assert.equal(requests.filter(r => r.method === 'POST').length, 1)
      assert.equal(requests.filter(r => r.method === 'GET').length, 2)
    }, { models: { videoGeneration: 'video-model' } })
  })

  it('retains GET /v1 model discovery and continues after a provider error', async () => {
    await withImageGateway((req, res) => {
      if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'fixture-image' }] }))
      else { res.writeHead(req.url === '/models' ? 404 : 503); res.end(JSON.stringify({ error: 'model catalog unavailable' })) }
    }, async (env, requests) => {
      const config = JSON.parse(env.MEDIA_GEN_PROVIDERS_JSON)
      const base = config.providers[0].baseUrl.replace('/v1', '')
      config.providers = [{ ...config.providers[0], baseUrl: `${base}/unavailable` }, { ...config.providers[0], id: 'working', baseUrl: base }]
      const res = await callAndGetResult([INIT, tool('list_models')], { ...env, MEDIA_GEN_PROVIDERS_JSON: JSON.stringify(config), MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ fixture: 'fixture-key', working: 'working-key' }) })
      assert.equal(res.result.isError, false, JSON.stringify(res))
      assert.match(res.result.content[0].text, /fixture-image/)
      assert.match(res.result.content[0].text, /model catalog unavailable/)
      assert.deepEqual(requests.map(r => r.url), ['/unavailable/models', '/models', '/v1/models'])
    })
  })

  it('keeps query schema errors GET-only and does not leak a reflected provider key', async () => {
    await withImageGateway((_req, res) => { res.writeHead(400); res.end(JSON.stringify({ error: { message: 'fixture-key is secret', param: 'quality', supported_values: ['fixture-key'] } })) }, async (env) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], env)
      assert.equal(JSON.stringify(res).includes('fixture-key'), false)
    })
    await withImageGateway((_req, res) => res.end('{'), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('query_image_task', { task_id: 'existing', provider_id: 'fixture', image_protocol: 'lupi' })], env)
      assert.equal(res.result.isError, true)
      assert.equal(requests.length, 1)
      assert.equal(requests[0].method, 'GET')
      assert.equal(res.result.structuredContent.task_id, 'existing')
    })
  })

  it('query_image_task is GET-only, encodes task IDs, and keeps terminal failures', async () => {
    await withImageGateway((_req, res) => res.end(JSON.stringify({ items: [{ ...imageTask('id&other=bad', 'failed', []), public_error: 'review rejected' }], missing_ids: [] })), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('query_image_task', { task_id: 'id&other=bad', provider_id: 'fixture', image_protocol: 'lupi' })], env)
      assert.equal(res.result.isError, true)
      assert.equal(requests.length, 1)
      assert.equal(requests[0].method, 'GET')
      assert.equal(new URL(requests[0].url, 'http://fixture').searchParams.get('ids'), 'id&other=bad')
      assert.equal(res.result.structuredContent.last_status, 'failed')
      assert.match(res.result.structuredContent.error, /review rejected/)
    })
  })
})

describe('media-gen MCP server', () => {
  it('responds to initialize', async () => {
    const results = await callServer([INIT])
    assert.equal(results[0].id, 1)
    assert.equal(results[0].result.protocolVersion, '2024-11-05')
    assert.equal(results[0].result.serverInfo.name, 'media-gen')
  })

  it('runs from a standalone directory without package dependencies', async () => {
    const standaloneDir = await mkdtemp(join(tmpdir(), 'media-gen-standalone-'))
    const standaloneServer = join(standaloneDir, 'media-gen-server.mjs')
    try {
      await copyFile(SERVER_PATH, standaloneServer)
      const results = await callServer([INIT, NOTIFY, listTools()], {}, standaloneServer)

      assert.equal(results[0].result.serverInfo.name, 'media-gen')
      assert.deepEqual(results[1].result.tools.map(tool => tool.name), [
        'generate_image', 'edit_image', 'query_image_task', 'generate_video', 'edit_video',
        'extend_video', 'list_providers', 'list_models',
      ])
    } finally {
      await rm(standaloneDir, { recursive: true, force: true })
    }
  })

  it('returns 8 tools on tools/list', async () => {
    const res = await callAndGetResult([INIT, NOTIFY, listTools()])
    const toolNames = res.result.tools.map(t => t.name)
    assert.deepEqual(toolNames, ['generate_image', 'edit_image', 'query_image_task', 'generate_video', 'edit_video', 'extend_video', 'list_providers', 'list_models'])
  })

  it('exposes provider and model selection for image tools', async () => {
    const res = await callAndGetResult([INIT, NOTIFY, listTools()])
    for (const name of ['generate_image', 'edit_image']) {
      const imageTool = res.result.tools.find(t => t.name === name)
      assert.equal(imageTool.inputSchema.properties.provider_index.type, 'integer')
      assert.equal(imageTool.inputSchema.properties.provider_index.minimum, 0)
      assert.equal(imageTool.inputSchema.properties.model.type, 'string')
    }
  })

  describe('dynamic provider configuration', () => {
    it('fails closed when the new provider JSON exists but is invalid', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers')], { ...P1_ENV, MEDIA_GEN_PROVIDERS_JSON: '{' })
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('没有可用的 provider'))
    })

    it('accepts configured localhost/private provider URLs and reports stable IDs and per-tool models', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers')], CONFIG_ENV)
      const text = res.result.content[0].text
      assert.ok(text.includes('provider_id: video-provider'))
      assert.ok(text.includes('http://localhost:9/v1'))
      assert.ok(text.includes('http://127.0.0.1:1/v1'))
      assert.ok(text.includes('imageGeneration'))
    })

    it('keeps indexes order-dependent while provider_id remains stable and validates both selectors', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: 'cat', provider_index: 0, provider_id: 'image-provider' })], CONFIG_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('same provider'))
    })

    it('image fallback only considers enabled providers with the corresponding model', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: 'cat' })], CONFIG_ENV)
      const text = res.result.content[0].text
      assert.ok(text.includes('Image'))
      assert.ok(!text.includes('Video:'))
      assert.ok(!text.includes('Disabled'))
    })

    it('video accepts provider_id and uses its video-generation model', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_video', { prompt: 'cat', provider_id: 'video-provider' })], CONFIG_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(!res.result.content[0].text.includes('requires provider_index'))
    })
  })

  describe('list_providers', () => {
    it('shows configured provider with capabilities', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], P1_ENV)
      const text = res.result.content[0].text
      assert.ok(text.includes('TestProvider'))
      assert.ok(text.includes('test-model'))
      assert.ok(text.includes('capabilities'))
    })

    it('shows error when no providers configured', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: 'test' })])
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('没有可用的 provider'))
    })

    it('shows multiple providers in priority order', async () => {
      const env = {
        MEDIA_GEN_P1_NAME: 'P1', MEDIA_GEN_P1_BASE_URL: 'https://p1.example.com/v1',
        MEDIA_GEN_P1_API_KEY: 'sk-1', MEDIA_GEN_P1_MODEL: 'model-1',
        MEDIA_GEN_P2_NAME: 'P2', MEDIA_GEN_P2_BASE_URL: 'https://p2.example.com/v1',
        MEDIA_GEN_P2_API_KEY: 'sk-2', MEDIA_GEN_P2_MODEL: 'model-2',
      }
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], env)
      const text = res.result.content[0].text
      assert.ok(text.includes('0. P1'))
      assert.ok(text.includes('1. P2'))
    })
  })

  describe('generate_image', () => {
    it('exposes Grok image aspect ratio and resolution parameters', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, listTools()])
      const imageTool = res.result.tools.find(t => t.name === 'generate_image')
      assert.ok(imageTool.inputSchema.properties.aspect_ratio.enum.includes('16:9'))
      assert.deepEqual(imageTool.inputSchema.properties.resolution.enum, ['1k', '2k'])
    })

    it('rejects model override without a provider index', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: 'cat', model: 'other-model' })], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('provider_index'))
    })

    it('rejects an invalid provider index before making a request', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: 'cat', provider_index: 9 })], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('Invalid provider_index'))
    })

    it('rejects empty prompt', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: '' })], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('prompt is required'))
    })

    it('rejects whitespace-only prompt', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: '   ' })], P1_ENV)
      assert.equal(res.result.isError, true)
    })

    it('reports unsupported size without silently changing it', async () => {
      await withImageGateway((_req, res) => {
        res.writeHead(422)
        res.end(JSON.stringify({ error: { message: 'size may not be supported', param: 'size', supported_values: ['1024x1024'] } }))
      }, async (env, requests) => {
        const res = await callAndGetResult([INIT, tool('generate_image', { prompt: 'cat', size: '999x999' })], env)
        assert.equal(res.result.isError, true)
        assert.equal(res.result.structuredContent.rejected_parameter, 'size')
        assert.equal(requests.length, 1)
        assert.equal(requests[0].body.size, '999x999')
      })
    })
  })

  describe('generate_video', () => {
    it('requires an explicit provider index', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_video', { prompt: 'cat' })], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('provider_index'))
    })

    it('rejects empty prompt', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('generate_video', { prompt: '', provider_index: 0 })], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('prompt'))
    })

    it('exposes separate Grok and Agnes image-to-video parameters', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, listTools()])
      const videoTool = res.result.tools.find(t => t.name === 'generate_video')
      assert.equal(videoTool.inputSchema.properties.image_url.type, 'string')
      assert.equal(videoTool.inputSchema.properties.image.type, 'string')
    })

    it('declares Grok duration bounds in the tool schema', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, listTools()])
      const videoTool = res.result.tools.find(t => t.name === 'generate_video')
      assert.equal(videoTool.inputSchema.properties.duration.minimum, 1)
      assert.equal(videoTool.inputSchema.properties.duration.maximum, 15)
    })
  })

  describe('edit_video', () => {
    it('requires prompt, video_url, and provider_index', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_video', {})], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('prompt'))
    })

    it('exposes provider and model selection', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, listTools()])
      const editTool = res.result.tools.find(t => t.name === 'edit_video')
      assert.equal(editTool.inputSchema.properties.provider_index.type, 'integer')
      assert.equal(editTool.inputSchema.properties.model.type, 'string')
    })
  })

  describe('extend_video', () => {
    it('requires prompt, video_url, and provider_index', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('extend_video', {})], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('prompt'))
    })

    it('declares extension duration bounds', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, listTools()])
      const extendTool = res.result.tools.find(t => t.name === 'extend_video')
      assert.equal(extendTool.inputSchema.properties.duration.minimum, 1)
      assert.equal(extendTool.inputSchema.properties.duration.maximum, 10)
    })
  })

  describe('edit_image', () => {
    it('rejects a precisely known non-editing model without submitting', async () => {
      await withImageGateway((_req, res) => res.end('{}'), async (env, requests) => {
        const res = await callAndGetResult([INIT, tool('edit_image', { prompt: 'test', image_url: `data:image/png;base64,${PNG}` })], env)
        assert.equal(res.result.isError, true)
        assert.match(res.result.content[0].text, /None of the configured providers support image editing/)
        assert.equal(requests.length, 0)
      }, { models: { imageGeneration: 'dall-e-3', imageEditing: 'dall-e-3' } })
    })

    it('rejects empty prompt', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: '', image_url: 'https://example.com/img.png' })], P1_ENV)
      assert.equal(res.result.isError, true)
    })

    it('rejects missing image_url', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test' })], P1_ENV)
      assert.equal(res.result.isError, true)
    })

    describe('image_path', () => {
      async function withTempFile(name, bytes, fn) {
        const dir = await mkdtemp(join(tmpdir(), 'media-gen-ref-'))
        const file = join(dir, name)
        await writeFile(file, bytes)
        try { return await fn(file) } finally { await rm(dir, { recursive: true, force: true }) }
      }

      it('submits a local PNG reference as multipart image', async () => {
        await withImageGateway((_req, res) => res.end(JSON.stringify({ data: [{ b64_json: PNG }] })), async (env, requests) => {
          await withTempFile('ref.png', Buffer.from(PNG, 'base64'), async file => {
            const res = await callAndGetResult([INIT, tool('edit_image', { prompt: '原样编辑', image_path: file })], env)
            assert.equal(res.result.isError, false, JSON.stringify(res))
            assert.equal(requests.length, 1)
            assert.equal(requests[0].url, '/v1/images/edits')
            assert.match(requests[0].body, /name="image"; filename="reference\.png"/)
          })
        })
      })

      it('rejects providing both image_url and image_path without submitting', async () => {
        await withImageGateway((_req, res) => res.end('{}'), async (env, requests) => {
          await withTempFile('ref.png', Buffer.from(PNG, 'base64'), async file => {
            const res = await callAndGetResult([INIT, tool('edit_image', { prompt: 'test', image_path: file, image_url: `data:image/png;base64,${PNG}` })], env)
            assert.equal(res.result.isError, true)
            assert.match(res.result.content[0].text, /exactly one of image_url or image_path/)
            assert.equal(requests.length, 0)
          })
        })
      })

      it('rejects a relative image_path without submitting', async () => {
        await withImageGateway((_req, res) => res.end('{}'), async (env, requests) => {
          const res = await callAndGetResult([INIT, tool('edit_image', { prompt: 'test', image_path: 'ref.png' })], env)
          assert.equal(res.result.isError, true)
          assert.match(res.result.content[0].text, /绝对路径/)
          assert.equal(requests.length, 0)
        })
      })

      it('rejects a non-image extension without submitting', async () => {
        await withImageGateway((_req, res) => res.end('{}'), async (env, requests) => {
          await withTempFile('secrets.txt', Buffer.from('not an image'), async file => {
            const res = await callAndGetResult([INIT, tool('edit_image', { prompt: 'test', image_path: file })], env)
            assert.equal(res.result.isError, true)
            assert.match(res.result.content[0].text, /仅支持/)
            assert.equal(requests.length, 0)
          })
        })
      })

      it('rejects a file whose signature does not match its extension', async () => {
        await withImageGateway((_req, res) => res.end('{}'), async (env, requests) => {
          await withTempFile('fake.webp', Buffer.from(PNG, 'base64'), async file => {
            const res = await callAndGetResult([INIT, tool('edit_image', { prompt: 'test', image_path: file })], env)
            assert.equal(res.result.isError, true)
            assert.match(res.result.content[0].text, /内容与扩展名不符/)
            assert.equal(requests.length, 0)
          })
        })
      })
    })
  })

  describe('SSRF protection', () => {
    const GPT_ENV = {
      MEDIA_GEN_P1_NAME: 'GPT', MEDIA_GEN_P1_BASE_URL: 'https://api.openai.com/v1',
      MEDIA_GEN_P1_API_KEY: 'sk-test', MEDIA_GEN_P1_MODEL: 'gpt-image-2',
    }

    it('blocks IPv4 private 169.254.x.x', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://169.254.169.254/latest/meta-data/' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks IPv6 [::1]', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://[::1]:8080/internal' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks the unspecified IPv6 address', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://[::]:8080/internal' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks hexadecimal IPv4-mapped IPv6 loopback', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://[::ffff:7f00:1]:8080/internal' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks hexadecimal IPv4-mapped IPv6 private ranges', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://[::ffff:a00:1]:8080/internal' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks fully expanded IPv4-mapped IPv6 loopback', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://[0:0:0:0:0:ffff:7f00:1]:8080/internal' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks fully expanded IPv4-mapped metadata addresses', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://[0:0:0:0:0:ffff:a9fe:a9fe]/latest/meta-data/' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks ftp:// protocol', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'ftp://evil.com/file' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许的协议'))
    })

    it('blocks 192.168.x.x', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('edit_image', { prompt: 'test', image_url: 'http://192.168.1.1/admin' })], GPT_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
    })

    it('blocks the full IPv4 loopback range', async () => {
      const env = {
        MEDIA_GEN_P1_NAME: 'Loopback', MEDIA_GEN_P1_BASE_URL: 'http://127.0.0.2:8080/v1',
        MEDIA_GEN_P1_API_KEY: 'sk-test', MEDIA_GEN_P1_MODEL: 'test-model',
      }
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], env)
      assert.ok(res.result.content[0].text.includes('没有可用的 provider'))
    })

    it('allows a dynamic private provider API while keeping returned media URLs protected', async () => {
      let receivedRequest
      const providerServer = createServer((req, res) => {
        let body = ''
        req.setEncoding('utf8')
        req.on('data', chunk => { body += chunk })
        req.on('end', () => {
          receivedRequest = { url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: [{ url: 'http://127.0.0.1/private-output.png' }] }))
        })
      })
      await new Promise((resolve, reject) => {
        providerServer.once('error', reject)
        providerServer.listen(0, '127.0.0.1', resolve)
      })
      const outputDir = await mkdtemp(join(tmpdir(), 'media-gen-private-output-'))
      try {
        const { port } = providerServer.address()
        const env = {
          MEDIA_GEN_PROVIDERS_JSON: JSON.stringify({ schemaVersion: 2, providers: [{
            id: 'local', name: 'Local', enabled: true, apiFormat: 'openai_compatible',
            baseUrl: `http://127.0.0.1:${port}/v1`, models: { imageGeneration: 'local-image' },
          }] }),
          MEDIA_GEN_PROVIDER_SECRETS_JSON: JSON.stringify({ local: 'local-key' }),
        }
        const res = await callAndGetResult([INIT, NOTIFY, tool('generate_image', { prompt: 'cat', provider_id: 'local', output_dir: outputDir })], env)
        assert.equal(receivedRequest.url, '/v1/images/generations')
        assert.equal(receivedRequest.authorization, 'Bearer local-key')
        assert.equal(receivedRequest.body.prompt, 'cat')
        assert.equal(res.result.isError, true)
        assert.ok(res.result.content[0].text.includes('不允许访问内网地址'))
      } finally {
        await new Promise(resolve => providerServer.close(resolve))
        await rm(outputDir, { recursive: true, force: true })
      }
    })
  })

  describe('model capabilities', () => {
    it('recognizes Grok image and edit models', async () => {
      const env = {
        MEDIA_GEN_P1_NAME: 'Grok Edit', MEDIA_GEN_P1_BASE_URL: 'https://example.com/v1',
        MEDIA_GEN_P1_API_KEY: 'sk-test', MEDIA_GEN_P1_MODEL: 'grok-imagine-edit',
      }
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], env)
      assert.ok(res.result.content[0].text.includes('supports edit'))
    })

    it('matches exact model name', async () => {
      const env = {
        MEDIA_GEN_P1_NAME: 'GPT', MEDIA_GEN_P1_BASE_URL: 'https://api.openai.com/v1',
        MEDIA_GEN_P1_API_KEY: 'sk-test', MEDIA_GEN_P1_MODEL: 'gpt-image-2',
      }
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], env)
      const text = res.result.content[0].text
      assert.ok(text.includes('supports edit'))
      assert.ok(text.includes('supports transparent'))
      assert.ok(text.includes('max n: 10'))
    })

    it('matches prefix for extended model names', async () => {
      const env = {
        MEDIA_GEN_P1_NAME: 'GPT', MEDIA_GEN_P1_BASE_URL: 'https://api.openai.com/v1',
        MEDIA_GEN_P1_API_KEY: 'sk-test', MEDIA_GEN_P1_MODEL: 'gpt-image-2-turbo',
      }
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], env)
      const text = res.result.content[0].text
      assert.ok(text.includes('supports edit'))
    })

    it('returns unknown for unrecognized models', async () => {
      const env = {
        MEDIA_GEN_P1_NAME: 'Custom', MEDIA_GEN_P1_BASE_URL: 'https://example.com/v1',
        MEDIA_GEN_P1_API_KEY: 'sk-test', MEDIA_GEN_P1_MODEL: 'my-custom-model',
      }
      const res = await callAndGetResult([INIT, NOTIFY, tool('list_providers', {})], env)
      const text = res.result.content[0].text
      assert.ok(text.includes('unknown'))
    })
  })

  describe('unknown tool', () => {
    it('returns error for unknown tool name', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, tool('nonexistent_tool', {})], P1_ENV)
      assert.equal(res.result.isError, true)
      assert.ok(res.result.content[0].text.includes('Unknown tool'))
    })
  })

  describe('ping', () => {
    it('responds to ping', async () => {
      const res = await callAndGetResult([INIT, NOTIFY, { jsonrpc: '2.0', id: 2, method: 'ping', params: {} }])
      assert.deepEqual(res.result, {})
    })
  })
})

describe('base URL /v1 fallback regressions', () => {
  const HTML = '<!doctype html><html><head><title>Gateway</title></head><body>app</body></html>'
  const sendHtml = (res, status = 200) => { res.setHeader('content-type', 'text/html'); res.writeHead(status); res.end(HTML) }
  const withoutV1 = env => {
    const config = JSON.parse(env.MEDIA_GEN_PROVIDERS_JSON)
    config.providers[0].baseUrl = config.providers[0].baseUrl.replace(/\/v1$/, '')
    return { ...env, MEDIA_GEN_PROVIDERS_JSON: JSON.stringify(config) }
  }

  it('list_models retries /v1/models when /models answers 200 with an HTML page', async () => {
    await withImageGateway((req, res) => {
      if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'fixture-image' }] }))
      else sendHtml(res)
    }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('list_models')], withoutV1(env))
      assert.equal(res.result.isError, false, JSON.stringify(res))
      assert.match(res.result.content[0].text, /fixture-image/)
      assert.deepEqual(requests.map(r => r.url), ['/models', '/v1/models'])
    })
  })

  it('list_models reports an HTML page as a failure instead of zero models', async () => {
    await withImageGateway((_req, res) => sendHtml(res), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('list_models')], env)
      assert.match(JSON.stringify(res), /非 JSON/)
      assert.doesNotMatch(res.result.content[0].text, /\(0 models/)
      assert.deepEqual(requests.map(r => r.url), ['/v1/models'])
    })
  })

  it('generate_image adds /v1 once when the gateway answers with an HTML page', async () => {
    await withImageGateway((req, res) => {
      if (req.url === '/v1/images/generations') res.end(JSON.stringify({ data: [{ url: 'https://example.com/generated.png' }] }))
      else sendHtml(res)
    }, async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], withoutV1(env))
      assert.equal(res.result.isError, false, JSON.stringify(res))
      assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.url), ['/images/generations', '/v1/images/generations'])
      assert.match(JSON.stringify(res.result.structuredContent.warnings), /补 \/v1/)
    })
  })

  it('generate_image does not add /v1 or resubmit after a 5xx HTML page', async () => {
    await withImageGateway((_req, res) => sendHtml(res, 503), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], withoutV1(env))
      assert.equal(res.result.isError, true)
      assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.url), ['/images/generations'])
    })
  })

  it('generate_image reports an HTML page clearly when baseUrl already ends with /v1', async () => {
    await withImageGateway((_req, res) => sendHtml(res, 404), async (env, requests) => {
      const res = await callAndGetResult([INIT, tool('generate_image', { prompt: '原文' })], env)
      assert.equal(res.result.isError, true)
      assert.match(JSON.stringify(res), /返回了网页/)
      assert.equal(requests.filter(r => r.method === 'POST').length, 1)
    })
  })

  it('keeps error text intact when the provider API key is empty', async () => {
    const source = await readFile(SERVER_PATH, 'utf8')
    const pick = name => source.match(new RegExp(`function ${name}\\([\\s\\S]*?\\r?\\n\\}`))[0]
    const { publicImageError } = runInNewContext(`${pick('redactSecret')}\n${pick('publicImageError')}\n({ publicImageError })`)
    assert.equal(publicImageError(new Error('HTTP 404 route not found'), { apiKey: '' }), 'HTTP 404 route not found')
    assert.equal(publicImageError('bad key sk-123 rejected', { apiKey: 'sk-123' }), 'bad key [redacted] rejected')
  })
})
