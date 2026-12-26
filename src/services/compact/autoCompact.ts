import { feature } from 'bun:bundle'
import { markPostCompaction } from 'src/bootstrap/state.js'
import { getSdkBetas } from '../../bootstrap/state.js'
import type { QuerySource } from '../../constants/querySource.js'
import type { ToolUseContext } from '../../Tool.js'
import type { Message } from '../../types/message.js'
import { getGlobalConfig } from '../../utils/config.js'
import { getEffectiveModelContextWindow } from '../../utils/context.js'
import { AUTO_COMPACT_PERCENT_ENV_KEY } from '../../utils/model/modelContextWindows.js'
import { readProviderEnvForModel } from '../../utils/model/providerEnvScope.js'
import { logForDebugging } from '../../utils/debug.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { hasExactErrorMessage } from '../../utils/errors.js'
import type { CacheSafeParams } from '../../utils/forkedAgent.js'
import { logError } from '../../utils/log.js'
import { findLastCompactBoundaryIndex } from '../../utils/messages.js'
import { roughContextTokenCountEstimation } from '../../services/tokenEstimation.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import { getToolSchemaCache } from '../../utils/toolSchemaCache.js'
import {
  getTokenUsage,
  getCurrentUsage,
  isUsableContextUsage,
  tokenCountWithEstimation,
} from '../../utils/tokens.js'
import { zodToJsonSchema } from '../../utils/zodToJsonSchema.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../analytics/growthbook.js'
import { getMaxOutputTokensForModel } from '../api/claude.js'
import { notifyCompaction } from '../api/promptCacheBreakDetection.js'
import { setLastSummarizedMessageId } from '../SessionMemory/sessionMemoryUtils.js'
import {
  type CompactionResult,
  compactConversation,
  ERROR_MESSAGE_COMPACT_TIMEOUT,
  ERROR_MESSAGE_USER_ABORT,
  type RecompactionInfo,
} from './compact.js'
import { runPostCompactCleanup } from './postCompactCleanup.js'
import { trySessionMemoryCompaction } from './sessionMemoryCompact.js'

// Reserve this many tokens for output during compaction
// Based on p99.99 of compact summary output being 17,387 tokens.
const MAX_OUTPUT_TOKENS_FOR_SUMMARY = 20_000
// Small-window providers cannot afford the fixed 20K summary reservation.
// Keep at least 75% of their advertised window available to the compact input.
const MAX_SUMMARY_RESERVE_CONTEXT_FRACTION = 0.25

// Returns the context window size minus the max output tokens for the model
export function getEffectiveContextWindowSize(model: string): number {
  const contextWindow = getEffectiveModelContextWindow(model, getSdkBetas())

  const reservedTokensForSummary = Math.min(
    getMaxOutputTokensForModel(model),
    MAX_OUTPUT_TOKENS_FOR_SUMMARY,
    Math.floor(contextWindow * MAX_SUMMARY_RESERVE_CONTEXT_FRACTION),
  )

  return contextWindow - reservedTokensForSummary
}

export type AutoCompactTrackingState = {
  compacted: boolean
  turnCounter: number
  // Unique ID per turn
  turnId: string
  // Consecutive autocompact failures. Reset on success.
  // Used as a circuit breaker to stop retrying when the context is
  // irrecoverably over the limit (e.g., prompt_too_long).
  consecutiveFailures?: number
  // Consecutive compactions that each refilled to the threshold within
  // RAPID_REFILL_TURN_WINDOW turns of the previous one. Used as a circuit
  // breaker when compaction succeeds but frees too little room to matter
  // (fixed context near the threshold, or oversized tool output).
  consecutiveRapidRefills?: number
}

export const AUTOCOMPACT_BUFFER_TOKENS = 13_000
export const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000
export const ERROR_THRESHOLD_BUFFER_TOKENS = 20_000
export const MANUAL_COMPACT_BUFFER_TOKENS = 3_000

/**
 * Code Council fork — proactive relay turn-limit compaction.
 *
 * 星驰 / keyruo (Codex relays) refuse a conversation with
 * `400 session_turn_limit_exceeded` once the request carries ~100 assistant
 * replies. Measured 2026-12-25: a tool-free conversation is refused at 100
 * assistant replies (99 passes); once the history has any tool call the cap
 * is a total of 106 assistant replies (105 passes, any text/tool mix) and a
 * single tool round lifts a 100-text-turn history past the 100 line. The
 * count is derived from the request content, never bound to the session id.
 * The token threshold alone can leave a conversation under the context limit
 * but at the relay's reply cap (e.g. 243K tokens against a 350K window), so
 * compact at 90 assistant replies.
 *
 * Off by default: the turn threshold only applies when
 * `CLAUDE_CODE_AUTOCOMPACT_TURNS` is set to a positive integer. cc-haha's
 * buildProviderManagedEnv injects 90 for providers with
 * `autoCompactOnTurnLimit: true`, so relays that cap turns opt in while other
 * providers (and official ones) keep the plain token threshold.
 */
export const AUTOCOMPACT_ASSISTANT_TURNS = 90
export const AUTOCOMPACT_TURNS_ENV_KEY = 'CLAUDE_CODE_AUTOCOMPACT_TURNS'

/** Assistant replies in the current (post-compact-boundary) context. */
export function countAssistantTurns(messages: readonly Message[]): number {
  let turns = 0
  // claude.ts yields one assistant message per content block (thinking, text,
  // tool_use, …) and the blocks of one reply share `message.id`;
  // normalizeMessagesForAPI merges them back into a single API message.
  // Count each reply once: counting blocks made a thinking + tool_use reply
  // burn 2–3 of the 90 turns, compacting after ~30–50 real replies.
  const seenIds = new Set<string>()
  for (const message of messages) {
    if (message.type !== 'assistant') continue
    const id = message.message?.id
    if (id) {
      if (seenIds.has(id)) continue
      seenIds.add(id)
    }
    turns += 1
  }
  return turns
}

function getAssistantTurnAutoCompactThreshold(): number | undefined {
  const raw = process.env[AUTOCOMPACT_TURNS_ENV_KEY]
  if (raw === undefined || raw.trim() === '') return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

// Stop trying autocompact after this many consecutive failures.
// BQ 2026-03-10: 1,279 sessions had 50+ consecutive failures (up to 3,272)
// in a single session, wasting ~250K API calls/day globally.
const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3

// 方案2: minimum turns between two automatic compactions. After a successful
// autocompaction we reset turnCounter to 0 (query.ts); we then refuse to
// proactively compact again until this many turns have elapsed — UNLESS the
// context is at the hard blocking limit (where skipping would risk a
// prompt-too-long error). Prevents "compact every couple of messages" thrash.
const MIN_TURNS_BETWEEN_AUTO_COMPACT = 3

// A compaction that leaves the context so full that it refills to the
// threshold within a few turns is not helping: every later turn pays for
// another summary call and loses detail (#1544). Same trip rule as the
// official CLI (3 refills, each within 3 turns), but a refill only counts
// when the compaction itself freed little room: a small window filled by
// large tool output still compacts usefully every couple of turns and must
// not have its turn ended.
export const RAPID_REFILL_TURN_WINDOW = 3
export const MAX_CONSECUTIVE_RAPID_REFILLS = 3
// The first request after a compaction still using this share of the
// threshold means the summary did not free usable room.
export const RAPID_REFILL_MIN_POST_COMPACT_SHARE = 0.75

export const AUTOCOMPACT_THRASHING_MESSAGE =
  'Auto-compact is thrashing: the context refilled to the limit within 3 turns of the previous compaction, 3 times in a row, and each compaction left most of the limit in use. ' +
  'The fixed context (system prompt, tools, MCP servers, skills, CLAUDE.md) leaves too little room for this context window. ' +
  'Disable unused MCP servers or skills, shorten CLAUDE.md, switch to a model with a larger context window, or use /clear to start fresh.'

/**
 * Prompt size of the first API request after the latest compaction, read
 * from its reported usage. Undefined when there was no compaction in these
 * messages or the provider reported no usable usage.
 */
export function getPostCompactPromptTokens(
  messages: readonly Message[],
): number | undefined {
  const boundaryIndex = findLastCompactBoundaryIndex([...messages])
  if (boundaryIndex < 0) return undefined
  for (const message of messages.slice(boundaryIndex + 1)) {
    const usage = getTokenUsage(message)
    if (usage && isUsableContextUsage(usage)) {
      return (
        (usage.input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0)
      )
    }
  }
  return undefined
}

export function getRapidRefillDecision(
  tracking: AutoCompactTrackingState | undefined,
  postCompactPromptTokens: number | undefined,
  autoCompactThreshold: number,
): { trip: boolean; consecutiveRapidRefills: number } {
  // Without usage we cannot tell a useless compaction from a useful one;
  // keep the loop guard rather than compact forever.
  const compactionLeftLittleRoom =
    postCompactPromptTokens === undefined ||
    postCompactPromptTokens >=
      autoCompactThreshold * RAPID_REFILL_MIN_POST_COMPACT_SHARE
  const consecutiveRapidRefills =
    tracking?.compacted === true &&
    tracking.turnCounter < RAPID_REFILL_TURN_WINDOW &&
    compactionLeftLittleRoom
      ? (tracking.consecutiveRapidRefills ?? 0) + 1
      : 0
  return {
    trip: consecutiveRapidRefills >= MAX_CONSECUTIVE_RAPID_REFILLS,
    consecutiveRapidRefills,
  }
}

export function getAutoCompactThreshold(model: string): number {
  const contextWindow = getEffectiveModelContextWindow(model, getSdkBetas())
  const effectiveContextWindow = getEffectiveContextWindowSize(model)

  // The fixed 13K buffer is larger than some supported context windows. Cap it
  // at one third of the effective window so the threshold remains useful for
  // 16K/32K providers while preserving the existing buffer for larger models.
  const autoCompactBuffer = Math.min(
    AUTOCOMPACT_BUFFER_TOKENS,
    Math.floor(effectiveContextWindow / 3),
  )
  const autocompactThreshold = effectiveContextWindow - autoCompactBuffer

  // Percentage threshold (provider setting or env override): compute against
  // the model's context window (so 40% of 1M = 400K, matching the UI meter)
  // while clamping to autocompactThreshold so compaction always keeps summary
  // output and buffer headroom (#2098).
  const envPercent = readProviderEnvForModel(model, AUTO_COMPACT_PERCENT_ENV_KEY)
  if (envPercent) {
    const parsed = parseFloat(envPercent)
    if (!isNaN(parsed) && parsed > 0 && parsed <= 100) {
      const percentageThreshold = Math.floor(
        contextWindow * (parsed / 100),
      )
      return Math.min(percentageThreshold, autocompactThreshold)
    }
  }

  return autocompactThreshold
}

export function calculateTokenWarningState(
  tokenUsage: number,
  model: string,
): {
  percentLeft: number
  isAboveWarningThreshold: boolean
  isAboveErrorThreshold: boolean
  isAboveAutoCompactThreshold: boolean
  isAtBlockingLimit: boolean
} {
  const autoCompactThreshold = getAutoCompactThreshold(model)
  const threshold = isAutoCompactEnabled()
    ? autoCompactThreshold
    : getEffectiveContextWindowSize(model)

  const percentLeft = Math.max(
    0,
    Math.round(((threshold - tokenUsage) / threshold) * 100),
  )

  const warningThreshold = threshold - WARNING_THRESHOLD_BUFFER_TOKENS
  const errorThreshold = threshold - ERROR_THRESHOLD_BUFFER_TOKENS

  const isAboveWarningThreshold = tokenUsage >= warningThreshold
  const isAboveErrorThreshold = tokenUsage >= errorThreshold

  const isAboveAutoCompactThreshold =
    isAutoCompactEnabled() && tokenUsage >= autoCompactThreshold

  const actualContextWindow = getEffectiveContextWindowSize(model)
  const defaultBlockingLimit =
    actualContextWindow - MANUAL_COMPACT_BUFFER_TOKENS

  // Allow override for testing
  const blockingLimitOverride = process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE
  const parsedOverride = blockingLimitOverride
    ? parseInt(blockingLimitOverride, 10)
    : NaN
  const blockingLimit =
    !isNaN(parsedOverride) && parsedOverride > 0
      ? parsedOverride
      : defaultBlockingLimit

  const isAtBlockingLimit = tokenUsage >= blockingLimit

  return {
    percentLeft,
    isAboveWarningThreshold,
    isAboveErrorThreshold,
    isAboveAutoCompactThreshold,
    isAtBlockingLimit,
  }
}

export function isAutoCompactEnabled(): boolean {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return false
  }
  // Allow disabling just auto-compact (keeps manual /compact working)
  if (isEnvTruthy(process.env.DISABLE_AUTO_COMPACT)) {
    return false
  }
  // Check if user has disabled auto-compact in their settings
  const userConfig = getGlobalConfig()
  return userConfig.autoCompactEnabled
}

/**
 * Provider usage normally includes the system prompt, tools, skills, and
 * request metadata. When a compatibility relay omits usable usage entirely,
 * add a conservative local estimate for that fixed request prefix instead of
 * comparing messages alone against the auto-compact threshold.
 */
export function estimateFallbackFixedContextTokens(
  cacheSafeParams: CacheSafeParams,
): number {
  // Tool descriptions come from async tool.prompt() and are usually the
  // largest part of the prefix. Once a request has been sent they sit in the
  // session tool schema cache (same keys as toolToAPISchema); tools not yet
  // rendered fall back to name + input_schema.
  const schemaCache = getToolSchemaCache()
  const tools = cacheSafeParams.toolUseContext.options.tools.map(tool => {
    const cacheKey = tool.inputJSONSchema
      ? `${tool.name}:${jsonStringify(tool.inputJSONSchema)}`
      : tool.name
    return schemaCache.get(cacheKey) ?? {
      name: tool.name,
      input_schema: tool.inputJSONSchema ?? zodToJsonSchema(tool.inputSchema),
    }
  })
  return roughContextTokenCountEstimation(jsonStringify({
    systemPrompt: cacheSafeParams.systemPrompt,
    systemContext: cacheSafeParams.systemContext,
    userContext: cacheSafeParams.userContext,
    tools,
  }))
}

/** The shared context count for compaction decisions and the desktop meter. */
export function getAutoCompactTokenCount(
  messages: Message[],
  snipTokensFreed = 0,
  fallbackFixedContextTokens = 0,
): number {
  const fixedContextTokens = fallbackFixedContextTokens > 0 && !getCurrentUsage(messages)
    ? fallbackFixedContextTokens
    : 0
  return tokenCountWithEstimation(messages) + fixedContextTokens - snipTokensFreed
}

export async function shouldAutoCompact(
  messages: Message[],
  model: string,
  querySource?: QuerySource,
  // Snip removes messages but the surviving assistant's usage still reflects
  // pre-snip context, so tokenCountWithEstimation can't see the savings.
  // Subtract the rough-delta that snip already computed.
  snipTokensFreed = 0,
  fallbackFixedContextTokens = 0,
): Promise<boolean> {
  // Recursion guards. session_memory and compact are forked agents that
  // would deadlock.
  if (querySource === 'session_memory' || querySource === 'compact') {
    return false
  }
  // marble_origami is the ctx-agent — if ITS context blows up and
  // autocompact fires, runPostCompactCleanup calls resetContextCollapse()
  // which destroys the MAIN thread's committed log (module-level state
  // shared across forks). Inside feature() so the string DCEs from
  // external builds (it's in excluded-strings.txt).
  if (feature('CONTEXT_COLLAPSE')) {
    if (querySource === 'marble_origami') {
      return false
    }
  }

  if (!isAutoCompactEnabled()) {
    return false
  }

  // Reactive-only mode: suppress proactive autocompact, let reactive compact
  // catch the API's prompt-too-long. feature() wrapper keeps the flag string
  // out of external builds (REACTIVE_COMPACT is ant-only).
  // Note: returning false here also means autoCompactIfNeeded never reaches
  // trySessionMemoryCompaction in the query loop — the /compact call site
  // still tries session memory first. Revisit if reactive-only graduates.
  if (feature('REACTIVE_COMPACT')) {
    if (getFeatureValue_CACHED_MAY_BE_STALE('tengu_cobalt_raccoon', false)) {
      return false
    }
  }

  // Context-collapse mode: same suppression. Collapse IS the context
  // management system when it's on — the 90% commit / 95% blocking-spawn
  // flow owns the headroom problem. Autocompact firing at effective-13k
  // (~93% of effective) sits right between collapse's commit-start (90%)
  // and blocking (95%), so it would race collapse and usually win, nuking
  // granular context that collapse was about to save. Gating here rather
  // than in isAutoCompactEnabled() keeps reactiveCompact alive as the 413
  // fallback (it consults isAutoCompactEnabled directly) and leaves
  // sessionMemory + manual /compact working.
  //
  // Consult isContextCollapseEnabled (not the raw gate) so the
  // CLAUDE_CONTEXT_COLLAPSE env override is honored here too. require()
  // inside the block breaks the init-time cycle (this file exports
  // getEffectiveContextWindowSize which collapse's index imports).
  if (feature('CONTEXT_COLLAPSE')) {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { isContextCollapseEnabled } =
      require('../contextCollapse/index.js') as typeof import('../contextCollapse/index.js')
    /* eslint-enable @typescript-eslint/no-require-imports */
    if (isContextCollapseEnabled()) {
      return false
    }
  }

  const fixedContextTokens = fallbackFixedContextTokens > 0 && !getCurrentUsage(messages)
    ? fallbackFixedContextTokens
    : 0
  const tokenCount = getAutoCompactTokenCount(messages, snipTokensFreed, fixedContextTokens)
  const threshold = getAutoCompactThreshold(model)
  const effectiveWindow = getEffectiveContextWindowSize(model)

  logForDebugging(
    `autocompact: tokens=${tokenCount} threshold=${threshold} effectiveWindow=${effectiveWindow}${fixedContextTokens > 0 ? ` fallbackFixed=${fixedContextTokens}` : ''}${snipTokensFreed > 0 ? ` snipFreed=${snipTokensFreed}` : ''}`,
  )

  const { isAboveAutoCompactThreshold } = calculateTokenWarningState(
    tokenCount,
    model,
  )
  if (isAboveAutoCompactThreshold) return true

  const turnThreshold = getAssistantTurnAutoCompactThreshold()
  return turnThreshold !== undefined && countAssistantTurns(messages) >= turnThreshold
}

// 方案2 predicate (pure, exported for tests): suppress proactive autocompaction
// for the first MIN_TURNS_BETWEEN_AUTO_COMPACT turns after a compaction, but
// never when we're already at the hard blocking limit.
export function shouldThrottleAutoCompact(
  tracking: AutoCompactTrackingState | undefined,
  isAtBlockingLimit: boolean,
): boolean {
  if (isAtBlockingLimit) return false
  return (
    tracking?.compacted === true &&
    tracking.turnCounter < MIN_TURNS_BETWEEN_AUTO_COMPACT
  )
}

// 方案1: a compaction is "ineffective" when, after it completes, the resulting
// context is still at or above the autocompact threshold — i.e. the very next
// turn would trigger autocompact again. We feed these into the same circuit
// breaker as hard failures so a run of ineffective compactions eventually
// stops the loop instead of re-summarizing on every turn forever (each attempt
// burns a full summarization API call). truePostCompactTokenCount is an
// estimate; when it's absent we conservatively treat the compaction as
// effective so we never falsely trip the breaker.
export function isIneffectiveCompaction(
  compactionResult: CompactionResult,
  model: string,
): boolean {
  const truePost = compactionResult.truePostCompactTokenCount
  if (truePost === undefined) return false
  return truePost >= getAutoCompactThreshold(model)
}

// 方案3 predicate (pure, exported for tests): the context is "exhausted" when
// the auto-compaction circuit breaker has tripped (compaction keeps failing or
// staying over threshold) AND the live token count is still at/over the
// threshold. That's the signal to suggest a fresh session.
export function isContextExhausted(
  tracking: AutoCompactTrackingState | undefined,
  tokenCount: number,
  model: string,
): boolean {
  const circuitTripped =
    (tracking?.consecutiveFailures ?? 0) >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES
  return circuitTripped && tokenCount >= getAutoCompactThreshold(model)
}

export async function autoCompactIfNeeded(
  messages: Message[],
  toolUseContext: ToolUseContext,
  cacheSafeParams: CacheSafeParams,
  querySource?: QuerySource,
  tracking?: AutoCompactTrackingState,
  snipTokensFreed?: number,
): Promise<{
  wasCompacted: boolean
  compactionResult?: CompactionResult
  consecutiveFailures?: number
  // 方案3: set when auto-compaction has given up (circuit breaker tripped) yet
  // the context is still over the threshold — i.e. compaction can no longer
  // help. The query loop surfaces this so the desktop can suggest starting a
  // fresh session (carrying the latest summary) instead of degrading silently.
  contextExhausted?: boolean
  consecutiveRapidRefills?: number
  rapidRefillBreakerTripped?: boolean
}> {
  if (isEnvTruthy(process.env.DISABLE_COMPACT)) {
    return { wasCompacted: false }
  }

  // Circuit breaker: stop retrying after N consecutive failures.
  // Without this, sessions where context is irrecoverably over the limit
  // hammer the API with doomed compaction attempts on every turn.
  if (
    tracking?.consecutiveFailures !== undefined &&
    tracking.consecutiveFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES
  ) {
    const model = toolUseContext.options.mainLoopModel
    const tokenCount =
      tokenCountWithEstimation(messages) - (snipTokensFreed ?? 0)
    return {
      wasCompacted: false,
      contextExhausted: isContextExhausted(tracking, tokenCount, model),
    }
  }

  const model = toolUseContext.options.mainLoopModel
  const shouldCompact = await shouldAutoCompact(
    messages,
    model,
    querySource,
    snipTokensFreed,
    getCurrentUsage(messages) ? 0 : estimateFallbackFixedContextTokens(cacheSafeParams),
  )

  if (!shouldCompact) {
    return { wasCompacted: false }
  }

  // 方案2: turn throttle. If we compacted very recently, don't compact again
  // for a few turns — give the context a chance to settle instead of
  // re-summarizing every message. The hard blocking limit overrides this:
  // when we're that close to the context window we must compact regardless,
  // otherwise the next request risks a prompt-too-long failure.
  if (tracking?.compacted === true && tracking.turnCounter < MIN_TURNS_BETWEEN_AUTO_COMPACT) {
    const tokenCount =
      tokenCountWithEstimation(messages) - (snipTokensFreed ?? 0)
    const { isAtBlockingLimit } = calculateTokenWarningState(tokenCount, model)
    if (shouldThrottleAutoCompact(tracking, isAtBlockingLimit)) {
      logForDebugging(
        `autocompact: throttled (turnsSinceCompact=${tracking.turnCounter} < ${MIN_TURNS_BETWEEN_AUTO_COMPACT}, not at blocking limit)`,
      )
      return { wasCompacted: false }
    }
  }

  const postCompactPromptTokens = tracking?.compacted
    ? getPostCompactPromptTokens(messages)
    : undefined
  const { trip, consecutiveRapidRefills } = getRapidRefillDecision(
    tracking,
    postCompactPromptTokens,
    getAutoCompactThreshold(model),
  )
  if (trip) {
    logForDebugging(
      `autocompact: rapid-refill breaker tripped — ${consecutiveRapidRefills} consecutive refills within <${RAPID_REFILL_TURN_WINDOW} turns each (last was ${tracking?.turnCounter} turns, post-compact prompt ${postCompactPromptTokens ?? 'unknown'} tokens)`,
      { level: 'warn' },
    )
    return { wasCompacted: false, rapidRefillBreakerTripped: true }
  }

  const recompactionInfo: RecompactionInfo = {
    isRecompactionInChain: tracking?.compacted === true,
    turnsSincePreviousCompact: tracking?.turnCounter ?? -1,
    previousCompactTurnId: tracking?.turnId,
    autoCompactThreshold: getAutoCompactThreshold(model),
    querySource,
  }

  // EXPERIMENT: Try session memory compaction first
  const sessionMemoryResult = await trySessionMemoryCompaction(
    messages,
    toolUseContext.agentId,
    recompactionInfo.autoCompactThreshold,
  )
  if (sessionMemoryResult) {
    // Reset lastSummarizedMessageId since session memory compaction prunes messages
    // and the old message UUID will no longer exist after the REPL replaces messages
    setLastSummarizedMessageId(undefined)
    runPostCompactCleanup(querySource)
    // Reset cache read baseline so the post-compact drop isn't flagged as a
    // break. compactConversation does this internally; SM-compact doesn't.
    // BQ 2026-03-01: missing this made 20% of tengu_prompt_cache_break events
    // false positives (systemPromptChanged=true, timeSinceLastAssistantMsg=-1).
    if (feature('PROMPT_CACHE_BREAK_DETECTION')) {
      notifyCompaction(querySource ?? 'compact', toolUseContext.agentId)
    }
    markPostCompaction()
    return {
      wasCompacted: true,
      compactionResult: sessionMemoryResult,
      consecutiveFailures: isIneffectiveCompaction(sessionMemoryResult, model)
        ? (tracking?.consecutiveFailures ?? 0) + 1
        : 0,
      consecutiveRapidRefills,
    }
  }

  try {
    const compactionResult = await compactConversation(
      messages,
      toolUseContext,
      cacheSafeParams,
      true, // Suppress user questions for autocompact
      undefined, // No custom instructions for autocompact
      true, // isAutoCompact
      recompactionInfo,
    )

    // Reset lastSummarizedMessageId since legacy compaction replaces all messages
    // and the old message UUID will no longer exist in the new messages array
    setLastSummarizedMessageId(undefined)
    runPostCompactCleanup(querySource)

    // 方案1: if the compaction didn't actually get us under the threshold, count
    // it toward the circuit breaker instead of resetting to 0. Otherwise a
    // perpetually-over-threshold session re-compacts every single turn.
    const ineffective = isIneffectiveCompaction(compactionResult, model)
    if (ineffective) {
      const nextFailures = (tracking?.consecutiveFailures ?? 0) + 1
      logForDebugging(
        `autocompact: ineffective compaction (postCompact=${compactionResult.truePostCompactTokenCount} >= threshold=${getAutoCompactThreshold(model)}); counting toward circuit breaker (${nextFailures}/${MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES})`,
        { level: 'warn' },
      )
      return {
        wasCompacted: true,
        compactionResult,
        consecutiveFailures: nextFailures,
      }
    }

    return {
      wasCompacted: true,
      compactionResult,
      // Reset failure count on a successful, effective compaction
      consecutiveFailures: 0,
      consecutiveRapidRefills,
    }
  } catch (error) {
    // User abort is silent. A timeout is expected (bounded upstream, not a
    // bug) so it skips the error log but still counts as a failure below —
    // a compact that cannot finish inside the wall clock should trip the
    // circuit breaker instead of re-hammering the API every turn.
    const isAbort =
      hasExactErrorMessage(error, ERROR_MESSAGE_USER_ABORT) ||
      hasExactErrorMessage(error, ERROR_MESSAGE_COMPACT_TIMEOUT)
    if (!isAbort) {
      logError(error)
    }
    // Increment consecutive failure count for circuit breaker.
    // The caller threads this through autoCompactTracking so the
    // next query loop iteration can skip futile retry attempts.
    const prevFailures = tracking?.consecutiveFailures ?? 0
    const nextFailures = prevFailures + 1
    if (nextFailures >= MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES) {
      logForDebugging(
        `autocompact: circuit breaker tripped after ${nextFailures} consecutive failures — skipping future attempts this session`,
        { level: 'warn' },
      )
    }
    return { wasCompacted: false, consecutiveFailures: nextFailures }
  }
}
