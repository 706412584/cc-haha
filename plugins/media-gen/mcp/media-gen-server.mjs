#!/usr/bin/env node

/**
 * media-gen MCP Server
 *
 * Multi-provider image generation with automatic fallback.
 * Supports any OpenAI-compatible /v1/images/generations endpoint.
 * Zero external dependencies — uses Node.js built-in fetch + raw JSON-RPC over stdio.
 *
 * Compatible providers: Agnes, GPT-image-2, Gemini image, nano-banana, DALL-E,
 * Flux, Stable Diffusion, and any OpenAI-compatible relay (New API / OneAPI style).
 */

import { createInterface } from 'readline'
import { randomUUID } from 'crypto'
import { lookup } from 'dns/promises'
import { isIP } from 'net'
import http from 'http'
import https from 'https'
import { Readable } from 'stream'
import { setTimeout as delay } from 'timers/promises'
import { mkdir, readFile, stat, writeFile } from 'fs/promises'
import path from 'path'
import { pathToFileURL } from 'url'

// ─── Config ───────────────────────────────────────────────────────────────────

function isUnset(val) {
  return !val || val.trim() === '' || val.startsWith('${user_config.')
}

function expandIpv6(address) {
  const h = address.toLowerCase()
  const [leftRaw, rightRaw] = h.split('::')
  if (h.split('::').length > 2) return null
  const left = leftRaw ? leftRaw.split(':') : []
  const right = rightRaw ? rightRaw.split(':') : []
  if (right.at(-1)?.includes('.')) {
    const octets = right.pop().split('.').map(Number)
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
    right.push(((octets[0] << 8) | octets[1]).toString(16), ((octets[2] << 8) | octets[3]).toString(16))
  }
  const missing = 8 - left.length - right.length
  if ((h.includes('::') && missing < 1) || (!h.includes('::') && missing !== 0)) return null
  const groups = [...left, ...Array(missing).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return groups.map((group) => Number.parseInt(group, 16))
}

function ipv4FromMappedIpv6(address) {
  const groups = expandIpv6(address)
  if (!groups || groups.slice(0, 5).some((group) => group !== 0) || groups[5] !== 0xffff) return null
  const high = groups[6]
  const low = groups[7]
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

function isPrivateHostname(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const mappedIpv4 = ipv4FromMappedIpv6(h)
  if (mappedIpv4) return isPrivateHostname(mappedIpv4)
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h.startsWith('127.') ||
    h.startsWith('169.254.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
    /^198\.(1[89])\./.test(h) ||
    /^(22[4-9]|23\d)\./.test(h) ||
    /^24[0-9]\./.test(h) ||
    /^25[0-5]\./.test(h)
  ) return true
  if (
    h === '::' ||
    h === '::1' ||
    h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb') ||
    h.startsWith('fc') || h.startsWith('fd')
  ) return true
  return false
}

async function resolvePublicAddresses(urlString, label, signal) {
  signal?.throwIfAborted()
  const parsed = new URL(urlString)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label}: 不允许的协议 ${parsed.protocol}。仅支持 http/https。`)
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (isPrivateHostname(hostname)) {
    throw new Error(`${label}: 不允许访问内网地址 ${hostname}`)
  }
  const literalFamily = isIP(hostname)
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await withAbort(lookup(hostname, { all: true, verbatim: true }), signal)
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateHostname(address))) {
    throw new Error(`${label}: 域名解析到不允许的内网地址`)
  }
  return { parsed, hostname, addresses }
}

function fetchPinnedUrl(urlString, init, timeoutMs, hostname, addresses) {
  const parsed = new URL(urlString)
  const transport = parsed.protocol === 'https:' ? https : http
  const headers = Object.fromEntries(new Headers(init?.headers).entries())
  return new Promise((resolve, reject) => {
    const request = transport.request(parsed, {
      method: init?.method ?? 'GET',
      headers,
      lookup(requestedHostname, options, callback) {
        if (requestedHostname.toLowerCase() !== hostname.toLowerCase()) {
          callback(new Error('DNS hostname changed after validation'))
          return
        }
        if (options?.all) callback(null, addresses)
        else callback(null, addresses[0].address, addresses[0].family)
      },
      signal: init?.signal,
    }, response => {
      const responseHeaders = new Headers()
      for (const [name, value] of Object.entries(response.headers)) {
        if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item)
        else if (value !== undefined) responseHeaders.set(name, value)
      }
      resolve(new Response(Readable.toWeb(response), {
        status: response.statusCode ?? 500,
        statusText: response.statusMessage,
        headers: responseHeaders,
      }))
    })
    request.setTimeout(timeoutMs, () => request.destroy(new Error('Request timed out')))
    request.once('error', reject)
    if (init?.body) request.write(init.body)
    request.end()
  })
}

function hasSensitiveHeaders(headers) {
  const normalized = new Headers(headers)
  return normalized.has('authorization') || normalized.has('cookie') || normalized.has('proxy-authorization')
}

async function fetchWithSafeRedirects(urlString, init, timeoutMs, label, performRequest) {
  let currentUrl = urlString
  const authenticated = hasSensitiveHeaders(init?.headers)
  for (let redirects = 0; redirects <= 5; redirects++) {
    const parsed = new URL(currentUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`${label}: 不允许的协议 ${parsed.protocol}。仅支持 http/https。`)
    }
    const res = await performRequest(currentUrl, { ...init, redirect: 'manual' }, timeoutMs)
    if (![301, 302, 303, 307, 308].includes(res.status)) return res
    const location = res.headers.get('location')
    if (!location) throw new Error(`${label}: 重定向响应缺少 Location`)
    const nextUrl = new URL(location, currentUrl)
    if (parsed.protocol === 'https:' && nextUrl.protocol !== 'https:') {
      throw new Error(`${label}: 不允许 HTTPS 降级重定向`)
    }
    if (authenticated && nextUrl.origin !== parsed.origin) {
      throw new Error(`${label}: 认证请求不允许跨源重定向`)
    }
    currentUrl = nextUrl.href
  }
  throw new Error(`${label}: 重定向次数超过限制`)
}

async function fetchSafeUrl(urlString, init, timeoutMs, label = 'provider_url') {
  return fetchWithSafeRedirects(urlString, init, timeoutMs, label, async (currentUrl, requestInit, requestTimeoutMs) => {
    const { hostname, addresses } = await resolvePublicAddresses(currentUrl, label, requestInit?.signal)
    return fetchPinnedUrl(currentUrl, requestInit, requestTimeoutMs, hostname, addresses)
  })
}

async function fetchProviderApiUrl(urlString, init, timeoutMs) {
  return fetchWithSafeRedirects(urlString, init, timeoutMs, 'provider_url', fetchWithTimeout)
}

const MODEL_CAPABILITIES = {
  // Agnes image models
  'agnes-image-2.1-flash': { sizes: ['512x512', '768x768', '1024x1024'], edit: false, transparent: false, maxN: 4, format: 'url' },
  'agnes-image-2.0-flash': { sizes: ['512x512', '768x768', '1024x1024'], edit: false, transparent: false, maxN: 4, format: 'url' },
  // Grok Imagine models
  'grok-imagine-image-quality': { sizes: ['1024x1024'], edit: false, transparent: false, maxN: 1, format: 'url' },
  'grok-imagine-image': { sizes: ['1024x1024'], edit: false, transparent: false, maxN: 1, format: 'url' },
  'grok-imagine-edit': { sizes: ['1024x1024'], edit: true, transparent: false, maxN: 1, format: 'url' },
  // GPT image models
  'gpt-image-2': { sizes: ['1024x1024', '1536x1024', '1024x1536', 'auto'], edit: true, transparent: true, maxN: 10, format: 'b64_json', notes: 'size must be multiple of 16, max 3840px' },
  'gpt-image-1': { sizes: ['1024x1024', '1536x1024', '1024x1536', '256x256', '512x512', 'auto'], edit: true, transparent: true, maxN: 10, format: 'b64_json' },
  // DALL-E models
  'dall-e-3': { sizes: ['1024x1024', '1792x1024', '1024x1792'], edit: false, transparent: false, maxN: 1, format: 'url' },
  'dall-e-2': { sizes: ['256x256', '512x512', '1024x1024'], edit: true, transparent: false, maxN: 10, format: 'url' },
  // Gemini image
  'gemini-2.5-flash-image-preview': { sizes: ['1024x1024', '512x512', '1536x1536'], edit: true, transparent: false, maxN: 4, format: 'b64_json' },
  'gemini-2.0-flash-exp-media-generation': { sizes: ['1024x1024', '512x512'], edit: false, transparent: false, maxN: 4, format: 'b64_json' },
  // Flux models
  'flux-schnell': { sizes: ['512x512', '768x768', '1024x1024', '1536x1024', '1024x1536'], edit: false, transparent: false, maxN: 4, format: 'url' },
  'flux-pro': { sizes: ['512x512', '768x768', '1024x1024', '1536x1024', '1024x1536'], edit: false, transparent: true, maxN: 4, format: 'url' },
  // Stable Diffusion
  'stable-diffusion-xl': { sizes: ['512x512', '768x768', '1024x1024'], edit: true, transparent: false, maxN: 4, format: 'url' },
}

function getModelCapabilities(model) {
  // 1. Exact match
  if (MODEL_CAPABILITIES[model]) return MODEL_CAPABILITIES[model]
  // 2. Prefix match: known model name is prefix of user's model (e.g. "gpt-image-2-turbo" starts with "gpt-image-2")
  const lower = model.toLowerCase()
  for (const [key, caps] of Object.entries(MODEL_CAPABILITIES)) {
    if (lower.startsWith(key)) return caps
  }
  // 3. Contains match: user's model contains known name (e.g. "my-gpt-image-2-fork" contains "gpt-image-2")
  for (const [key, caps] of Object.entries(MODEL_CAPABILITIES)) {
    if (lower.includes(key)) return caps
  }
  // 4. Pattern-based defaults
  if (/image/i.test(lower)) return { sizes: ['512x512', '1024x1024'], edit: false, transparent: false, maxN: 4, format: 'url' }
  // Unknown
  return null
}

function validateProviderUrl(baseUrl) {
  const cleanedUrl = baseUrl.replace(/\/+$/, '')
  const parsed = new URL(cleanedUrl)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('不允许的 provider URL')
  return cleanedUrl
}

function loadProviderFromEnv(prefix, index) {
  const name = process.env[`${prefix}_NAME`]
  const baseUrl = process.env[`${prefix}_BASE_URL`]
  const apiKey = process.env[`${prefix}_API_KEY`]
  const model = process.env[`${prefix}_MODEL`]
  if (isUnset(baseUrl) || isUnset(apiKey) || isUnset(model)) return null
  try {
    const cleanedUrl = validateProviderUrl(baseUrl)
    if (isPrivateHostname(new URL(cleanedUrl).hostname)) throw new Error('不允许的 provider URL')
    return { id: `legacy-${index}`, name: (!isUnset(name) && name) || model,
      baseUrl: cleanedUrl, apiKey, model,
      models: { imageGeneration: model, imageEditing: model, videoGeneration: model, videoEditing: model, videoExtension: model },
      enabled: true, timeoutMs: 300_000, capabilities: getModelCapabilities(model) }
  } catch (err) {
    console.error(`[media-gen] Skipping ${prefix}: ${err.message}`)
    return null
  }
}

function parseRuntimeProviders() {
  if (process.env.MEDIA_GEN_PROVIDERS_JSON === undefined) return null
  let config, secrets
  try {
    config = JSON.parse(process.env.MEDIA_GEN_PROVIDERS_JSON)
    secrets = JSON.parse(process.env.MEDIA_GEN_PROVIDER_SECRETS_JSON || '{}')
  } catch { return [] }
  if (!config || ![2, 3].includes(config.schemaVersion) || !Array.isArray(config.providers) ||
      !secrets || typeof secrets !== 'object' || Array.isArray(secrets)) return []
  const ids = new Set()
  try {
    return config.providers.map((p) => {
      if (!p || typeof p.id !== 'string' || ids.has(p.id) || typeof p.name !== 'string' ||
          typeof p.enabled !== 'boolean' || p.apiFormat !== 'openai_compatible' ||
          !p.models || typeof p.models !== 'object' || Array.isArray(p.models)) throw new Error('invalid')
      ids.add(p.id)
      const models = {}
      for (const key of ['imageGeneration', 'imageEditing', 'videoGeneration', 'videoEditing', 'videoExtension']) {
        if (p.models[key] !== undefined && (typeof p.models[key] !== 'string' || !p.models[key])) throw new Error('invalid')
        if (p.models[key]) models[key] = p.models[key]
      }
      if (p.imageProtocol !== undefined && !['auto', 'openai', 'lupi'].includes(p.imageProtocol)) throw new Error('invalid imageProtocol')
      if (p.imageResponseFormat !== undefined && !['auto', 'b64_json', 'url'].includes(p.imageResponseFormat)) throw new Error('invalid imageResponseFormat')
      return { id: p.id, name: p.name, enabled: p.enabled, baseUrl: validateProviderUrl(p.baseUrl),
        apiKey: typeof secrets[p.id] === 'string' ? secrets[p.id] : '', models, timeoutMs: 300_000,
        imageProtocol: p.imageProtocol, imageResponseFormat: p.imageResponseFormat }
    })
  } catch { return [] }
}

function loadProviders() {
  const configured = parseRuntimeProviders()
  if (configured !== null) return configured
  return [1, 2, 3].map(i => loadProviderFromEnv(`MEDIA_GEN_P${i}`, i)).filter(Boolean)
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

function trimSlash(s) {
  return s.replace(/\/+$/, '')
}

function jsonHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  }
}

async function withAbort(promise, signal) {
  if (!signal) return promise
  signal.throwIfAborted()
  let abort
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(signal.reason || new Error('操作超时'))
    signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([promise, interrupted]) } finally { signal.removeEventListener('abort', abort) }
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const signal = init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal
    return await fetch(url, { ...init, signal })
  } finally {
    clearTimeout(timer)
  }
}

const MAX_JSON_BYTES = 35 * 1024 * 1024
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

async function readBodyWithLimit(res, maxBytes, label) {
  const limitError = () => new Error(`${label}: 响应超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 限制`)
  const contentLength = Number(res.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel()
    throw limitError()
  }
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw limitError()
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

async function readJson(res) {
  const text = (await readBodyWithLimit(res, MAX_JSON_BYTES, 'provider JSON')).toString('utf8')
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text }
  }
}

function pickError(data, fallback) {
  if (data?.error) {
    if (typeof data.error === 'string') return data.error
    if (typeof data.error?.message === 'string') return data.error.message
  }
  if (typeof data?.message === 'string') return data.message
  return fallback
}

function extensionFromMime(mimeType) {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/png':
    default:
      return 'png'
  }
}

async function saveImageBuffer(buffer, outputDir, mimeType = 'image/png') {
  if (!outputDir || typeof outputDir !== 'string' || outputDir.trim() === '') return null
  const dir = path.resolve(outputDir)
  await mkdir(dir, { recursive: true })
  const filename = `image-${Date.now()}-${randomUUID()}.${extensionFromMime(mimeType)}`
  const filePath = path.join(dir, filename)
  await writeFile(filePath, buffer)
  return filePath
}

async function saveBase64Image(base64, outputDir, mimeType = 'image/png') {
  const estimatedBytes = Math.floor((base64.length * 3) / 4)
  if (estimatedBytes > MAX_IMAGE_BYTES) throw new Error('生成图超过 25 MB 限制')
  return saveImageBuffer(Buffer.from(base64, 'base64'), outputDir, mimeType)
}

async function saveUrlImage(imageUrl, outputDir, scope) {
  if (!outputDir || typeof outputDir !== 'string' || outputDir.trim() === '') return null
  const res = await fetchSafeUrl(imageUrl, { method: 'GET', signal: scope?.signal }, scope ? scope.remaining() : 30_000, 'image_url')
  if (!res.ok) throw new Error(`下载生成图失败: HTTP ${res.status}`)
  const mimeType = res.headers.get('content-type')?.split(';')[0] || 'image/png'
  if (!mimeType.startsWith('image/')) throw new Error(`下载生成图失败: 响应不是图片 (${mimeType})`)
  const buffer = await readBodyWithLimit(res, MAX_IMAGE_BYTES, '下载生成图失败')
  return saveImageBuffer(buffer, outputDir, mimeType)
}

// ─── Image parameters and evidence-based compatibility ────────────────────────

const IMAGE_PROTOCOLS = ['auto', 'openai', 'lupi']
const IMAGE_RESPONSE_FORMATS = ['auto', 'b64_json', 'url']
const IMAGE_FIELDS = ['size', 'n', 'response_format', 'background', 'quality', 'output_format', 'output_compression', 'seed', 'negative_prompt', 'aspect_ratio', 'resolution', 'async']
const OMITTABLE_IMAGE_FIELDS = IMAGE_FIELDS.filter(key => key !== 'async')
const imageCompatibility = new Map()

function compatibilityKey(provider, operation) {
  return JSON.stringify([provider.id, provider.baseUrl, provider.model, operation])
}

function recordImageCompatibility(provider, operation, update) {
  const key = compatibilityKey(provider, operation)
  const value = { ...imageCompatibility.get(key), ...update }
  imageCompatibility.delete(key)
  imageCompatibility.set(key, value)
  if (imageCompatibility.size > 128) imageCompatibility.delete(imageCompatibility.keys().next().value)
}

function imagePolicy(provider, args, operation) {
  const observed = imageCompatibility.get(compatibilityKey(provider, operation))
  const declaredProtocol = args.image_protocol !== 'auto' && args.image_protocol !== undefined ? args.image_protocol : provider.imageProtocol
  const protocol = declaredProtocol && declaredProtocol !== 'auto' ? declaredProtocol
    : observed?.protocol?.value || (new URL(provider.baseUrl).hostname === 'image.mlgb7.com' ? 'lupi' : 'openai')
  const declaredFormat = args.response_format !== 'auto' && args.response_format !== undefined ? args.response_format : provider.imageResponseFormat
  const responseFormat = declaredFormat && declaredFormat !== 'auto' ? declaredFormat
    : (args.parameter_fallback === 'off' ? undefined : observed?.response_format?.value) || (protocol === 'lupi' || /^grok-imagine-/i.test(provider.model || '') ? 'url' : 'b64_json')
  return { protocol, responseFormat,
    protocolSource: declaredProtocol && declaredProtocol !== 'auto' ? 'declared' : observed?.protocol?.source || (protocol === 'lupi' ? 'declared' : 'heuristic'),
    formatSource: declaredFormat && declaredFormat !== 'auto' ? 'declared' : observed?.response_format?.source || (protocol === 'lupi' ? 'declared' : 'heuristic') }
}

function validateImageArguments(args) {
  for (const [key, values] of Object.entries({ image_protocol: IMAGE_PROTOCOLS, response_format: IMAGE_RESPONSE_FORMATS,
    parameter_fallback: ['auto', 'off'], background: ['auto', 'transparent', 'opaque'], output_format: ['png', 'jpeg', 'webp'] })) {
    if (args[key] !== undefined && !values.includes(args[key])) throw new Error(`${key}: 合法值为 ${values.join(', ')}`)
  }
  for (const key of ['size', 'quality', 'negative_prompt', 'aspect_ratio', 'resolution']) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || !args[key].trim() || args[key].length > (key === 'negative_prompt' ? 32_768 : 256))) throw new Error(`${key}: 必须为非空字符串`)
  }
  for (const key of ['transparent', 'async']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') throw new Error(`${key}: 必须为 boolean`)
  }
  if (args.n !== undefined && (!Number.isInteger(args.n) || args.n < 1 || args.n > 10)) throw new Error('n: 必须为 1–10 的整数；不会静默裁剪数量')
  if (args.seed !== undefined && !Number.isSafeInteger(args.seed)) throw new Error('seed: 必须为安全整数')
  if (args.output_compression !== undefined && (!Number.isInteger(args.output_compression) || args.output_compression < 0 || args.output_compression > 100)) throw new Error('output_compression: 必须为 0–100 的整数')
  if (args.timeout_seconds !== undefined && (!Number.isFinite(args.timeout_seconds) || args.timeout_seconds <= 0 || args.timeout_seconds > 1800)) throw new Error('timeout_seconds: 必须大于 0 且不超过 1800')
  if (args.output_dir !== undefined && typeof args.output_dir !== 'string') throw new Error('output_dir: 必须为字符串')
  if (args.transparent === true && args.background !== undefined && args.background !== 'transparent') throw new Error('transparent=true 与 background 冲突')
  if (args.transparent === false && args.background === 'transparent') throw new Error('transparent=false 与 background=transparent 冲突')
  if (args.omit_parameters !== undefined && (!Array.isArray(args.omit_parameters) || args.omit_parameters.some(key => !OMITTABLE_IMAGE_FIELDS.includes(key)))) throw new Error(`omit_parameters: 仅允许 ${OMITTABLE_IMAGE_FIELDS.join(', ')}`)
  for (const key of args.omit_parameters || []) {
    if ((args[key] !== undefined && !(key === 'response_format' && args[key] === 'auto')) || (key === 'background' && args.transparent === true)) throw new Error(`omit_parameters 与显式 ${key} 冲突`)
  }
  if (args.extra_body !== undefined) {
    const reserved = new Set([...IMAGE_FIELDS, 'model', 'prompt', 'image', 'images', 'mask', 'transparent', 'provider_id', 'provider_index', 'image_protocol', 'parameter_fallback', 'omit_parameters', 'timeout_seconds', 'extra_body']
      .map(key => key.replaceAll('_', '').toLowerCase()))
    let fields = 0
    const visit = (value, depth) => {
      if (depth > 5) throw new Error('extra_body: 嵌套不能超过 5 层')
      if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return
      if (Array.isArray(value)) {
        fields += value.length
        if (fields > 128) throw new Error('extra_body: 字段过多')
        for (const item of value) visit(item, depth + 1)
        return
      }
      if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('extra_body: 必须为普通 JSON')
      for (const [key, item] of Object.entries(value)) {
        if (++fields > 128 || key.length > 128) throw new Error('extra_body: 字段过多或过长')
        const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
        if (['proto', 'prototype', 'constructor'].includes(normalized) || /authorization|credential|secret|token|apikey|password|cookie|header|endpoint|url|uri|path|directory|filename|outputdir/i.test(normalized) || reserved.has(normalized)) throw new Error(`extra_body: 禁止字段 ${key}`)
        visit(item, depth + 1)
      }
    }
    if (!args.extra_body || Array.isArray(args.extra_body) || typeof args.extra_body !== 'object') throw new Error('extra_body: 必须为普通 JSON 对象')
    visit(args.extra_body, 0)
    if (Buffer.byteLength(JSON.stringify(args.extra_body)) > 16_384) throw new Error('extra_body: 不能超过 16 KiB')
  }
}

function buildImageParameters(provider, args, operation, policy) {
  const grok = /^grok-imagine-(?:image|edit)(?:-|$)/i.test(provider.model)
  if (grok && args.size !== undefined) throw new Error('Grok 图片使用 aspect_ratio/resolution，不接受 size；不会静默删除显式尺寸')
  if (args.async === true && policy.protocol !== 'lupi') throw new Error('async=true 需要 image_protocol=lupi；不能猜测未知异步查询协议')
  const body = { model: provider.model, prompt: args.prompt, n: args.n ?? 1, response_format: policy.responseFormat }
  if (!grok) body.size = args.size ?? '1024x1024'
  for (const key of IMAGE_FIELDS) if (args[key] !== undefined && key !== 'response_format') body[key] = args[key]
  if (args.transparent === true) body.background = 'transparent'
  if (policy.protocol === 'lupi' && operation === 'generate' && args.async === undefined) body.async = true
  for (const key of args.omit_parameters || []) delete body[key]
  return { ...body, ...args.extra_body }
}

function createImageDeadline(args) {
  const controller = new AbortController()
  const deadline = Date.now() + (args.timeout_seconds ?? 300) * 1000
  const timer = setTimeout(() => controller.abort(new Error('图片操作达到总超时；不要重新创建已受理任务')), Math.max(1, deadline - Date.now()))
  return { signal: controller.signal, close: () => clearTimeout(timer), remaining() {
    if (Date.now() >= deadline && !controller.signal.aborted) controller.abort(new Error('图片操作达到总超时；不要重新创建已受理任务'))
    controller.signal.throwIfAborted()
    return Math.max(1, deadline - Date.now())
  }, async wait(ms) { await delay(Math.min(ms, this.remaining()), undefined, { signal: controller.signal }); this.remaining() } }
}

function redactSecret(text, secret) {
  const value = String(text)
  return secret ? value.replaceAll(secret, '[redacted]') : value
}

function publicImageError(error, provider) {
  return redactSecret(error?.message || error, provider.apiKey).slice(0, 2048)
}

function imageRejection(data, status, provider) {
  const error = data?.error && typeof data.error === 'object' ? data.error : data
  const message = publicImageError(pickError(data, `HTTP ${status}`), provider)
  let parameter = typeof error?.param === 'string' ? error.param : typeof error?.parameter === 'string' ? error.parameter : undefined
  if (!parameter) parameter = IMAGE_FIELDS.find(key => new RegExp(`(^|[^a-zA-Z0-9_])${key}([^a-zA-Z0-9_]|$)`).test(message))
  if (parameter && (!/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(parameter) || Boolean(provider.apiKey && parameter.includes(provider.apiKey)))) parameter = undefined
  let supported = Array.isArray(error?.supported_values) ? error.supported_values.filter(value => typeof value === 'string' || typeof value === 'number').slice(0, 32)
    .map(value => typeof value === 'string' ? publicImageError(value, provider).slice(0, 256) : value) : []
  if (!supported.length && parameter === 'response_format') {
    const only = message.match(/(?:仅支持|只支持|only\s+(?:supports?|accepts?)|must\s+be)[\s:："']*(?:response_format\s*[=:]\s*)?["']?(url|b64_json)\b/i)
      || message.match(/response_format[\s"']*(?:[=:]|must\s+be|only\s+supports?)\s*["']?(url|b64_json)\b/i)
    if (only) supported = [only[1].toLowerCase()]
  }
  const code = typeof error?.code === 'string' ? publicImageError(error.code, provider).slice(0, 128) : undefined
  const uncertain = /timeout|timed[ _-]?out|econn|connection|upstream[ _-]?(?:error|failure)|internal[ _-]?error|api_error|overload|超时|连接中断|服务异常/i.test(`${code || ''} ${message}`)
  const validationCode = /^(?:invalid_request_error|invalid_(?:parameter|value|argument)|unsupported_(?:parameter|value)|validation_error|unknown_parameter|unrecognized_parameter)$/.test(code || '')
  const explicitValidation = /unsupported|not supported|invalid|unrecognized|unknown (?:parameter|argument)|must be|only (?:supports?|accepts?)|仅支持|只支持|不支持|无效|非法|参数校验/i.test(message)
  const validationRejected = Boolean(parameter && !uncertain && (validationCode || explicitValidation))
  return { http_status: status, error: message, rejected_parameter: parameter, validation_rejection: validationRejected,
    error_code: code,
    supported_values: supported,
    suggested_arguments: parameter && supported.length ? { [parameter]: supported[0] } : undefined }
}

function imageResults(results) {
  if (!Array.isArray(results) || !results.length || results.length > 100) throw new Error('图像接口没有返回有效数据')
  return results.map(item => {
    if (!item || typeof item !== 'object') throw new Error('图像结果格式无效')
    const dimensions = { width: item.width, height: item.height }
    if (typeof item.b64_json === 'string' && item.b64_json) {
      if (item.b64_json.length * 3 / 4 > MAX_IMAGE_BYTES) throw new Error('生成图超过 25 MB 限制')
      return { type: 'base64', data: item.b64_json, ...dimensions }
    }
    if (typeof item.url === 'string' && item.url) {
      const url = new URL(item.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('图像结果 URL 协议或凭据无效')
      return { type: 'url', data: url.href, ...dimensions }
    }
    throw new Error('图像响应缺少 b64_json 或 url')
  })
}

const LOCAL_REFERENCE_TYPES = {
  '.png': { mime: 'image/png', matches: b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  '.jpg': { mime: 'image/jpeg', matches: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', matches: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.webp': { mime: 'image/webp', matches: b => b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
}

// 本地参考图：仅允许绝对路径下的 PNG/JPEG/WebP 普通文件，扩展名与文件头魔数必须一致，避免把任意本地文件发给 provider。
async function localReferenceImage(imagePath) {
  if (typeof imagePath !== 'string' || !imagePath || !path.isAbsolute(imagePath)) throw new Error('image_path 必须是绝对路径')
  const type = LOCAL_REFERENCE_TYPES[path.extname(imagePath).toLowerCase()]
  if (!type) throw new Error('image_path 仅支持 .png / .jpg / .jpeg / .webp')
  let info
  try { info = await stat(imagePath) } catch { throw new Error('image_path 文件不存在或不可读') }
  if (!info.isFile()) throw new Error('image_path 不是普通文件')
  if (info.size > MAX_IMAGE_BYTES) throw new Error('参考图超过 25 MB')
  const bytes = await readFile(imagePath)
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('参考图超过 25 MB')
  if (!type.matches(bytes)) throw new Error('image_path 文件内容与扩展名不符，不是有效的图片')
  return new Blob([bytes], { type: type.mime })
}

async function referenceImage(imageUrl, scope) {
  if (imageUrl.startsWith('data:')) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\r\n]+)$/i.exec(imageUrl)
    if (!match || match[2].length * 3 / 4 > MAX_IMAGE_BYTES) throw new Error('参考图 Data URL 无效或超过 25 MB')
    return new Blob([Buffer.from(match[2], 'base64')], { type: match[1] })
  }
  const res = await fetchSafeUrl(imageUrl, { method: 'GET', signal: scope.signal }, scope.remaining(), 'image_url')
  if (!res.ok) throw new Error(`下载参考图失败: HTTP ${res.status}`)
  const mime = res.headers.get('content-type')?.split(';')[0] || ''
  if (!mime.startsWith('image/')) throw new Error(`下载参考图失败: 响应不是图片 (${mime})`)
  return new Blob([await readBodyWithLimit(res, MAX_IMAGE_BYTES, '参考图')], { type: mime })
}

function taskRecovery(context) {
  return context.task_id && context.image_protocol === 'lupi' ? { tool: 'query_image_task', arguments: { provider_id: context.provider_id,
    task_id: context.task_id, image_protocol: context.image_protocol, operation: context.operation } } : undefined
}

async function pollImageTask(provider, context, scope) {
  const url = new URL('/api/image-tasks', provider.baseUrl)
  url.searchParams.set('ids', context.task_id)
  let retries = 0
  while (true) {
    const res = await fetchProviderApiUrl(url.href, { method: 'GET', headers: { Authorization: `Bearer ${provider.apiKey}` }, signal: scope.signal }, scope.remaining())
    const data = await readJson(res)
    if ([429, 500, 502, 503, 504].includes(res.status) && retries++ < 2) { await scope.wait(1000 * retries); continue }
    if (!res.ok) throw new Error(publicImageError(pickError(data, `任务查询 HTTP ${res.status}`), provider))
    if (!Array.isArray(data?.items) || !Array.isArray(data?.missing_ids)) throw new Error('异步任务查询返回无效 JSON/schema')
    const matches = data.items.filter(item => item?.id === context.task_id)
    if (matches.length !== 1 || data.missing_ids.includes(context.task_id)) throw new Error('异步任务缺失或 ID 不匹配；禁止重新创建')
    const task = matches[0]
    context.last_status = typeof task.status === 'string' ? task.status.slice(0, 128) : 'unknown'
    const active = ['queued', 'running'].includes(task.status)
    if (!['queued', 'running', 'success', 'partial_success', 'failed', 'text_review', 'cancelled'].includes(task.status) || typeof task.terminal !== 'boolean' || task.terminal === active) throw new Error('异步任务状态或 terminal 无效')
    context.terminal = task.terminal
    if (!Array.isArray(task.results) || task.results.length > 100) throw new Error('异步任务 results 无效')
    context.counts = {}
    for (const key of ['requested_count', 'succeeded_count', 'failed_count', 'cancelled_count', 'pending_count']) {
      if (!Number.isInteger(task[key]) || task[key] < (key === 'requested_count' ? 1 : 0)) throw new Error(`异步任务 ${key} 无效`)
      context.counts[key] = task[key]
    }
    if (task.succeeded_count !== task.results.length || task.succeeded_count + task.failed_count + task.cancelled_count + task.pending_count !== task.requested_count || (task.terminal && task.pending_count !== 0)) throw new Error('异步任务计数与结果不匹配')
    context.images = []
    for (const result of task.results) context.images.push(...imageResults([result]))
    if (typeof task.model === 'string') context.model = task.model.slice(0, 256)
    if (active) { await scope.wait(1000); continue }
    if (!['success', 'partial_success'].includes(task.status)) throw new Error(publicImageError(task.public_error || `异步任务终态: ${task.status}`, provider))
    if (!context.images.length) throw new Error('任务成功但没有可用结果；禁止重新创建')
    if (task.status === 'partial_success') context.warnings.push('任务部分成功；已保留全部可用结果，不会补提失败张数')
    return context
  }
}

async function runImageRequest(providers, args, operation, scope) {
  const errors = []
  const imageBlob = operation !== 'edit' ? null
    : args.image_path !== undefined ? await localReferenceImage(args.image_path)
    : await referenceImage(args.image_url, scope)
  for (const provider of providers) {
    const policy = imagePolicy(provider, args, operation)
    const body = buildImageParameters(provider, args, operation, policy)
    const { prompt: _prompt, model: _model, ...actual } = body
    const context = { provider: provider.name, provider_id: provider.id, model: provider.model, operation,
      image_protocol: policy.protocol, actual_parameters: actual, acceptance: 'not_submitted', warnings: [], images: [] }
    const idempotencyKey = policy.protocol === 'lupi' ? randomUUID() : undefined
    let url = `${provider.baseUrl}/images/${operation === 'edit' ? 'edits' : 'generations'}`
    let negotiated = false
    let prefixed = false
    while (true) {
      let safeFallback = false
      try {
        let payload = JSON.stringify(body)
        const headers = jsonHeaders(provider.apiKey)
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
        if (imageBlob) {
          delete headers['Content-Type']
          payload = new FormData()
          for (const [key, value] of Object.entries(body)) payload.set(key, value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value))
          payload.append('image', imageBlob, `reference.${extensionFromMime(imageBlob.type)}`)
        }
        scope.remaining()
        context.acceptance = 'unknown'
        // 创建请求不跟随重定向；不能把重定向或连接中断当成可安全重复提交的证据。
        const res = await fetchWithTimeout(url, { method: 'POST', headers, body: payload, signal: scope.signal, redirect: 'manual' }, scope.remaining())
        if (res.ok) context.acceptance = 'accepted'
        const data = await readJson(res)
        const htmlPage = typeof data?.raw === 'string' && /^\s*<(?:!doctype|html|head|body)\b/i.test(data.raw)
        if (htmlPage && (res.ok || [404, 405].includes(res.status))) {
          // 网关把未知路由回退到网页：不是图片接口的受理响应，补 /v1 不会造成重复提交
          context.acceptance = 'rejected'
          if (!prefixed && !/\/v1(?:\/|$)/.test(provider.baseUrl)) {
            prefixed = true
            url = `${provider.baseUrl}/v1/images/${operation === 'edit' ? 'edits' : 'generations'}`
            context.warnings.push(`HTTP ${res.status} 返回网页，自动补 /v1；建议更新 provider baseUrl`)
            continue
          }
          safeFallback = true
          throw new Error(`HTTP ${res.status} 返回了网页而不是图片接口响应，请检查 provider baseUrl`)
        }
        if (data?.task_id !== undefined) context.acceptance = 'accepted'
        if (typeof data?.task_id === 'string' && data.task_id.trim() && data.task_id.length <= 256) context.task_id = data.task_id
        if (res.status === 202 || data?.task_id !== undefined) {
          delete context.error
          delete context.suggested_arguments
          if (!context.task_id) throw new Error('任务已受理（HTTP 202/task_id）但缺少有效 task_id；禁止重复提交，请核对网关任务记录')
          if (policy.protocol !== 'lupi') throw new Error('任务已受理，但未声明支持的异步协议；请用 image_protocol=lupi 查询已确认的噜皮任务，不要重新生成')
          recordImageCompatibility(provider, operation, { protocol: { value: 'lupi', source: 'observed' },
            ...(body.response_format ? { response_format: { value: body.response_format, source: 'observed' } } : {}) })
          return await pollImageTask(provider, context, scope)
        }
        if (!res.ok) {
          const rejection = imageRejection(data, res.status, provider)
          Object.assign(context, rejection)
          const parameterRejected = [400, 422].includes(res.status) && rejection.validation_rejection
          const rejected = Boolean((parameterRejected || [401, 403, 404, 405, 413, 415].includes(res.status)) && data?.raw === undefined && !Array.isArray(data?.data))
          context.acceptance = rejected ? 'rejected' : 'unknown'
          safeFallback = rejected
          if (parameterRejected) {
            recordImageCompatibility(provider, operation, { rejected_parameter: rejection.rejected_parameter, supported_values: rejection.supported_values })
            const formats = rejection.supported_values.filter(value => ['url', 'b64_json'].includes(value))
            if (rejected && !negotiated && args.parameter_fallback !== 'off' && rejection.rejected_parameter === 'response_format' && rejection.supported_values.length === 1 && formats.length === 1 && formats[0] !== body.response_format && !(args.omit_parameters || []).includes('response_format')) {
              negotiated = true
              body.response_format = formats[0]
              context.actual_parameters.response_format = formats[0]
              context.warnings.push(`根据 HTTP ${res.status} 明确拒绝，将传输格式调整为 ${formats[0]}；保留所有创作参数`)
              continue
            }
          }
          if (!prefixed && res.status === 404 && rejected && ['route_not_found', 'unknown_endpoint'].includes(rejection.error_code) && !/\/v1(?:\/|$)/.test(provider.baseUrl)) {
            prefixed = true
            url = `${provider.baseUrl}/v1/images/${operation === 'edit' ? 'edits' : 'generations'}`
            context.warnings.push('根据明确的 route_not_found 自动补 /v1；建议更新 provider baseUrl')
            continue
          }
          throw new Error(rejection.error)
        }
        context.images = imageResults(data?.data)
        recordImageCompatibility(provider, operation, { protocol: { value: policy.protocol, source: 'observed' },
          ...(body.response_format ? { response_format: { value: body.response_format, source: 'observed' } } : {}) })
        delete context.error
        delete context.suggested_arguments
        return context
      } catch (error) {
        context.error = publicImageError(error, provider)
        context.next_action = taskRecovery(context)
        errors.push({ provider: provider.name, error: context.error, acceptance: context.acceptance })
        if (!safeFallback || scope.signal.aborted || context.acceptance === 'accepted') return { ...context, isError: true, attempts: errors }
        if (providers.length === 1) return { ...context, isError: true, attempts: errors }
        break
      }
    }
  }
  return { isError: true, error: `所有 provider 均失败:\n${errors.map(item => `  - ${item.provider}: ${item.error}`).join('\n')}`, attempts: errors, images: [] }
}

async function queryImageTask(provider, args, scope) {
  if (typeof args.task_id !== 'string' || !args.task_id.trim() || args.task_id.length > 256) throw new Error('task_id: 必须为 1–256 字符的现有任务 ID')
  const policy = imagePolicy(provider, args, args.operation || 'generate')
  if (policy.protocol !== 'lupi') throw new Error('只能查询已声明 image_protocol=lupi 的任务，不会猜测其他网关查询接口')
  const context = { provider: provider.name, provider_id: provider.id, model: provider.model, task_id: args.task_id,
    operation: args.operation || 'generate', image_protocol: policy.protocol, acceptance: 'accepted', warnings: [], images: [], actual_parameters: {} }
  try { return await pollImageTask(provider, context, scope) } catch (error) {
    return { ...context, isError: true, error: publicImageError(error, provider), next_action: taskRecovery(context) }
  }
}

// ─── Core: asynchronous video generation ─────────────────────────────────────

async function pollGrokVideo(provider, baseUrl, requestId, timeoutSeconds) {
  const statusUrl = `${baseUrl}/videos/${encodeURIComponent(requestId)}`
  await resolvePublicAddresses(statusUrl, 'video_status_url')
  const deadline = Date.now() + Math.min(Math.max(Number(timeoutSeconds) || 600, 1), 1800) * 1000
  let lastState = 'unknown'
  while (Date.now() < deadline) {
    const statusRes = await fetchProviderApiUrl(statusUrl, {
      method: 'GET', headers: { Authorization: `Bearer ${provider.apiKey}` },
    }, Math.min(provider.timeoutMs || 60_000, 60_000))
    const status = await readJson(statusRes)
    if (!statusRes.ok && statusRes.status !== 202) throw new Error(pickError(status, `HTTP ${statusRes.status}`))
    const state = String(status.status || '').toLowerCase()
    lastState = state || 'unknown'
    if (['failed', 'expired'].includes(state)) throw new Error(pickError(status, `Grok 视频任务失败 (${state})`))
    if (state === 'done') {
      const videoUrl = status.video?.url
      if (!videoUrl) throw new Error('Grok 视频任务已完成但未返回 video.url')
      await resolvePublicAddresses(videoUrl, 'video_url')
      return { url: videoUrl, provider: provider.name, model: provider.model, videoId: requestId }
    }
    await new Promise(resolve => setTimeout(resolve, 3000))
  }
  throw new Error(`Grok 视频任务等待超时，任务 ID: ${requestId}，最后状态: ${lastState}`)
}

async function generateGrokVideo(prompt, provider, args, baseUrl) {
  const requestedDuration = args.duration === undefined ? 8 : Number(args.duration)
  const duration = Math.min(Math.max(Math.floor(requestedDuration), 1), 15)
  const body = { model: provider.model, prompt, duration }
  if (args.aspect_ratio !== undefined) body.aspect_ratio = args.aspect_ratio
  if (args.resolution !== undefined) body.resolution = args.resolution
  if (args.image_url !== undefined) body.image_url = args.image_url

  const createRes = await fetchProviderApiUrl(`${baseUrl}/videos/generations`, {
    method: 'POST',
    headers: jsonHeaders(provider.apiKey),
    body: JSON.stringify(body),
  }, provider.timeoutMs || 300_000)
  const created = await readJson(createRes)
  if (!createRes.ok) throw new Error(pickError(created, `HTTP ${createRes.status}`))
  const requestId = created.request_id
  if (!requestId) throw new Error('Grok 视频接口未返回 request_id')

  return pollGrokVideo(provider, baseUrl, requestId, args.timeout_seconds)
}

async function editGrokVideo(prompt, videoUrl, provider, args) {
  const baseUrl = trimSlash(provider.baseUrl)
  const createRes = await fetchProviderApiUrl(`${baseUrl}/videos/edits`, {
    method: 'POST',
    headers: jsonHeaders(provider.apiKey),
    body: JSON.stringify({ model: provider.model, prompt, video: { url: videoUrl } }),
  }, provider.timeoutMs || 300_000)
  const created = await readJson(createRes)
  if (!createRes.ok) throw new Error(pickError(created, `HTTP ${createRes.status}`))
  if (!created.request_id) throw new Error('Grok 视频编辑接口未返回 request_id')
  return pollGrokVideo(provider, baseUrl, created.request_id, args.timeout_seconds)
}

async function extendGrokVideo(prompt, videoUrl, provider, args) {
  const baseUrl = trimSlash(provider.baseUrl)
  const requestedDuration = args.duration === undefined ? 6 : Number(args.duration)
  const duration = Math.min(Math.max(Math.floor(requestedDuration), 1), 10)
  const body = { model: provider.model, prompt, video: { url: videoUrl }, duration }
  if (args.output_upload_url !== undefined) body.output = { upload_url: args.output_upload_url }
  const createRes = await fetchProviderApiUrl(`${baseUrl}/videos/extensions`, {
    method: 'POST', headers: jsonHeaders(provider.apiKey), body: JSON.stringify(body),
  }, provider.timeoutMs || 300_000)
  const created = await readJson(createRes)
  if (!createRes.ok) throw new Error(pickError(created, `HTTP ${createRes.status}`))
  if (!created.request_id) throw new Error('Grok 视频扩展接口未返回 request_id')
  return pollGrokVideo(provider, baseUrl, created.request_id, args.timeout_seconds)
}

async function generateVideo(prompt, provider, args) {
  const baseUrl = trimSlash(provider.baseUrl)
  if (/^grok-imagine-video(?:-|$)/i.test(provider.model)) {
    return generateGrokVideo(prompt, provider, args, baseUrl)
  }
  const createUrl = `${baseUrl}/videos`
  const body = { model: provider.model, prompt }
  for (const key of ['image', 'mode', 'height', 'width', 'num_frames', 'frame_rate', 'num_inference_steps', 'seed', 'negative_prompt']) {
    if (args[key] !== undefined) body[key] = args[key]
  }

  const createRes = await fetchProviderApiUrl(createUrl, {
    method: 'POST',
    headers: jsonHeaders(provider.apiKey),
    body: JSON.stringify(body),
  }, provider.timeoutMs || 300_000)
  const created = await readJson(createRes)
  if (!createRes.ok) throw new Error(pickError(created, `HTTP ${createRes.status}`))

  const videoId = created.video_id || created.id || created.task_id
  if (!videoId) throw new Error('视频接口未返回 video_id、id 或 task_id')

  const pollUrl = new URL(`${baseUrl.replace(/\/v1$/, '')}/agnesapi`)
  pollUrl.searchParams.set('video_id', videoId)
  await resolvePublicAddresses(pollUrl.href, 'video_status_url')
  const deadline = Date.now() + Math.min(Math.max(Number(args.timeout_seconds) || 600, 1), 1800) * 1000

  let transientFailures = 0
  let lastState = 'unknown'
  while (Date.now() < deadline) {
    try {
      const statusRes = await fetchProviderApiUrl(pollUrl.href, {
        method: 'GET',
        headers: { Authorization: `Bearer ${provider.apiKey}` },
      }, Math.min(provider.timeoutMs || 60_000, 60_000))
      const status = await readJson(statusRes)
      if (!statusRes.ok) {
        const retryable = statusRes.status === 429 || statusRes.status >= 500
        if (!retryable) throw new Error(pickError(status, `HTTP ${statusRes.status}`))
        throw Object.assign(new Error(pickError(status, `HTTP ${statusRes.status}`)), { transient: true })
      }

      transientFailures = 0
      const state = String(status.status || '').toLowerCase()
      lastState = state || 'unknown'
      if (['failed', 'error', 'cancelled', 'canceled', 'rejected'].includes(state)) {
        throw new Error(pickError(status, `视频生成失败 (${state})`))
      }
      if (state === 'completed' || (!state && status.url)) {
        if (!status.url) throw new Error('视频任务已完成但未返回 URL')
        await resolvePublicAddresses(status.url, 'video_url')
        return { url: status.url, provider: provider.name, model: provider.model, videoId }
      }
    } catch (error) {
      if (!error.transient && !/fetch failed|ECONNRESET|ETIMEDOUT|aborted/i.test(error.message)) throw error
      transientFailures += 1
      if (transientFailures > 3) {
        throw new Error(`视频状态查询连续失败，任务 ID: ${videoId}: ${error.message}`)
      }
    }
    await new Promise(resolve => setTimeout(resolve, 3000 * transientFailures || 3000))
  }

  throw new Error(`视频生成等待超时，任务 ID: ${videoId}，最后状态: ${lastState}`)
}

// ─── List models for a provider ───────────────────────────────────────────────

async function listModelsForProvider(provider) {
  const baseUrl = trimSlash(provider.baseUrl)
  const timeoutMs = Math.min(60_000, provider.timeoutMs || 60_000)

  async function tryFetchModels(modelsUrl) {
    const res = await fetchProviderApiUrl(modelsUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${provider.apiKey}` },
    }, timeoutMs)
    const data = await readJson(res)
    const nonJson = data?.raw !== undefined
    if (!res.ok) throw Object.assign(new Error(publicImageError(pickError(data, `HTTP ${res.status}`), provider)), { status: res.status, retryWithV1: nonJson })
    // 200 + 网页（baseUrl 缺 /v1 时网关常回退到前端页面）或缺 data[] 的响应不算成功
    if (!Array.isArray(data?.data)) {
      throw Object.assign(new Error(nonJson
        ? `HTTP ${res.status} 返回了非 JSON 响应（疑似网页），请检查 baseUrl 是否缺少 /v1`
        : `HTTP ${res.status} 响应缺少 data[] 模型列表`), { status: res.status, retryWithV1: true })
    }
    const ids = data.data.map(m => typeof m === 'string' ? m : m?.id).filter(Boolean)
    return { success: true, models: ids }
  }

  try {
    return await tryFetchModels(`${baseUrl}/models`)
  } catch (err) {
    // Retry with /v1 prefix if missing
    if (([403, 404, 405].includes(err.status) || err.retryWithV1) && !/\/v1(?:\/|$)/.test(baseUrl)) {
      try {
        return await tryFetchModels(`${baseUrl}/v1/models`)
      } catch {
        // fall through
      }
    }
    return { success: false, error: err.message, models: [] }
  }
}

// ─── Tool definitions ─────────────────────────────────────────────────────────

const IMAGE_PARAMETER_SCHEMA = {
  response_format: { type: 'string', enum: IMAGE_RESPONSE_FORMATS, description: '传输返回格式；auto 按配置/已确认兼容记录选择。' },
  image_protocol: { type: 'string', enum: IMAGE_PROTOCOLS, description: 'auto 使用配置/已确认站点协议；lupi 支持 URL-only 异步任务。' },
  async: { type: 'boolean', description: 'Lupi 异步提交；生成默认 true。不猜测其他异步协议。' },
  quality: { type: 'string', description: '网关支持的原始质量值，不自动降质量。' },
  background: { type: 'string', enum: ['auto', 'transparent', 'opaque'], description: '背景要求；与 transparent 冲突时报错。' },
  output_format: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
  output_compression: { type: 'integer', minimum: 0, maximum: 100 },
  seed: { type: 'integer', description: '网关支持的随机种子。' },
  negative_prompt: { type: 'string', description: '原样发送的负面提示词。' },
  timeout_seconds: { type: 'number', exclusiveMinimum: 0, maximum: 1800, description: '涵盖提交、正文、查询和下载的总截止时间，默认300秒。超时后查询已有任务，不要重新创建。' },
  extra_body: { type: 'object', description: '受限 JSON 扩展，最多16KiB/5层/128项；不得覆盖专用参数或包含凭据、URL、headers、路径。编辑时对象/数组序列化为JSON字段。' },
  omit_parameters: { type: 'array', items: { type: 'string', enum: OMITTABLE_IMAGE_FIELDS }, description: '显式省略非必需默认参数；与本次显式输入冲突时报错。' },
  parameter_fallback: { type: 'string', enum: ['auto', 'off'], description: 'auto 仅按明确400/422拒绝协商传输格式一次，绝不自动删除创作参数；off 完全按输入发送。' },
}

const TOOLS = [
  {
    name: 'generate_image',
    description: 'Generate an image from a text prompt. Tries providers in priority order with automatic fallback. Supports any OpenAI-compatible image generation API (Agnes, GPT-image-2, Gemini, DALL-E, Flux, etc.).',
    inputSchema: {
      type: 'object',
      properties: {
        ...IMAGE_PARAMETER_SCHEMA,
        prompt: {
          type: 'string',
          description: 'Text description of the image to generate',
        },
        size: {
          type: 'string',
          description: 'Image size for non-Grok providers (e.g. "1024x1024", "512x512", "auto"). Default: 1024x1024',
          default: '1024x1024',
        },
        aspect_ratio: {
          type: 'string',
          enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '2:1', '1:2', '19.5:9', '9:19.5', '20:9', '9:20', 'auto'],
          description: 'Grok image aspect ratio.',
        },
        resolution: {
          type: 'string',
          enum: ['1k', '2k'],
          description: 'Grok image resolution.',
        },
        n: {
          type: 'number',
          description: 'Number of images to generate. Default: 1',
          default: 1,
        },
        transparent: {
          type: 'boolean',
          description: 'Request transparent background (not supported by all providers). Default: false',
          default: false,
        },
        output_dir: {
          type: 'string',
          description: 'Optional local directory to save generated images. When omitted, images are returned without saving to disk.',
        },
        provider_index: {
          type: 'integer',
          minimum: 0,
          description: 'Use only this configured provider (0-based). Omit for priority-order fallback.',
        },
        provider_id: { type: 'string', description: 'Use the provider with this stable ID.' },
        model: {
          type: 'string',
          description: 'Override the selected provider model. Requires provider_index.',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'edit_image',
    description: 'Edit an existing image using a text prompt and a reference image. Tries providers in priority order with automatic fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        ...IMAGE_PARAMETER_SCHEMA,
        prompt: {
          type: 'string',
          description: 'Text description of the desired edit',
        },
        image_url: {
          type: 'string',
          description: 'HTTPS URL or data URL of the reference image to edit. Provide exactly one of image_url or image_path.',
        },
        image_path: {
          type: 'string',
          description: 'Absolute local path of the reference image (.png/.jpg/.jpeg/.webp, <= 25 MB; file signature must match the extension). Provide exactly one of image_url or image_path.',
        },
        size: {
          type: 'string',
          description: 'Output image size. Default: 1024x1024',
          default: '1024x1024',
        },
        n: {
          type: 'number',
          description: 'Number of images to generate. Default: 1',
          default: 1,
        },
        transparent: {
          type: 'boolean',
          description: 'Request transparent background. Default: false',
          default: false,
        },
        output_dir: {
          type: 'string',
          description: 'Optional local directory to save edited images. When omitted, images are returned without saving to disk.',
        },
        provider_index: {
          type: 'integer',
          minimum: 0,
          description: 'Use only this configured provider (0-based). Omit for priority-order fallback.',
        },
        provider_id: { type: 'string', description: 'Use the provider with this stable ID.' },
        model: {
          type: 'string',
          description: 'Override the selected provider model. Requires provider_index.',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'query_image_task',
    description: '只查询已有 Lupi 图片任务，绝不创建任务。生成超时或下载失败后用 task_id 恢复结果。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '先前已受理的任务 ID。' },
        provider_id: { type: 'string', description: '原任务的 provider 稳定 ID，必须显式选择。' },
        provider_index: { type: 'integer', minimum: 0 },
        image_protocol: IMAGE_PARAMETER_SCHEMA.image_protocol,
        operation: { type: 'string', enum: ['generate', 'edit'], description: '原任务类型，默认 generate。' },
        timeout_seconds: IMAGE_PARAMETER_SCHEMA.timeout_seconds,
        output_dir: { type: 'string', description: '可选保存结果的本地目录。' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'generate_video',
    description: 'Generate a video with an Agnes-compatible asynchronous video API. Requires an explicit provider index; does not fall back across providers.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Text description of the video to generate' },
        provider_index: { type: 'integer', minimum: 0, description: 'Configured video provider index (0-based)' },
        provider_id: { type: 'string', description: 'Configured provider stable ID' },
        model: { type: 'string', description: 'Optional video model override for the selected provider' },
        image_url: { type: 'string', description: 'Grok image-to-video reference image as an HTTPS URL or data URL.' },
        image: { type: 'string', description: 'Agnes image-to-video reference image.' },
        mode: { type: 'string', description: 'Optional provider-specific generation mode' },
        width: { type: 'number', description: 'Optional output width' },
        height: { type: 'number', description: 'Optional output height' },
        num_frames: { type: 'number', description: 'Optional number of video frames' },
        frame_rate: { type: 'number', description: 'Optional frame rate' },
        num_inference_steps: { type: 'number', description: 'Optional inference step count' },
        seed: { type: 'number', description: 'Optional random seed' },
        negative_prompt: { type: 'string', description: 'Optional negative prompt' },
        duration: { type: 'integer', minimum: 1, maximum: 15, description: 'Grok video duration in seconds. Default: 8; maximum: 15.' },
        aspect_ratio: { type: 'string', description: 'Grok video aspect ratio. Default: 16:9.' },
        resolution: { type: 'string', enum: ['480p', '720p'], description: 'Grok video resolution. Default: 480p.' },
        timeout_seconds: { type: 'number', description: 'Maximum polling time in seconds. Default: 600; maximum: 1800.', default: 600 },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'edit_video',
    description: 'Edit an existing MP4 video with a Grok-compatible video editing API.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Requested edit; sent to the provider without rewriting' },
        video_url: { type: 'string', description: 'Source MP4 as a public URL or video/mp4 data URL' },
        provider_index: { type: 'integer', minimum: 0, description: 'Configured Grok provider index (0-based)' },
        provider_id: { type: 'string', description: 'Configured provider stable ID' },
        model: { type: 'string', description: 'Optional Grok video model override' },
        timeout_seconds: { type: 'number', default: 600, description: 'Maximum polling time in seconds' },
      },
      required: ['prompt', 'video_url'],
    },
  },
  {
    name: 'extend_video',
    description: 'Extend an existing MP4 video with a Grok-compatible video extension API.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Description of how the video should continue' },
        video_url: { type: 'string', description: 'Source MP4 as a public URL or video/mp4 data URL (2-30 seconds)' },
        provider_index: { type: 'integer', minimum: 0, description: 'Configured Grok provider index (0-based)' },
        provider_id: { type: 'string', description: 'Configured provider stable ID' },
        model: { type: 'string', description: 'Optional Grok video model override' },
        duration: { type: 'integer', minimum: 1, maximum: 10, default: 6, description: 'Seconds to extend. Default: 6; maximum: 10.' },
        output_upload_url: { type: 'string', description: 'Optional provider upload URL for the completed output' },
        timeout_seconds: { type: 'number', default: 600, description: 'Maximum polling time in seconds' },
      },
      required: ['prompt', 'video_url'],
    },
  },
  {
    name: 'list_providers',
    description: 'List all configured image generation providers with their status and priority order.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_models',
    description: 'List available models from all configured providers (calls each provider\'s /v1/models endpoint).',
    inputSchema: {
      type: 'object',
      properties: {
        provider_index: {
          type: 'number',
          description: 'Only query a specific provider by index (0-based). Omit to query all.',
        },
      },
    },
  },
]

// ─── MCP JSON-RPC server ──────────────────────────────────────────────────────

async function formatResult(result, outputDir, scope) {
  const parts = []
  const imageUrls = []
  const results = []
  let downloadError = false
  for (const image of result.images || []) {
    const item = { type: image.type, width: image.width, height: image.height }
    if (image.type === 'url') item.url = image.data
    try {
      scope.remaining()
      const mime = result.actual_parameters?.output_format === 'jpeg' ? 'image/jpeg'
        : result.actual_parameters?.output_format === 'webp' ? 'image/webp' : 'image/png'
      const savedPath = image.type === 'url' ? await saveUrlImage(image.data, outputDir, scope) : await saveBase64Image(image.data, outputDir, mime)
      if (savedPath) item.saved_path = savedPath
      if (image.type === 'base64' && !savedPath) parts.push({ type: 'image', data: image.data, mimeType: mime })
      else {
        const displayUrl = savedPath ? pathToFileURL(savedPath).href : image.data
        parts.push({ type: 'text', text: `![generated-image](${displayUrl})` })
        imageUrls.push(displayUrl)
      }
    } catch (error) {
      downloadError = true
      item.download_error = String(error.message).slice(0, 2048)
    }
    results.push(item)
  }
  const { images: _images, isError, ...metadata } = result
  const structuredContent = { ...metadata, results,
    ...(downloadError ? { error: '图片已生成，但下载/保存失败；已保留远端结果，不要重新生成', next_action: taskRecovery(result) } : {}) }
  if (downloadError && result.error) structuredContent.task_error = result.error
  parts.push({ type: 'text', text: JSON.stringify(structuredContent, null, 2) })
  return { content: parts, isError: !!isError || downloadError, structuredContent,
    ...(imageUrls.length ? { _meta: { imageUrls } } : {}) }
}

// Cache providers at startup (env vars don't change during process lifetime)
const cachedProviders = loadProviders()

function selectProviders(providers, args, modelKey, requireExplicit = false) {
  const hasIndex = args.provider_index !== undefined
  const hasId = args.provider_id !== undefined
  if (requireExplicit && !hasIndex && !hasId) return { error: 'Error: this video tool requires provider_index or provider_id.' }
  if (args.model !== undefined && !hasIndex && !hasId) return { error: 'Error: model requires provider_index or provider_id.' }
  let selected = providers
  if (hasIndex) {
    const index = Number(args.provider_index)
    if (!Number.isInteger(index) || index < 0 || index >= providers.length) return { error: `Invalid provider_index: ${args.provider_index}. Available range: 0-${providers.length - 1}.` }
    selected = [providers[index]]
  }
  if (hasId) {
    const byId = providers.find(p => p.id === args.provider_id)
    if (!byId) return { error: `Invalid provider_id: ${args.provider_id}.` }
    if (hasIndex && selected[0].id !== byId.id) return { error: 'provider_index and provider_id must identify the same provider.' }
    selected = [byId]
  }
  const override = typeof args.model === 'string' ? args.model.trim() : ''
  if (args.model !== undefined && !override) return { error: 'Error: model must be a non-empty string.' }
  selected = selected.filter(p => p.enabled !== false && p.apiKey && (modelKey === null || override || p.models?.[modelKey]))
    .map(p => { const model = override || (modelKey === null ? undefined : p.models?.[modelKey]); return { ...p, model, capabilities: model ? getModelCapabilities(model) : null } })
  if (!selected.length) return { error: modelKey === null ? 'No enabled provider has an API key.' : `No enabled provider has a configured ${modelKey} model and API key.` }
  return { providers: selected }
}

async function handleToolCall(name, args) {
  const providers = cachedProviders

  if (providers.length === 0) {
    return {
      content: [{ type: 'text', text: '没有可用的 provider。请在插件配置中设置 PROVIDERS_JSON。' }],
      isError: true,
    }
  }

  switch (name) {
    case 'generate_image':
    case 'edit_image': {
      if (typeof args.prompt !== 'string' || !args.prompt.trim()) return { content: [{ type: 'text', text: 'Error: prompt is required and must be a non-empty string.' }], isError: true }
      const operation = name === 'edit_image' ? 'edit' : 'generate'
      if (operation === 'edit') {
        const hasUrl = typeof args.image_url === 'string' && args.image_url !== ''
        const hasPath = typeof args.image_path === 'string' && args.image_path !== ''
        if (args.image_path !== undefined && !hasPath) return { content: [{ type: 'text', text: 'Error: image_path must be a non-empty absolute path.' }], isError: true }
        if (hasUrl === hasPath) return { content: [{ type: 'text', text: 'Error: provide exactly one of image_url or image_path.' }], isError: true }
      }
      validateImageArguments(args)
      const selection = selectProviders(providers, args, operation === 'edit' ? 'imageEditing' : 'imageGeneration')
      if (selection.error) return { content: [{ type: 'text', text: selection.error }], isError: true }
      // 泛化模型名是提示，不是能力证据；只有精确已知的禁止编辑模型可阻止请求。
      const selected = operation === 'edit' ? selection.providers.filter(provider => MODEL_CAPABILITIES[provider.model]?.edit !== false) : selection.providers
      if (!selected.length) return { content: [{ type: 'text', text: 'None of the configured providers support image editing.' }], isError: true }
      const scope = createImageDeadline(args)
      try { return await formatResult(await runImageRequest(selected, args, operation, scope), args.output_dir, scope) } finally { scope.close() }
    }

    case 'query_image_task': {
      validateImageArguments(args)
      if (args.provider_id === undefined && args.provider_index === undefined) throw new Error('query_image_task requires provider_id or provider_index')
      if (args.operation !== undefined && !['generate', 'edit'].includes(args.operation)) throw new Error('operation 必须为 generate 或 edit')
      const selection = selectProviders(providers, args, null)
      if (selection.error) return { content: [{ type: 'text', text: selection.error }], isError: true }
      const scope = createImageDeadline(args)
      try { return await formatResult(await queryImageTask(selection.providers[0], args, scope), args.output_dir, scope) } finally { scope.close() }
    }

    case 'generate_video': {
      if (!args.prompt || typeof args.prompt !== 'string' || args.prompt.trim() === '') {
        return { content: [{ type: 'text', text: 'Error: prompt is required and must be a non-empty string.' }], isError: true }
      }
            const selection = selectProviders(providers, args, 'videoGeneration', true)
      if (selection.error) {
        return { content: [{ type: 'text', text: selection.error }], isError: true }
      }
      try {
        const result = await generateVideo(args.prompt.trim(), selection.providers[0], args)
        return {
          content: [{ type: 'text', text: `Video: ${result.url}\nProvider: ${result.provider}\nModel: ${result.model}\nTask ID: ${result.videoId}` }],
          isError: false,
          _meta: { videoUrls: [result.url] },
        }
      } catch (error) {
        return { content: [{ type: 'text', text: `视频生成失败: ${error.message}` }], isError: true }
      }
    }

    case 'edit_video': {
      if (!args.prompt || typeof args.prompt !== 'string' || args.prompt.trim() === '') {
        return { content: [{ type: 'text', text: 'Error: prompt is required.' }], isError: true }
      }
      if (!args.video_url || typeof args.video_url !== 'string') {
        return { content: [{ type: 'text', text: 'Error: video_url is required.' }], isError: true }
      }
            const selection = selectProviders(providers, args, 'videoEditing', true)
      if (selection.error) return { content: [{ type: 'text', text: selection.error }], isError: true }
      const provider = selection.providers[0]
      if (!/^grok-imagine-video(?:-|$)/i.test(provider.model)) {
        return { content: [{ type: 'text', text: 'Error: edit_video requires a Grok video model.' }], isError: true }
      }
      try {
        const result = await editGrokVideo(args.prompt.trim(), args.video_url, provider, args)
        return {
          content: [{ type: 'text', text: `Video: ${result.url}\nProvider: ${result.provider}\nModel: ${result.model}\nTask ID: ${result.videoId}` }],
          isError: false, _meta: { videoUrls: [result.url] },
        }
      } catch (error) {
        return { content: [{ type: 'text', text: `视频编辑失败: ${error.message}` }], isError: true }
      }
    }

    case 'extend_video': {
      if (!args.prompt || typeof args.prompt !== 'string' || args.prompt.trim() === '') {
        return { content: [{ type: 'text', text: 'Error: prompt is required.' }], isError: true }
      }
      if (!args.video_url || typeof args.video_url !== 'string') {
        return { content: [{ type: 'text', text: 'Error: video_url is required.' }], isError: true }
      }
            const selection = selectProviders(providers, args, 'videoExtension', true)
      if (selection.error) return { content: [{ type: 'text', text: selection.error }], isError: true }
      const provider = selection.providers[0]
      if (!/^grok-imagine-video(?:-|$)/i.test(provider.model)) {
        return { content: [{ type: 'text', text: 'Error: extend_video requires a Grok video model.' }], isError: true }
      }
      try {
        const result = await extendGrokVideo(args.prompt.trim(), args.video_url, provider, args)
        return {
          content: [{ type: 'text', text: `Video: ${result.url}\nProvider: ${result.provider}\nModel: ${result.model}\nTask ID: ${result.videoId}` }],
          isError: false, _meta: { videoUrls: [result.url] },
        }
      } catch (error) {
        return { content: [{ type: 'text', text: `视频扩展失败: ${error.message}` }], isError: true }
      }
    }

    case 'list_providers': {
      const lines = providers.map((p, i) => {
        const status = p.enabled === false ? ' [DISABLED]' : ''
        const caps = p.capabilities
        let capStr = ''
        if (caps) {
          const parts = []
          parts.push(`sizes: ${caps.sizes.join(', ')}`)
          if (caps.edit) parts.push('supports edit')
          if (caps.transparent) parts.push('supports transparent')
          parts.push(`max n: ${caps.maxN}`)
          parts.push(`returns: ${caps.format}`)
          if (caps.notes) parts.push(`note: ${caps.notes}`)
          capStr = `\n   capabilities: ${parts.join(' | ')}`
        } else {
          capStr = '\n   capabilities: unknown (模型名仅作提示；不自动降低规格)'
        }
        const imagePolicies = Object.fromEntries(['generate', 'edit'].map(operation => {
          const model = p.models?.[operation === 'edit' ? 'imageEditing' : 'imageGeneration']
          const provider = { ...p, model }
          return [operation, model ? { ...imagePolicy(provider, {}, operation), observed: imageCompatibility.get(compatibilityKey(provider, operation)) } : null]
        }))
        return `${i}. ${p.name}${status}\n   provider_id: ${p.id}\n   baseUrl: ${p.baseUrl}\n   models: ${JSON.stringify(p.models)}${capStr}\n   image_compatibility: ${JSON.stringify(imagePolicies)}`
      })
      return {
        content: [{ type: 'text', text: `Configured providers (${providers.length}):\n\n${lines.join('\n\n')}` }],
        isError: false,
      }
    }

    case 'list_models': {
      const indices = args?.provider_id !== undefined
        ? [providers.findIndex(p => p.id === args.provider_id)]
        : args?.provider_index !== undefined ? [args.provider_index] : providers.map((_, i) => i)

      const results = []
      for (const idx of indices) {
        const p = providers[idx]
        if (!p) {
          results.push(`[${idx}] INVALID INDEX`)
          continue
        }
        const r = await listModelsForProvider(p)
        if (r.success) {
          const imageModels = r.models.filter(m =>
            /image|img|vision|dall|flux|stable|banana|gemini.*image|gpt-image|agnes-image/i.test(m)
          )
          results.push(`${p.name} [provider_id: ${p.id}] (${r.models.length} models, ${imageModels.length} image models):\n  Image models: ${imageModels.join(', ') || '(none matched)'}\n  All: ${r.models.join(', ')}`)
        } else {
          results.push(`${p.name}: ERROR - ${r.error}`)
        }
      }
      return {
        content: [{ type: 'text', text: results.join('\n\n') }],
        isError: false,
      }
    }

    default:
      return {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true,
      }
  }
}

// ─── Stdio JSON-RPC transport ─────────────────────────────────────────────────

const MAX_BUFFER_SIZE = 1024 * 1024 // 1MB

function sendResponse(id, result) {
  const msg = { jsonrpc: '2.0', id, result }
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function sendError(id, code, message) {
  const msg = { jsonrpc: '2.0', id, error: { code, message } }
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function sendNotification(method, params) {
  const msg = { jsonrpc: '2.0', method, params }
  process.stdout.write(JSON.stringify(msg) + '\n')
}

async function handleMessage(msg) {
  const { id, method, params } = msg

  switch (method) {
    case 'initialize':
      sendResponse(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: {
          name: 'media-gen',
          version: '1.0.1',
        },
      })
      break

    case 'notifications/initialized':
      // no response needed for notification
      break

    case 'tools/list':
      sendResponse(id, { tools: TOOLS })
      break

    case 'tools/call': {
      try {
        const result = await handleToolCall(params.name, params.arguments || {})
        sendResponse(id, result)
      } catch (err) {
        sendResponse(id, {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true,
        })
      }
      break
    }

    case 'ping':
      sendResponse(id, {})
      break

    default:
      if (id !== undefined) {
        sendError(id, -32601, `Method not found: ${method}`)
      }
      break
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const rl = createInterface({ input: process.stdin })

  let buffer = ''
  const pending = new Set()

  rl.on('line', (line) => {
    buffer += line
    if (buffer.length > MAX_BUFFER_SIZE) {
      console.error(`[media-gen] Buffer overflow (>1MB), resetting`)
      buffer = ''
      return
    }
    try {
      const msg = JSON.parse(buffer)
      buffer = ''
      const p = handleMessage(msg).catch(err => {
        if (msg.id !== undefined) {
          sendError(msg.id, -32603, `Internal error: ${err.message}`)
        }
      }).finally(() => pending.delete(p))
      pending.add(p)
    } catch {
      // Incomplete message, wait for more lines
    }
  })

  rl.on('close', async () => {
    // Wait for all pending message handlers to complete before exiting
    if (pending.size > 0) {
      await Promise.allSettled([...pending])
    }
    process.exit(0)
  })

  process.on('SIGTERM', () => process.exit(0))
  process.on('SIGINT', () => process.exit(0))

  // Log to stderr (not stdout, which is reserved for JSON-RPC)
  console.error('[media-gen] MCP server started')
}

main()
