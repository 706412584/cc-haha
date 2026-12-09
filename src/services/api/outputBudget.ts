import { readProviderEnv, readProviderEnvForModel } from '../../utils/model/providerEnvScope.js'

export const OUTPUT_BUDGET_SOURCE_HEADER = 'x-cc-haha-output-budget-source'
export type OutputBudgetSource = 'default' | 'explicit'

/**
 * Fork feature — per-session Fast mode for third-party OpenAI-format providers.
 * The desktop server sets `CC_HAHA_OPENAI_FAST_MODE=1` on a session whose Fast
 * toggle is on; the CLI tells the local protocol proxy through this internal
 * header, and the proxy overrides the provider-level `serviceTier` with
 * `priority` (official Codex sends `service_tier: "priority"` for Fast). The
 * proxy strips the header before forwarding, and it is only ever sent to the
 * local proxy, never to a real upstream.
 */
export const SERVICE_TIER_OVERRIDE_HEADER = 'x-cc-haha-service-tier'

// Request-local metadata must never leak into the provider's JSON body or
// persisted conversation. Weak keys also release logging/retry probe requests.
const sources = new WeakMap<object, OutputBudgetSource>()
const outputLimitRetryBudgets = new WeakMap<object, number>()

export function markOutputBudgetSource<T extends object>(params: T, source: OutputBudgetSource): T {
  sources.set(params, source)
  return params
}

export function getOutputBudgetSource(params: object): OutputBudgetSource | undefined {
  return sources.get(params)
}

// Recovery evidence belongs to this exact request/response, not the settings
// observed after streaming. Keep it out of transcripts and resumed sessions.
export function markOutputLimitRetryBudget<T extends object>(message: T, budget: number): T {
  outputLimitRetryBudgets.set(message, budget)
  return message
}

export function getOutputLimitRetryBudget(message: object): number | undefined {
  return outputLimitRetryBudgets.get(message)
}

export function isLocalProtocolProxy(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false
  try {
    const url = new URL(baseUrl)
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && /^\/proxy(?:\/|$)/.test(url.pathname)
  } catch {
    return false
  }
}

export function getOutputBudgetHeaders(
  params: object,
  baseUrl = readProviderEnv('ANTHROPIC_BASE_URL'),
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (!isLocalProtocolProxy(baseUrl)) return {}
  return {
    [OUTPUT_BUDGET_SOURCE_HEADER]: sources.get(params) ?? 'explicit',
    ...(env.CC_HAHA_OPENAI_FAST_MODE === '1'
      ? { [SERVICE_TIER_OVERRIDE_HEADER]: 'priority' }
      : {}),
  }
}

export function getConfiguredProviderOutputBudget(
  env?: NodeJS.ProcessEnv,
  model?: string,
): number | undefined {
  // A model names its provider even before a request is built (compaction
  // budgets), so a routed Agent's model reads its own provider's cap.
  const raw = env
    ? env.CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS
    : model
      ? readProviderEnvForModel(model, 'CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS')
      : readProviderEnv('CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS')
  if (!raw || !/^\d+$/.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}
