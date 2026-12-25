import * as fs from 'fs'
import * as path from 'path'
import { isEnvTruthy } from '../../utils/envUtils.js'

import type { ModelApiFormatRule } from '../../shared/modelApiFormats.js'
import {
  MODEL_CONTEXT_WINDOWS_ENV_KEY,
  MODEL_MAX_OUTPUT_TOKENS_ENV_KEY,
} from '../../utils/model/modelContextWindows.js'
import {
  isProviderManagedEnvVar,
  PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY,
} from '../../utils/managedEnvConstants.js'
import {
  IMAGE_GENERATION_API_KEY_ENV_KEY,
  IMAGE_GENERATION_BASE_URL_ENV_KEY,
  IMAGE_GENERATION_MODEL_ENV_KEY,
  IMAGE_GENERATION_PROVIDER_ID_ENV_KEY,
  IMAGE_GENERATION_PROVIDER_KIND_ENV_KEY,
  IMAGE_GENERATION_PROTOCOL_ENV_KEY,
} from '../../services/imageGeneration/config.js'
import { PROVIDER_PRESETS } from '../config/providerPresets.js'
import type {
  ApiFormat,
  ModelApiFormat,
  ProviderAuthStrategy,
  ProviderProxyConfig,
  ProvidersIndex,
  SavedProvider,
} from '../types/provider.js'
import {
  BUILT_IN_PROVIDER_IDS,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
  GROK_OFFICIAL_PROVIDER_ID,
  ModelContextWindowsSchema,
  OPENAI_OFFICIAL_PROVIDER_ID,
  PROVIDER_DEEPSEEK_ACCOUNT_MODEL_IDS_SCHEMA_VERSION,
  PROVIDER_ENV_OWNER_SCHEMA_VERSION,
  PROVIDER_TOOL_SEARCH_OPT_IN_SCHEMA_VERSION,
} from '../types/provider.js'
import {
  getClaudeCodeModelCapabilities,
  resolveModelReasoningProfile,
  type ModelReasoningProviderKind,
} from '../../shared/modelReasoning.js'
import {
  ATTRIBUTION_HEADER_ENV_KEY,
  attributionHeaderEnvForModel,
} from './attributionHeaderPolicy.js'
import {
  OPENAI_CODEX_OAUTH_FILE_ENV_KEY,
  OPENAI_OAUTH_PROVIDER_ENV_KEY,
  buildOpenAIOfficialRuntimeEnv,
  isOpenAIOfficialProviderId,
} from './openaiOfficialProvider.js'
import {
  GROK_MODEL_CATALOG_ENV_KEY,
  GROK_OAUTH_FILE_ENV_KEY,
  GROK_OAUTH_PROVIDER_ENV_KEY,
  buildGrokOfficialRuntimeEnv,
  isGrokOfficialProviderId,
} from './grokOfficialProvider.js'
import {
  DEEPSEEK_ACCOUNT_PROVIDER,
  DEEPSEEK_OAUTH_FILE_ENV_KEY,
  DEEPSEEK_OAUTH_PROVIDER_ENV_KEY,
  applyDeepSeekAccountRuntimeEnv,
  migrateLegacyDeepSeekAccountModels,
  isDeepSeekAccountProviderId,
} from './deepseekAccountProvider.js'

// Lazy: evaluating the key list at module-eval time reads env-key constants
// exported by grokOfficialProvider/openaiOfficialProvider, which sit in an
// import cycle with this file — depending on entry order those bindings can
// still be uninitialized (TDZ). Resolving on first use avoids that.
export function getManagedProviderEnvKeyList(): string[] {
  return [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ENABLE_TOOL_SEARCH',
  'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS',
  'CLAUDE_CODE_DISABLE_THINKING',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION',
  'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
  'ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
  'CLAUDE_CODE_AUTOCOMPACT_TURNS',
  ATTRIBUTION_HEADER_ENV_KEY,
  MODEL_CONTEXT_WINDOWS_ENV_KEY,
  MODEL_MAX_OUTPUT_TOKENS_ENV_KEY,
  PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY,
  OPENAI_OAUTH_PROVIDER_ENV_KEY,
  OPENAI_CODEX_OAUTH_FILE_ENV_KEY,
  GROK_OAUTH_PROVIDER_ENV_KEY,
  GROK_OAUTH_FILE_ENV_KEY,
  GROK_MODEL_CATALOG_ENV_KEY,
  DEEPSEEK_OAUTH_PROVIDER_ENV_KEY,
  DEEPSEEK_OAUTH_FILE_ENV_KEY,
  IMAGE_GENERATION_PROVIDER_KIND_ENV_KEY,
  IMAGE_GENERATION_PROVIDER_ID_ENV_KEY,
  IMAGE_GENERATION_BASE_URL_ENV_KEY,
  IMAGE_GENERATION_API_KEY_ENV_KEY,
  IMAGE_GENERATION_MODEL_ENV_KEY,
  IMAGE_GENERATION_PROTOCOL_ENV_KEY,
] as unknown as string[]
}

const CUSTOM_PROVIDER_MODEL_CAPABILITIES =
  'thinking,effort,adaptive_thinking,xhigh_effort,max_effort'
const XIAOMI_MIMO_MODEL_CAPABILITIES = 'thinking'
const KIMI_K3_MODEL_CAPABILITIES = 'thinking,required_thinking,effort,xhigh_effort,max_effort'
const KIMI_CODING_FALLBACK_MODEL_CAPABILITIES = 'thinking,required_thinking'
const AUTH_ENV_KEYS = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'])
const MODEL_SLOTS = ['main', 'haiku', 'sonnet', 'opus'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isProviderModels(value: unknown): value is SavedProvider['models'] {
  return (
    isRecord(value) &&
    typeof value.main === 'string' &&
    (value.fable === undefined || typeof value.fable === 'string') &&
    typeof value.haiku === 'string' &&
    typeof value.sonnet === 'string' &&
    typeof value.opus === 'string'
  )
}

function isProviderModel1mSupport(value: unknown): value is SavedProvider['model1mSupport'] {
  return (
    isRecord(value) &&
    MODEL_SLOTS.every((slot) => typeof value[slot] === 'boolean')
  )
}

function isImageGenerationConfig(
  value: unknown,
): value is NonNullable<SavedProvider['imageGeneration']> {
  return (
    isRecord(value) &&
    typeof value.model === 'string' &&
    (value.baseUrl === undefined || typeof value.baseUrl === 'string') &&
    (value.apiKey === undefined || typeof value.apiKey === 'string')
  )
}

function isSavedProvider(value: unknown): value is SavedProvider {
  if (!isRecord(value)) return false
  const runtimeKind = value.runtimeKind
  return (
    typeof value.id === 'string' &&
    typeof value.presetId === 'string' &&
    typeof value.name === 'string' &&
    typeof value.apiKey === 'string' &&
    typeof value.baseUrl === 'string' &&
    (
      runtimeKind === undefined ||
      runtimeKind === 'anthropic_compatible' ||
      runtimeKind === 'openai_oauth' ||
      runtimeKind === 'grok_oauth' ||
      runtimeKind === 'deepseek_oauth'
    ) &&
    isProviderModels(value.models) &&
    (value.model1mSupport === undefined || isProviderModel1mSupport(value.model1mSupport)) &&
    (value.imageGeneration === undefined || isImageGenerationConfig(value.imageGeneration)) &&
    (value.proxy === undefined || isProviderProxyConfig(value.proxy))
  )
}

function isProviderProxyConfig(value: unknown): value is ProviderProxyConfig {
  if (!isRecord(value)) return false
  return (
    (value.mode === 'follow_global' || value.mode === 'direct' || value.mode === 'manual') &&
    (value.url === undefined || typeof value.url === 'string')
  )
}

export function normalizeToolSearchEnabled(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['0', 'false', 'off', 'no'].includes(normalized)) return false
    if (['1', 'true', 'on', 'yes', 'auto'].includes(normalized) || normalized.startsWith('auto:')) {
      return true
    }
  }
  return false
}

export function normalizeDisableExperimentalBetas(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['0', 'false', 'off', 'no'].includes(normalized)) return false
    if (['1', 'true', 'on', 'yes'].includes(normalized)) return true
  }
  return false
}

export function normalizeModelMapping(models: SavedProvider['models']): SavedProvider['models'] {
  const main = models.main.trim()
  return {
    main,
    ...(models.fable?.trim() ? { fable: models.fable.trim() } : {}),
    haiku: models.haiku.trim() || main,
    sonnet: models.sonnet.trim() || main,
    opus: models.opus.trim() || main,
  }
}

function normalizeModel1mSupport(
  model1mSupport: SavedProvider['model1mSupport'] | undefined,
): SavedProvider['model1mSupport'] | undefined {
  if (!model1mSupport) return undefined
  const normalized = {
    main: model1mSupport.main === true,
    fable: model1mSupport.fable === true,
    haiku: model1mSupport.haiku === true,
    sonnet: model1mSupport.sonnet === true,
    opus: model1mSupport.opus === true,
  }
  return Object.values(normalized).some(Boolean) ? normalized : undefined
}

export function normalizeImageGeneration(
  value: SavedProvider['imageGeneration'] | undefined,
): SavedProvider['imageGeneration'] | undefined {
  const model = value?.model.trim()
  if (!model) return undefined
  const { model: _model, baseUrl: _baseUrl, apiKey: _apiKey, protocol, ...rest } = value!
  const baseUrl = value?.baseUrl?.trim()
  const apiKey = value?.apiKey?.trim()
  return {
    ...rest,
    protocol: protocol ?? 'openai_images',
    model,
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
  }
}

export function applyModel1mSupport(model: string, enabled: boolean | undefined): string {
  const trimmed = model.trim()
  if (!enabled) return trimmed
  return `${trimmed.replace(/\[1m\]$/i, '').replace(/:1m$/i, '').trim()}[1m]`
}

function applyModel1mSupportMapping(
  models: SavedProvider['models'],
  model1mSupport: SavedProvider['model1mSupport'] | undefined,
): SavedProvider['models'] {
  return {
    main: applyModel1mSupport(models.main, model1mSupport?.main),
    ...(models.fable !== undefined
      ? { fable: applyModel1mSupport(models.fable, model1mSupport?.fable) }
      : {}),
    haiku: applyModel1mSupport(models.haiku, model1mSupport?.haiku),
    sonnet: applyModel1mSupport(models.sonnet, model1mSupport?.sonnet),
    opus: applyModel1mSupport(models.opus, model1mSupport?.opus),
  }
}

/**
 * Load-time guard for the per-provider proxy override. Invalid shapes and
 * `manual` without a URL degrade to absent (follow global) rather than
 * blocking the whole index from loading.
 */
export function normalizeProviderProxyConfig(value: unknown): ProviderProxyConfig | undefined {
  if (!isProviderProxyConfig(value)) return undefined
  if (value.mode === 'manual') {
    const url = value.url?.trim()
    if (!url) return undefined
    return { mode: 'manual', url }
  }
  return { mode: value.mode }
}

export function normalizeSavedProvider(provider: SavedProvider): SavedProvider {
  const {
    disableExperimentalBetas: rawDisableExperimentalBetas,
    imageGeneration: rawImageGeneration,
    model1mSupport: rawModel1mSupport,
    proxy: rawProxy,
    supportsNestedToolResultMedia: rawSupportsNestedToolResultMedia,
    ...rest
  } = provider as SavedProvider & { proxy?: unknown }
  const rawProvider = provider as SavedProvider & Record<string, unknown>
  const model1mSupport = normalizeModel1mSupport(rawModel1mSupport)
  const imageGeneration = normalizeImageGeneration(rawImageGeneration)
  const proxy = normalizeProviderProxyConfig(rawProxy)
  return {
    ...rest,
    apiFormat: provider.apiFormat ?? 'anthropic',
    runtimeKind: provider.runtimeKind ?? 'anthropic_compatible',
    models: normalizeModelMapping(provider.models),
    ...(proxy !== undefined && { proxy }),
    toolSearchEnabled: normalizeToolSearchEnabled(rawProvider.toolSearchEnabled),
    ...(typeof rawSupportsNestedToolResultMedia === 'boolean'
      ? { supportsNestedToolResultMedia: rawSupportsNestedToolResultMedia }
      : {}),
    ...(normalizeDisableExperimentalBetas(rawDisableExperimentalBetas) ? { disableExperimentalBetas: true } : {}),
    ...(model1mSupport !== undefined ? { model1mSupport } : {}),
    ...(imageGeneration !== undefined ? { imageGeneration } : {}),
  }
}

function buildImageGenerationManagedEnv(
  provider: SavedProvider,
): Record<string, string> {
  const imageGeneration = normalizeImageGeneration(provider.imageGeneration)
  if (!imageGeneration) return {}

  return {
    [IMAGE_GENERATION_PROVIDER_KIND_ENV_KEY]: 'openai_images',
    [IMAGE_GENERATION_PROVIDER_ID_ENV_KEY]: provider.id,
    [IMAGE_GENERATION_BASE_URL_ENV_KEY]: imageGeneration.baseUrl ?? provider.baseUrl,
    [IMAGE_GENERATION_API_KEY_ENV_KEY]: imageGeneration.apiKey ?? provider.apiKey,
    [IMAGE_GENERATION_MODEL_ENV_KEY]: imageGeneration.model,
    [IMAGE_GENERATION_PROTOCOL_ENV_KEY]: imageGeneration.protocol ?? 'openai_images',
  }
}

function defaultProviderOrder(providers: SavedProvider[]): string[] {
  return [
    ...providers.map((provider) => provider.id),
    ...BUILT_IN_PROVIDER_IDS,
  ]
}

function normalizeProviderOrder(value: unknown, providers: SavedProvider[]): string[] {
  const providerIds = providers.map((provider) => provider.id)
  const knownIds = new Set<string>([
    ...providerIds,
    ...BUILT_IN_PROVIDER_IDS,
  ])
  const source = Array.isArray(value)
    ? value
    : defaultProviderOrder(providers)
  const seen = new Set<string>()
  const order: string[] = []

  for (const id of source) {
    if (typeof id !== 'string' || !knownIds.has(id) || seen.has(id)) continue
    seen.add(id)
    order.push(id)
  }

  for (const id of defaultProviderOrder(providers)) {
    if (seen.has(id)) continue
    seen.add(id)
    order.push(id)
  }

  return order
}

/**
 * Keep each built-in provider's valid per-model window overrides. One bad
 * value drops only itself, so a hand-edited index never loses the rest.
 */
export function normalizeOfficialProviderContextWindows(
  value: unknown,
): Record<string, Record<string, number>> {
  if (!isRecord(value)) return {}
  const normalized: Record<string, Record<string, number>> = {}
  for (const [providerId, windows] of Object.entries(value)) {
    if (!isRecord(windows)) continue
    const valid = Object.fromEntries(
      Object.entries(windows).filter(([model, window]) =>
        model.trim() !== '' &&
        ModelContextWindowsSchema.safeParse({ [model]: window }).success),
    ) as Record<string, number>
    if (Object.keys(valid).length > 0) normalized[providerId] = valid
  }
  return normalized
}

export function normalizeProvidersIndex(value: unknown): ProvidersIndex | null {
  if (!isRecord(value) || !Array.isArray(value.providers)) {
    return null
  }

  const {
    activeProviderId: legacyActiveProviderId,
    providerOrder: rawProviderOrder,
    officialProviderModels: rawOfficialProviderModels,
    officialProviderContextWindows: rawOfficialProviderContextWindows,
    ...rest
  } = value
  const schemaVersion = typeof value.schemaVersion === 'number' ? value.schemaVersion : 1
  const providers = value.providers
    .filter(isSavedProvider)
    .map((provider) => normalizeSavedProvider(provider))
    .map((provider) => schemaVersion < PROVIDER_TOOL_SEARCH_OPT_IN_SCHEMA_VERSION
      ? { ...provider, toolSearchEnabled: false }
      : provider)
  const rawActiveId =
    typeof value.activeId === 'string'
      ? value.activeId
      : typeof legacyActiveProviderId === 'string'
        ? legacyActiveProviderId
        : null
  const activeId = rawActiveId && (
    providers.some((provider) => provider.id === rawActiveId) ||
    isOpenAIOfficialProviderId(rawActiveId) ||
    isGrokOfficialProviderId(rawActiveId) ||
    isDeepSeekAccountProviderId(rawActiveId)
  )
    ? rawActiveId
    : null
  const officialProviderModels: Record<string, unknown> = isRecord(rawOfficialProviderModels)
    ? { ...rawOfficialProviderModels }
    : {}
  for (const id of BUILT_IN_PROVIDER_IDS) {
    if (isProviderModels(officialProviderModels[id])) {
      officialProviderModels[id] = normalizeModelMapping(officialProviderModels[id])
    } else {
      delete officialProviderModels[id]
    }
  }
  // Readers can see an index the startup migration has not rewritten yet.
  const deepSeekAccountModels = officialProviderModels[DEEPSEEK_ACCOUNT_PROVIDER_ID]
  if (
    schemaVersion < PROVIDER_DEEPSEEK_ACCOUNT_MODEL_IDS_SCHEMA_VERSION &&
    isProviderModels(deepSeekAccountModels)
  ) {
    officialProviderModels[DEEPSEEK_ACCOUNT_PROVIDER_ID] =
      migrateLegacyDeepSeekAccountModels(deepSeekAccountModels)
  }

  return {
    ...rest,
    schemaVersion,
    activeId,
    providers,
    providerOrder: normalizeProviderOrder(rawProviderOrder, providers),
    officialProviderModels,
    officialProviderContextWindows:
      normalizeOfficialProviderContextWindows(rawOfficialProviderContextWindows),
  }
}

export function getPresetDefaultEnv(presetId: string): Record<string, string> {
  return PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.defaultEnv ?? {}
}

export function getPresetReasoningProviderKind(
  presetId: string,
): ModelReasoningProviderKind | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.reasoningProviderKind
}

function omitAuthEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !AUTH_ENV_KEYS.has(key.toUpperCase())),
  )
}

export function getPresetAuthStrategy(presetId: string): ProviderAuthStrategy {
  return PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.authStrategy ?? 'auth_token'
}

/**
 * Per-model protocol rules for path-bound gateways. Resolved from the preset
 * rather than the saved provider on purpose: the rules ship with the app version,
 * so they need neither persistence nor a migration nor an edit-form control.
 */
export function getPresetModelApiFormats(presetId: string): ModelApiFormatRule<ModelApiFormat>[] {
  return PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.modelApiFormats ?? []
}

export function getPresetUpstreamHeaders(presetId: string): Record<string, string> {
  return PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.upstreamHeaders ?? {}
}

/**
 * The format this provider's record stands for.
 *
 * Normally that is simply the saved `apiFormat`. A preset that declares per-model
 * rules is the exception: a single recorded value cannot express a per-model
 * split, so the preset — not the record — is authoritative for those. Without
 * this, anything that writes the record an unhelpful format (a cc-switch import
 * defaulting to anthropic, a hand edit, the format dropdown) would silently
 * disable every rule and point the CLI straight at the upstream.
 */
export function resolveProviderApiFormat(
  provider: Pick<SavedProvider, 'presetId' | 'apiFormat'>,
): ApiFormat {
  const providerFormat = provider.apiFormat ?? 'anthropic'
  if (getPresetModelApiFormats(provider.presetId).length === 0) return providerFormat
  return PROVIDER_PRESETS.find((preset) => preset.id === provider.presetId)?.apiFormat ?? providerFormat
}

function getPresetModelContextWindows(presetId: string): Record<string, number> {
  return PROVIDER_PRESETS.find((preset) => preset.id === presetId)?.modelContextWindows ?? {}
}

function isXiaomiMimoProvider(provider: SavedProvider, models: SavedProvider['models']): boolean {
  const baseUrl = provider.baseUrl.toLowerCase()
  const modelIds = Object.values(models).map((model) => model.toLowerCase())
  return (
    baseUrl.includes('xiaomimimo.com') ||
    modelIds.some((model) => /^mimo-v\d/i.test(model))
  )
}

function getCustomProviderModelCapabilities(
  provider: SavedProvider,
  models: SavedProvider['models'],
): string {
  if (isXiaomiMimoProvider(provider, models)) {
    return XIAOMI_MIMO_MODEL_CAPABILITIES
  }
  return CUSTOM_PROVIDER_MODEL_CAPABILITIES
}

function normalizeCapabilityModelId(model: string): string {
  const normalized = model
    .trim()
    .replace(/\[1m\]$/i, '')
    .replace(/:1m$/i, '')
    .toLowerCase()
  const unqualified = normalized.slice(normalized.lastIndexOf('/') + 1)
  return unqualified.replace(/(\d)\.(\d)/g, '$1-$2')
}

function getKimiModelCapabilities(model: string): string {
  const normalized = normalizeCapabilityModelId(model)
  return normalized === 'k3'
    ? KIMI_K3_MODEL_CAPABILITIES
    : KIMI_CODING_FALLBACK_MODEL_CAPABILITIES
}

function getProviderCapabilityEnv(
  provider: SavedProvider,
  models: SavedProvider['models'],
): Record<string, string> {
  const apiFormat = resolveProviderApiFormat(provider)
  const providerKind = getPresetReasoningProviderKind(provider.presetId)
  if (provider.presetId === 'custom') {
    // Custom providers keep the broad custom capability set, unless a slot's
    // model resolves to a concrete reasoning profile (e.g. a GLM Coding Plan
    // alias saved as a custom provider) — then the profile is more precise.
    const customCapabilities = (model: string): string => {
      const profile = resolveModelReasoningProfile(
        model,
        provider.apiFormat ?? 'anthropic',
      )
      return profile && profile.family !== 'generic'
        ? profile.claudeCodeCapabilities
        : getCustomProviderModelCapabilities(provider, models)
    }
    const capabilities = getCustomProviderModelCapabilities(provider, models)
    return {
      ...(models.fable
        ? { ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES: customCapabilities(models.fable) }
        : {}),
      ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: customCapabilities(models.haiku),
      ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: customCapabilities(models.sonnet),
      ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: customCapabilities(models.opus),
    }
  }
  if (provider.presetId === 'kimi') {
    return {
      ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: getKimiModelCapabilities(models.haiku),
      ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: getKimiModelCapabilities(models.sonnet),
      ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: getKimiModelCapabilities(models.opus),
    }
  }

  return {
    ...(models.fable
      ? {
          ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES:
            getClaudeCodeModelCapabilities(models.fable, apiFormat, undefined, providerKind),
        }
      : {}),
    ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES:
      getClaudeCodeModelCapabilities(models.haiku, apiFormat, undefined, providerKind),
    ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES:
      getClaudeCodeModelCapabilities(models.sonnet, apiFormat, undefined, providerKind),
    ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES:
      getClaudeCodeModelCapabilities(models.opus, apiFormat, undefined, providerKind),
  }
}

export function resolveProviderApiKey(
  provider: SavedProvider,
  presetDefaultEnv: Record<string, string>,
): string {
  return provider.apiKey
    || presetDefaultEnv.ANTHROPIC_AUTH_TOKEN
    || presetDefaultEnv.ANTHROPIC_API_KEY
    || ''
}

export function buildProviderAuthEnv(
  provider: SavedProvider,
  presetDefaultEnv: Record<string, string>,
  needsProxy: boolean,
): Record<string, string> {
  if (needsProxy) {
    return { ANTHROPIC_API_KEY: 'proxy-managed' }
  }

  const strategy = provider.authStrategy ?? getPresetAuthStrategy(provider.presetId)
  const key = resolveProviderApiKey(provider, presetDefaultEnv)

  switch (strategy) {
    case 'api_key':
      return key ? { ANTHROPIC_API_KEY: key } : {}
    case 'auth_token':
    case 'auth_token_empty_api_key':
      return {
        ANTHROPIC_API_KEY: '',
        ...(key ? { ANTHROPIC_AUTH_TOKEN: key } : {}),
      }
    case 'dual_same_token':
      return key ? { ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: key } : {}
    case 'dual_dummy':
      return { ANTHROPIC_API_KEY: 'dummy', ANTHROPIC_AUTH_TOKEN: 'dummy' }
  }
}

// Built lazily: this module participates in an import cycle with
// grokOfficialProvider/openaiOfficialProvider (they import the env keys they
// manage, this file imports their runtime-env builders). Eager top-level
// evaluation hit the cycle mid-initialization and threw a TDZ
// ReferenceError for GROK_OAUTH_PROVIDER_ENV_KEY depending on entry order.
let managedProviderEnvKeys: Set<string> | undefined

function getManagedProviderEnvKeys(): Set<string> {
  if (!managedProviderEnvKeys) {
    managedProviderEnvKeys = new Set<string>(
      getManagedProviderEnvKeyList().map((key) => key.toUpperCase()),
    )
    for (const preset of PROVIDER_PRESETS) {
      for (const key of Object.keys(preset.defaultEnv ?? {})) {
        managedProviderEnvKeys.add(key.toUpperCase())
      }
    }
  }
  return managedProviderEnvKeys
}

export function getManagedEnvKeys(): string[] {
  return [...getManagedProviderEnvKeys()]
}

export function isManagedProviderEnvKey(key: string): boolean {
  const normalizedKey = key.toUpperCase()
  return (
    getManagedProviderEnvKeys().has(normalizedKey) ||
    isProviderManagedEnvVar(normalizedKey)
  )
}

export function providerNeedsProxy(
  apiFormat: ApiFormat,
  supportsNestedToolResultMedia?: boolean,
): boolean {
  return apiFormat !== 'anthropic' || supportsNestedToolResultMedia === false
}

export function buildProviderManagedEnv(
  provider: SavedProvider,
  options?: { proxyPath?: string; serverPort?: number },
): Record<string, string> {
  if (provider.runtimeKind === 'openai_oauth') {
    return buildOpenAIOfficialRuntimeEnv(provider.models, provider.modelContextWindows)
  }
  if (provider.runtimeKind === 'grok_oauth') {
    return buildGrokOfficialRuntimeEnv(provider.models, provider.modelContextWindows)
  }
  if (provider.runtimeKind === 'deepseek_oauth') {
    // Same request shape as the DeepSeek API provider; only the credential
    // differs (see applyDeepSeekAccountRuntimeEnv).
    return applyDeepSeekAccountRuntimeEnv(
      buildProviderManagedEnv(
        { ...provider, runtimeKind: 'anthropic_compatible', apiKey: '' },
        options,
      ),
    )
  }

  const apiFormat: ApiFormat = resolveProviderApiFormat(provider)
  // Anthropic-format providers normally connect directly to the upstream. When
  // the provider opts out of nested tool-result media, route through the proxy
  // so images/documents are lifted out of tool_result before forwarding. A
  // preset with per-model rules resolves to an OpenAI format here, which also
  // forces the proxy — the only place those rules are applied.
  const needsProxy = providerNeedsProxy(apiFormat, provider.supportsNestedToolResultMedia)
  const proxyPath = options?.proxyPath ?? '/proxy'
  const serverPort = options?.serverPort ?? 3456
  const baseUrl = needsProxy
    ? `http://127.0.0.1:${serverPort}${proxyPath}`
    : provider.baseUrl

  const models = normalizeModelMapping(provider.models)
  const runtimeModels = applyModel1mSupportMapping(models, provider.model1mSupport)
  const modelContextWindows = {
    ...getPresetModelContextWindows(provider.presetId),
    ...(provider.modelContextWindows ?? {}),
  }

  const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
  const providerCapabilityEnv = getProviderCapabilityEnv(provider, models)
  const preset = PROVIDER_PRESETS.find((entry) => entry.id === provider.presetId)
  const customProviderCapabilities = getCustomProviderModelCapabilities(provider, models)
  const matchingSlotCapabilities = [
    ['haiku', 'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES'],
    ['sonnet', 'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES'],
    ['opus', 'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES'],
  ] as const
  const matchedSlot = matchingSlotCapabilities
    .find(([slot]) => models[slot].toLowerCase() === models.main.toLowerCase())
  const matchedSlotCapabilities = matchedSlot
    ? providerCapabilityEnv[matchedSlot[1]] ?? presetDefaultEnv[matchedSlot[1]]
    : undefined
  const mainModelCapabilities = provider.presetId === 'custom'
    ? customProviderCapabilities
    : matchedSlotCapabilities
      ?? (models.main !== preset?.defaultModels.main
        ? customProviderCapabilities
        : presetDefaultEnv.ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES)
  const maxOutputTokens = provider.requestCompatibility?.maxOutputTokens

  return {
    ...omitAuthEnv(presetDefaultEnv),
    ...providerCapabilityEnv,
    ...(mainModelCapabilities
      ? { ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES: mainModelCapabilities }
      : {}),
    ...(typeof maxOutputTokens === 'number' && Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0 && {
      [PROVIDER_MAX_OUTPUT_TOKENS_ENV_KEY]: String(maxOutputTokens),
    }),
    ...(provider.autoCompactWindow !== undefined && {
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(provider.autoCompactWindow),
    }),
    ...(provider.autoCompactPercent !== undefined && {
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(provider.autoCompactPercent),
    }),
    // Proactive turn-limit compaction is opt-in per provider: true injects the
    // CLI's 90-assistant-reply threshold (AUTOCOMPACT_ASSISTANT_TURNS in
    // autoCompact.ts) for relays that cap a conversation's turn count
    // (星驰 / keyruo), and a positive number carries a custom threshold so a
    // manually edited CLAUDE_CODE_AUTOCOMPACT_TURNS survives provider saves.
    // Unset leaves the CLI default (off) while the post-400 handler in
    // conversationService stays on; false also turns that handler off and
    // pins the threshold to 0.
    ...(provider.autoCompactOnTurnLimit === true && {
      CLAUDE_CODE_AUTOCOMPACT_TURNS: '90',
    }),
    ...(typeof provider.autoCompactOnTurnLimit === 'number' && {
      CLAUDE_CODE_AUTOCOMPACT_TURNS: String(provider.autoCompactOnTurnLimit),
    }),
    ...(provider.autoCompactOnTurnLimit === false && {
      CLAUDE_CODE_AUTOCOMPACT_TURNS: '0',
    }),
    ...(Object.keys(modelContextWindows).length > 0 && {
      [MODEL_CONTEXT_WINDOWS_ENV_KEY]: JSON.stringify(modelContextWindows),
    }),
    ...(provider.modelMaxOutputTokens && Object.keys(provider.modelMaxOutputTokens).length > 0 && {
      [MODEL_MAX_OUTPUT_TOKENS_ENV_KEY]: JSON.stringify(provider.modelMaxOutputTokens),
    }),
    ...(apiFormat === 'anthropic' && {
      ENABLE_TOOL_SEARCH: provider.toolSearchEnabled === true ? 'true' : 'false',
    }),
    // Sticky compatibility flag: when cc-haha previously observed this
    // provider rejecting Anthropic's `thinking` field with a 4xx (e.g.
    // Bedrock proxies returning "additionalModelRequestFields not
    // supported"), force `CLAUDE_CODE_DISABLE_THINKING=1` so subsequent
    // sidecar launches skip thinking entirely. Cleared automatically by
    // updateProvider() so editing config gives the new setup a fresh
    // chance.
    ...(provider.thinkingIncompatible === true && {
      CLAUDE_CODE_DISABLE_THINKING: '1',
    }),
    ...(provider.disableExperimentalBetas === true && {
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    }),
    ANTHROPIC_BASE_URL: baseUrl,
    ...buildProviderAuthEnv(provider, presetDefaultEnv, needsProxy),
    ANTHROPIC_MODEL: runtimeModels.main,
    ...(runtimeModels.fable && {
      ANTHROPIC_DEFAULT_FABLE_MODEL: runtimeModels.fable,
    }),
    ANTHROPIC_DEFAULT_HAIKU_MODEL: runtimeModels.haiku,
    ANTHROPIC_DEFAULT_SONNET_MODEL: runtimeModels.sonnet,
    ANTHROPIC_DEFAULT_OPUS_MODEL: runtimeModels.opus,
    ...attributionHeaderEnvForModel(runtimeModels.main),
    ...buildImageGenerationManagedEnv(provider),
    // Per-provider custom request headers. Persisted on the provider so a
    // non-default provider can carry its own header set; the shared
    // settings.json only reflects the active provider, so a non-default
    // provider's custom headers would otherwise be lost on save.
    ...(provider.customHeaders?.trim()
      ? { ANTHROPIC_CUSTOM_HEADERS: provider.customHeaders }
      : {}),
  }
}

export function applyProviderRuntimeModel(
  env: Record<string, string>,
  model: string,
): void {
  const normalizedModel = model.trim()
  const activeCapabilities =
    env.ANTHROPIC_MODEL?.toLowerCase() === normalizedModel.toLowerCase()
      ? env.ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES
      : undefined
  env.ANTHROPIC_MODEL = normalizedModel

  const matchingSlot = [
    ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES'],
    ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES'],
    ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES'],
  ].find(([modelKey]) => env[modelKey]?.toLowerCase() === normalizedModel.toLowerCase())

  const capabilities = activeCapabilities ?? (matchingSlot ? env[matchingSlot[1]!] : undefined)
  if (capabilities === undefined) {
    delete env.ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES
  } else {
    env.ANTHROPIC_MODEL_SUPPORTED_CAPABILITIES = capabilities
  }
}

function readProvidersIndex(configDir: string): ProvidersIndex | null {
  try {
    const raw = fs.readFileSync(path.join(configDir, 'cc-haha', 'providers.json'), 'utf-8')
    return normalizeProvidersIndex(JSON.parse(raw))
  } catch {
    return null
  }
}

export type SavedProviderRuntime = {
  provider: SavedProvider
  needsProxy: boolean
}

/**
 * Read one saved API provider by id for a per-Agent route. Account sign-ins
 * (OpenAI/Grok/DeepSeek) and Claude Official carry their credential in the
 * process-wide transport, so they cannot serve a single request in a process
 * that runs another provider; they are reported as missing here.
 */
export function readSavedProviderRuntime(
  configDir: string,
  providerId: string,
): SavedProviderRuntime | null {
  try {
    const raw = fs.readFileSync(path.join(configDir, 'cc-haha', 'providers.json'), 'utf-8')
    const index = normalizeProvidersIndex(JSON.parse(raw))
    const provider = index?.providers.find((entry) => entry.id === providerId)
    if (
      !provider ||
      provider.runtimeKind !== 'anthropic_compatible' ||
      provider.presetId === 'official'
    ) return null
    return {
      provider,
      needsProxy: providerNeedsProxy(
        resolveProviderApiFormat(provider),
        provider.supportsNestedToolResultMedia,
      ),
    }
  } catch {
    return null
  }
}

function buildActiveProviderManagedEnv(
  index: ProvidersIndex,
  options?: { serverPort?: number },
): Record<string, string> | null {
  if (!index.activeId) return null

  if (isOpenAIOfficialProviderId(index.activeId)) {
    return buildOpenAIOfficialRuntimeEnv(
      index.officialProviderModels[OPENAI_OFFICIAL_PROVIDER_ID],
      index.officialProviderContextWindows[OPENAI_OFFICIAL_PROVIDER_ID],
    )
  }
  if (isGrokOfficialProviderId(index.activeId)) {
    return buildGrokOfficialRuntimeEnv(
      index.officialProviderModels[GROK_OFFICIAL_PROVIDER_ID],
      index.officialProviderContextWindows[GROK_OFFICIAL_PROVIDER_ID],
    )
  }
  if (isDeepSeekAccountProviderId(index.activeId)) {
    const models = index.officialProviderModels[DEEPSEEK_ACCOUNT_PROVIDER_ID]
    return buildProviderManagedEnv(
      { ...DEEPSEEK_ACCOUNT_PROVIDER, ...(models && { models }) },
      { serverPort: options?.serverPort },
    )
  }

  const provider = index.providers.find((entry) => entry.id === index.activeId)
  if (!provider) return null

  return buildProviderManagedEnv(provider, {
    serverPort: options?.serverPort,
  })
}

export function readActiveProviderManagedEnv(
  configDir: string,
  options?: { serverPort?: number },
): Record<string, string> | null {
  const index = readProvidersIndex(configDir)
  return index ? buildActiveProviderManagedEnv(index, options) : null
}

export function activeProviderNeedsProxy(configDir: string): boolean {
  const index = readProvidersIndex(configDir)
  if (
    !index?.activeId ||
    isOpenAIOfficialProviderId(index.activeId) ||
    isGrokOfficialProviderId(index.activeId) ||
    isDeepSeekAccountProviderId(index.activeId)
  ) {
    return false
  }

  const provider = index.providers.find((entry) => entry.id === index.activeId)
  if (!provider) return false

  // Keep in sync with buildProviderManagedEnv: anthropic-format providers
  // that opt out of nested tool-result media also route through the proxy,
  // and a preset with per-model rules resolves to an OpenAI format.
  return providerNeedsProxy(
    resolveProviderApiFormat(provider),
    provider.supportsNestedToolResultMedia,
  )
}

export function resolveManagedSettingsModelForActiveProvider(
  settings: Record<string, unknown>,
  activeProviderId: string,
  activeProvider?: SavedProvider | null,
): { model?: string; modelContext?: string; envModel?: string } {
  if (settings.providerEnvOwner !== activeProviderId) {
    return {}
  }
  const env = (settings.env as Record<string, unknown> | undefined) ?? {}
  const envModel = typeof env.ANTHROPIC_MODEL === 'string' && env.ANTHROPIC_MODEL.trim()
    ? env.ANTHROPIC_MODEL.trim()
    : undefined
  if (activeProvider) {
    const expectedMain = applyModel1mSupportMapping(
      normalizeModelMapping(activeProvider.models),
      activeProvider.model1mSupport,
    ).main
    // When providers.json is updated externally (for example Magpie switches the
    // active model without rewriting cc-haha/settings.json), env.ANTHROPIC_MODEL
    // still reflects the previous main model. Ignore stale settings overrides so
    // the updated providers.json entry wins.
    if (envModel && expectedMain && envModel !== expectedMain) {
      return {}
    }
  }
  const model = typeof settings.model === 'string' && settings.model.trim()
    ? settings.model.trim()
    : undefined
  const modelContext = typeof settings.modelContext === 'string' && settings.modelContext.trim()
    ? settings.modelContext.trim()
    : undefined
  return { model, modelContext, envModel }
}

export function mergeActiveProviderManagedEnv(
  settingsEnv: Record<string, string>,
  configDir: string,
  options?: { serverPort?: number; settingsProviderId?: unknown },
): Record<string, string> {
  // Official desktop OAuth gets its preferences from original user settings,
  // never the active custom/built-in provider's shared Haha env (#2054). The
  // caller in managedEnv.ts already gates on isDesktopOfficialOAuthMode(), but
  // this function is also reachable directly; keep the same guard here.
  if (
    process.env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop' &&
    !isEnvTruthy(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST)
  ) {
    return {}
  }
  const index = readProvidersIndex(configDir)
  const activeEnv = index ? buildActiveProviderManagedEnv(index, options) : null
  const active = index?.activeId && activeEnv
    ? { providerId: index.activeId, schemaVersion: index.schemaVersion ?? 1, env: activeEnv }
    : null
  const cleanedEnv = { ...settingsEnv }
  if (index) {
    for (const key of Object.keys(cleanedEnv)) {
      if (isManagedProviderEnvKey(key)) delete cleanedEnv[key]
    }
  }
  if (active) {
    Object.assign(cleanedEnv, active.env)
    // The active provider's JSON can override a preset with any explicit
    // string, including empty/inherit. Standalone CLI reloads keep that choice.
    const ownsSettings = options?.settingsProviderId === active.providerId ||
      (options?.settingsProviderId === undefined && active.schemaVersion < PROVIDER_ENV_OWNER_SCHEMA_VERSION)
    if (ownsSettings && typeof settingsEnv.CLAUDE_CODE_SUBAGENT_MODEL === 'string') {
      cleanedEnv.CLAUDE_CODE_SUBAGENT_MODEL = settingsEnv.CLAUDE_CODE_SUBAGENT_MODEL
    }
  } else if (typeof options?.settingsProviderId === 'string') {
    // A failed switch to Official or an external Disconnect back to activeId: null
    // may leave the previous provider's managed env behind in cc-haha/settings.json.
    for (const key of getManagedEnvKeys()) {
      delete cleanedEnv[key]
    }
    delete cleanedEnv.CLAUDE_CODE_SUBAGENT_MODEL
  }
  return cleanedEnv
}
