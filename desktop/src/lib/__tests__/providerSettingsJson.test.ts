import { describe, expect, it } from 'vitest'

import {
  API_KEY_JSON_PLACEHOLDER,
  maskSettingsJsonSecrets,
  restoreSettingsJsonSecrets,
  stripProviderSettingsJsonEnv,
} from '../providerSettingsJson'

describe('provider settings JSON helpers', () => {
  it('masks both Anthropic API key env vars even when the values differ', () => {
    const raw = JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: 'stale-api-key',
        ANTHROPIC_AUTH_TOKEN: 'current-auth-token',
        OTHER_VALUE: 'visible',
      },
    })

    const masked = JSON.parse(maskSettingsJsonSecrets(raw)) as { env: Record<string, string> }

    expect(masked.env.ANTHROPIC_API_KEY).toBe(API_KEY_JSON_PLACEHOLDER)
    expect(masked.env.ANTHROPIC_AUTH_TOKEN).toBe(API_KEY_JSON_PLACEHOLDER)
    expect(masked.env.OTHER_VALUE).toBe('visible')
  })

  it('keeps cc-switch proxy-managed placeholders visible', () => {
    const raw = JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: 'PROXY_MANAGED',
        ANTHROPIC_AUTH_TOKEN: 'proxy-managed',
        OTHER_VALUE: 'visible',
      },
    })

    const masked = JSON.parse(maskSettingsJsonSecrets(raw)) as { env: Record<string, string> }

    expect(masked.env.ANTHROPIC_API_KEY).toBe('PROXY_MANAGED')
    expect(masked.env.ANTHROPIC_AUTH_TOKEN).toBe('proxy-managed')
    expect(masked.env.OTHER_VALUE).toBe('visible')
  })

  it('restores masked Anthropic API key env vars from their previous field values', () => {
    const previousRaw = JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: 'previous-api-key',
        ANTHROPIC_AUTH_TOKEN: 'previous-auth-token',
      },
    })
    const edited = {
      env: {
        ANTHROPIC_API_KEY: API_KEY_JSON_PLACEHOLDER,
        ANTHROPIC_AUTH_TOKEN: API_KEY_JSON_PLACEHOLDER,
      },
    }

    const restored = restoreSettingsJsonSecrets(edited, previousRaw, 'fallback-key')

    expect(restored.env.ANTHROPIC_API_KEY).toBe('previous-api-key')
    expect(restored.env.ANTHROPIC_AUTH_TOKEN).toBe('previous-auth-token')
  })

  it('strips provider-managed env vars from existing settings before preview merge', () => {
    const cleaned = stripProviderSettingsJsonEnv(
      {
        ANTHROPIC_API_KEY: 'old-api-key',
        ANTHROPIC_AUTH_TOKEN: 'old-auth-token',
        ANTHROPIC_BASE_URL: 'https://old.example.com',
        ANTHROPIC_MODEL: 'old-model',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'old-fable',
        ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: 'Old Fable',
        CLAUDE_CODE_MODEL_CONTEXT_WINDOWS: '{"old":100000}',
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
        CC_HAHA_OPENAI_OAUTH_PROVIDER: '1',
        OPENAI_CODEX_OAUTH_FILE: '/tmp/openai-oauth.json',
        CLAUDE_CODE_AUTOCOMPACT_TURNS: '90',
        CLAUDE_CODE_DISABLE_THINKING: '1',
        CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
        CLAUDE_CODE_MODEL_MAX_OUTPUT_TOKENS: '{"old-model":32000}',
        ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES: '{"old-model":["thinking"]}',
        CC_HAHA_GROK_OAUTH_PROVIDER: '1',
        GROK_OAUTH_FILE: '/tmp/grok-oauth.json',
        CC_HAHA_GROK_MODEL_CATALOG: '[]',
        CC_HAHA_DEEPSEEK_OAUTH_PROVIDER: '1',
        DEEPSEEK_OAUTH_FILE: '/tmp/deepseek-oauth.json',
        CC_HAHA_IMAGE_PROVIDER_KIND: 'openai_images',
        CC_HAHA_IMAGE_PROVIDER_ID: 'image-provider',
        CC_HAHA_IMAGE_BASE_URL: 'https://images.example.com',
        CC_HAHA_IMAGE_API_KEY: 'image-key',
        CC_HAHA_IMAGE_MODEL: 'image-model',
        CC_HAHA_IMAGE_PROTOCOL: 'openai_images',
        CC_HAHA_SEND_DISABLED_THINKING: '1',
        USER_DEFINED: 'keep-me',
      },
      ['CC_HAHA_SEND_DISABLED_THINKING'],
    )

    expect(cleaned).toEqual({ USER_DEFINED: 'keep-me' })
  })
})
