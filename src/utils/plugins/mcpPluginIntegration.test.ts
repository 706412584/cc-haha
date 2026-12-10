import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LoadedPlugin } from '../../types/plugin.js'

let providers: Array<{
  id: string
  name: string
  enabled: boolean
  apiFormat: 'openai_compatible'
  baseUrl: string
  models: { imageGeneration: string }
  apiKeyConfigured: boolean
  imageProtocol?: 'auto' | 'openai' | 'lupi'
  imageResponseFormat?: 'auto' | 'b64_json' | 'url'
}> = []
const credentialResults = new Map<string, string | Error>()

mock.module('../../server/services/mediaGenConfigService.js', () => ({
  MEDIA_GEN_PLUGIN_ID: 'media-gen@cc-haha-builtin',
  getMediaGenConfig: () => ({ schemaVersion: 3, providers }),
  getMediaGenProviderCredentials: async ({ providerId }: { providerId: string }) => {
    const result = credentialResults.get(providerId)
    if (result instanceof Error) throw result
    return { baseUrl: `https://${providerId}.example/v1`, apiKey: result, apiFormat: 'openai_chat' }
  },
}))

mock.module('./pluginDirectories.js', () => ({
  getPluginDataDir: () => '/plugin-data',
}))

import { extractMcpServersFromPlugins, getPluginMcpServers } from './mcpPluginIntegration.js'

const legacyEnv = {
  MEDIA_GEN_P1_NAME: '${user_config.PROVIDER_1_NAME}',
  MEDIA_GEN_P1_BASE_URL: '${user_config.PROVIDER_1_BASE_URL}',
  MEDIA_GEN_P1_API_KEY: '${user_config.PROVIDER_1_API_KEY}',
  MEDIA_GEN_P1_MODEL: '${user_config.PROVIDER_1_MODEL}',
  MEDIA_GEN_P2_NAME: '${user_config.PROVIDER_2_NAME}',
  MEDIA_GEN_P2_BASE_URL: '${user_config.PROVIDER_2_BASE_URL}',
  MEDIA_GEN_P2_API_KEY: '${user_config.PROVIDER_2_API_KEY}',
  MEDIA_GEN_P2_MODEL: '${user_config.PROVIDER_2_MODEL}',
  MEDIA_GEN_P3_NAME: '${user_config.PROVIDER_3_NAME}',
  MEDIA_GEN_P3_BASE_URL: '${user_config.PROVIDER_3_BASE_URL}',
  MEDIA_GEN_P3_API_KEY: '${user_config.PROVIDER_3_API_KEY}',
  MEDIA_GEN_P3_MODEL: '${user_config.PROVIDER_3_MODEL}',
}

const mediaPlugin = () => {
  const mcpServers = { 'media-gen': { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/mcp/media-gen-server.mjs'], env: legacyEnv } }
  return {
    name: 'media-gen',
    repository: 'media-gen@cc-haha-builtin',
    source: 'builtin',
    path: '/media-gen',
    enabled: true,
    manifest: {
      userConfig: Object.fromEntries(Object.keys(legacyEnv).map(key => [key.replace('MEDIA_GEN_P', 'PROVIDER_'), { type: 'string', required: true }])),
      mcpServers,
    },
    mcpServers,
  } as unknown as LoadedPlugin
}

const provider = (id: string, enabled = true) => ({
  id,
  name: id,
  enabled,
  apiFormat: 'openai_compatible' as const,
  baseUrl: `https://${id}.example/v1`,
  models: { imageGeneration: 'image-model' },
  apiKeyConfigured: true,
})

beforeEach(() => {
  providers = []
  credentialResults.clear()
})

describe('media-gen MCP runtime environment', () => {
  it('ignores a disabled provider with a stale credential reference', async () => {
    providers = [provider('disabled-stale', false), provider('valid')]
    credentialResults.set('disabled-stale', new Error('Referenced provider is unavailable'))
    credentialResults.set('valid', 'valid-secret')

    const servers = await getPluginMcpServers(mediaPlugin())
    const env = servers?.['plugin:media-gen:media-gen']?.env

    expect(JSON.parse(env?.MEDIA_GEN_PROVIDER_SECRETS_JSON ?? '')).toEqual({ valid: 'valid-secret' })
  })

  it('registers an installed legacy media-gen server through both loading entry points', async () => {
    providers = [provider('valid')]
    credentialResults.set('valid', 'valid-secret')

    const direct = await getPluginMcpServers(mediaPlugin())
    const aggregated = await extractMcpServersFromPlugins([mediaPlugin()])

    for (const servers of [direct, aggregated]) {
      const env = servers?.['plugin:media-gen:media-gen']?.env
      expect(JSON.parse(env?.MEDIA_GEN_PROVIDER_SECRETS_JSON ?? '')).toEqual({ valid: 'valid-secret' })
      expect(env?.MEDIA_GEN_P1_API_KEY).toBeUndefined()
      expect(env?.MEDIA_GEN_P3_MODEL).toBeUndefined()
    }
  })

  it('passes optional image defaults through both loaders without mixing secrets into provider JSON', async () => {
    providers = [{ ...provider('lupi'), imageProtocol: 'lupi', imageResponseFormat: 'url' }, provider('legacy')]
    credentialResults.set('lupi', 'lupi-secret')
    credentialResults.set('legacy', 'legacy-secret')
    const direct = await getPluginMcpServers(mediaPlugin())
    const aggregated = await extractMcpServersFromPlugins([mediaPlugin()])
    for (const servers of [direct, aggregated]) {
      const env = servers?.['plugin:media-gen:media-gen']?.env
      const config = JSON.parse(env?.MEDIA_GEN_PROVIDERS_JSON ?? '')
      expect(config.providers[0]).toMatchObject({ imageProtocol: 'lupi', imageResponseFormat: 'url' })
      expect(config.providers[1].imageProtocol).toBeUndefined()
      expect(config.providers[1].imageResponseFormat).toBeUndefined()
      expect(env?.MEDIA_GEN_PROVIDERS_JSON).not.toContain('lupi-secret')
      expect(env?.MEDIA_GEN_PROVIDERS_JSON).not.toContain('apiKeyConfigured')
      expect(JSON.parse(env?.MEDIA_GEN_PROVIDER_SECRETS_JSON ?? '')).toEqual({ lupi: 'lupi-secret', legacy: 'legacy-secret' })
    }
  })

  it('preserves identical environment variables for non-media-gen plugins', async () => {
    const plugin = {
      ...mediaPlugin(),
      name: 'other',
      repository: 'other@builtin',
      manifest: { mcpServers: { other: { command: 'node', env: { STATIC_VALUE: 'preserved' } } } },
      mcpServers: { other: { command: 'node', env: { STATIC_VALUE: 'preserved' } } },
    } as unknown as LoadedPlugin

    const direct = await getPluginMcpServers(plugin)
    const aggregated = await extractMcpServersFromPlugins([plugin])

    expect(direct?.['plugin:other:other']?.env?.STATIC_VALUE).toBe('preserved')
    expect(aggregated['plugin:other:other']?.env?.STATIC_VALUE).toBe('preserved')
  })

  it('skips one enabled stale credential reference without blocking the MCP server', async () => {
    providers = [provider('enabled-stale'), provider('valid')]
    credentialResults.set('enabled-stale', new Error('Referenced provider is unavailable'))
    credentialResults.set('valid', 'valid-secret')

    const servers = await getPluginMcpServers(mediaPlugin())
    const server = servers?.['plugin:media-gen:media-gen']

    expect(server).toBeDefined()
    expect(JSON.parse(server?.env?.MEDIA_GEN_PROVIDER_SECRETS_JSON ?? '')).toEqual({ valid: 'valid-secret' })
  })
})

describe('media-gen MCP network environment', () => {
  const withNetworkSettings = async (network: unknown, run: () => Promise<void>, extraEnv: Record<string, string> = {}) => {
    const dir = await mkdtemp(join(tmpdir(), 'media-gen-net-'))
    const keys = ['CLAUDE_CONFIG_DIR', 'CC_HAHA_SYSTEM_PROXY_URL', 'CC_HAHA_SYSTEM_PROXY_ERROR', ...Object.keys(extraEnv)]
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]))
    try {
      await writeFile(join(dir, 'settings.json'), JSON.stringify({ network }))
      process.env.CLAUDE_CONFIG_DIR = dir
      delete process.env.CC_HAHA_SYSTEM_PROXY_URL
      delete process.env.CC_HAHA_SYSTEM_PROXY_ERROR
      Object.assign(process.env, extraEnv)
      await run()
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await rm(dir, { recursive: true, force: true })
    }
  }
  const mediaEnv = async () => (await getPluginMcpServers(mediaPlugin()))?.['plugin:media-gen:media-gen']?.env

  it('injects the configured proxy with NODE_USE_ENV_PROXY and loopback NO_PROXY', async () => {
    providers = [provider('valid')]
    credentialResults.set('valid', 'valid-secret')
    await withNetworkSettings({ proxy: { mode: 'manual', url: 'http://127.0.0.1:7887' } }, async () => {
      const env = await mediaEnv()
      expect(env?.HTTPS_PROXY).toBe('http://127.0.0.1:7887')
      expect(env?.HTTP_PROXY).toBe('http://127.0.0.1:7887')
      expect(env?.NODE_USE_ENV_PROXY).toBe('1')
      expect(env?.NO_PROXY).toContain('127.0.0.1')
      expect(env?.API_TIMEOUT_MS).toBeUndefined()
      expect(JSON.parse(env?.MEDIA_GEN_PROVIDER_SECRETS_JSON ?? '')).toEqual({ valid: 'valid-secret' })
    })
  })

  it('clears inherited proxy variables in direct mode without enabling env proxy', async () => {
    providers = [provider('valid')]
    credentialResults.set('valid', 'valid-secret')
    await withNetworkSettings({ proxy: { mode: 'direct' } }, async () => {
      const env = await mediaEnv()
      expect(env?.HTTPS_PROXY).toBe('')
      expect(env?.HTTP_PROXY).toBe('')
      expect(env?.NODE_USE_ENV_PROXY).toBeUndefined()
    })
  })

  it('starts the MCP server without proxy variables when the proxy bridge reports an error', async () => {
    providers = [provider('valid')]
    credentialResults.set('valid', 'valid-secret')
    await withNetworkSettings({ proxy: { mode: 'system' } }, async () => {
      const env = await mediaEnv()
      expect(env).toBeDefined()
      expect(env).not.toHaveProperty('HTTPS_PROXY')
      expect(env).not.toHaveProperty('NODE_USE_ENV_PROXY')
      expect(JSON.parse(env?.MEDIA_GEN_PROVIDER_SECRETS_JSON ?? '')).toEqual({ valid: 'valid-secret' })
    }, { CC_HAHA_SYSTEM_PROXY_ERROR: 'system proxy bridge unavailable' })
  })
})
