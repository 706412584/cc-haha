import { DesktopUiPreferencesService, readPinnedSessionIds } from './desktopUiPreferencesService.js'
import { ANTIGRAVITY_DEFAULT_MODEL, ANTIGRAVITY_PROVIDER_ID } from './antigravityAcp.js'
import {
  readAntigravityTranscriptUsageSummary,
  repairTruncatedAntigravityJsonString,
} from './antigravityTranscriptAdapter.js'
import { normalizeAdditionalDirectories, validateProjectAdditionalDirectories } from './projectDirectories.js'
import { getSideChat, isSideChatId, sideChatSummary } from './sideChatRegistry.js'
import { splitSessionReferenceContext } from './sessionReferenceContext.js'
import { parseSessionCollaborationEnvelope } from '../../utils/sessionCollaborationEnvelope.js'
import { isShutdownTeamPrompt } from '../../utils/swarm/teamShutdownPrompt.js'
import { isTeamLeadNotice } from '../../utils/swarm/teamLeadNotice.js'
import { readHistoryContexts } from './sessionHistoryContext.js'
import { recoverBoundedSessionHistory, type SessionHistoryRecovery } from './sessionHistoryRecovery.js'
/**
 * Session Service — 会话文件的读写操作封装
 *
 * 读写 CLI 持久化在 ~/.claude/projects/{sanitized_path}/{sessionId}.jsonl 的会话数据，
 * 确保 Desktop App 与 CLI 的数据完全互通。
 */

import { readScheduledTaskMetadata, scheduledTaskDisplayText, type ScheduledTaskMetadata } from '../../utils/scheduledTaskMessage.js'
import { measureEntryWithMediaRefs, projectMessageMedia } from './toolImageMedia.js'
import { constants, createReadStream, createWriteStream, type Stats } from 'node:fs'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { createInterface } from 'node:readline'
import { ApiError } from '../middleware/errorHandler.js'
import { sanitizePath as sanitizePortablePath } from '../../utils/sessionStoragePortable.js'
import { migrateFileHistorySnapshot, type FileHistorySnapshot } from '../../utils/fileHistory.js'
import { findCanonicalGitRoot, findCanonicalGitRootPreservingPathIdentity } from '../../utils/git.js'
import { calculateUSDCost, MODEL_COSTS } from '../../utils/modelCost.js'
import {
  MODEL_CONTEXT_WINDOW_DEFAULT,
  applyAutoCompactWindowLimit,
  getContextWindowForModel,
  getModelMaxOutputTokens,
  hasKnownContextWindow,
  is1mContextDisabled,
  isModelWindowKnownForAutoCompact,
} from '../../utils/context.js'
import {
  AUTO_COMPACT_WINDOW_ENV_KEY,
  MODEL_CONTEXT_WINDOWS_ENV_KEY,
  getModelContextWindowFromEnvValue,
} from '../../utils/model/modelContextWindows.js'
import {
  calculateContextBudget,
  getProviderUsageTrust,
  hasMediaInput,
} from '../../utils/contextBudget.js'
import { isENOENT } from '../../utils/errors.js'
import { getCanonicalName } from '../../utils/model/model.js'
import { isFirstPartyAnthropicBaseUrl } from '../../utils/model/providers.js'
import {
  resolveSessionWorkspaceLaunch,
  type CreateSessionRepositoryOptions,
  type PreparedSessionWorkspace,
} from './repositoryLaunchService.js'
import { registerCanonicalFilesystemAccessRoot } from './filesystemAccessRoots.js'
import { normalizeDriveRootPathForPlatform } from './windowsDrivePath.js'
import { cleanSessionTitleSource } from '../../utils/sessionTitleText.js'
import {
  roughTokenCountEstimationForMessage,
} from '../../services/tokenEstimation.js'
import type { AssistantMessage } from '../../types/message.js'
import { SYNTHETIC_MODEL } from '../../utils/messages.js'
import { getTokenUsage, isUsableContextUsage } from '../../utils/tokens.js'
import { ProviderService } from './providerService.js'
import { OPENAI_OFFICIAL_PROVIDER_ID, isOpenAIOfficialProviderId } from './openaiOfficialProvider.js'
import { GROK_OFFICIAL_PROVIDER_ID, isGrokOfficialProviderId } from './grokOfficialProvider.js'
import { getCommandMetadataDisplayText, shouldHideCommandMetadataContent } from '../../utils/commandMetadata.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { getSettings_DEPRECATED } from '../../utils/settings/settings.js'
import { findExplicitProjectRoot, readProjectIdentity } from './projectIdentity.js'
import { readSessionArchives, withSessionArchiveLock, writeSessionArchive } from '../../utils/sessionArchiveStore.js'
import {
  extractGoalCreationTitle,
  extractTranscriptUserTitle,
  reduceTranscript,
  resolveEntryMessageRole,
  resolveSessionEffortLevel,
} from './localIndex/transcriptReducer.js'
import type {
  PersistedWorktreeSession,
  SessionListSummary,
  TranscriptChunk,
  TranscriptProjection,
} from './localIndex/types.js'
import { localIndexCoordinator } from './localIndex/coordinator.js'
import { readSessionEntriesByLocator } from './localIndex/sessionEntries.js'
// Upstream modules the merge brought in (imported above); the fork service calls
// into them for the bounded history reads and recovery snapshots the desktop API
// expects.
import { streamSessionMetadata } from './sessionMetadataReader.js'
import {
  HISTORY_SEMANTIC_RECORD_BYTES,
  HISTORY_PAGE_BYTES,
  displayPreview,
  readBoundedHistoryPage,
  streamBoundedHistory,
  withHistoryReadBudget,
  type HistoryPageInfo,
} from './boundedSessionHistory.js'
import type {
  IndexedSessionRow,
  IndexedSessionSearchCandidate,
  LocalIndexGateway,
  SessionFileMatch,
} from './localIndex/sessionIndex.js'
import type { LocalIndexStatus } from './localIndex/types.js'
import { foldTrailingRuntime, type RuntimeOverlay } from './localIndex/sourceTailRuntime.js'
import { diagnosticsService } from './diagnosticsService.js'
import {
  claimUsageIncrement,
  isBillableUsageRecord,
  isForkInheritedUsageRecord,
  usageRecordKey,
  type PricedTokens,
  type UsageIncrement,
  type UsageLedger,
} from '../../utils/usageAccounting.js'
import {
  ProjectSessionHistory,
  type ProjectHistoryOptions,
  type ProjectHistoryPage,
  type ProjectHistoryRow,
  type ProjectSessionPreviews,
} from './projectSessionHistory.js'

// ============================================================================
// Types
// ============================================================================

export type SessionListItem = {
  id: string
  title: string
  createdAt: string
  modifiedAt: string
  messageCount: number
  projectPath: string
  filePath: string
  projectRoot: string | null
  workDir: string | null
  workDirExists: boolean
  workspaceState: SessionWorkspaceState
  agentProfile?: 'standard' | 'lean'
  permissionMode?: string
  runtimeProviderId?: string | null
  runtimeModelId?: string
  effortLevel?: string
  thinkingEnabled?: boolean
  openAIFastMode?: boolean
  archived?: boolean
}

type SessionListOptions = { project?: string; limit?: number; offset?: number; archived?: boolean }

export type SubagentTranscriptFragment = {
  agentId: string
  messages: MessageEntry[]
  taskNotifications: SessionTaskNotification[]
  modifiedAt: number
}

export type SubagentTranscript = {
  messages: MessageEntry[]
  taskNotifications: SessionTaskNotification[]
  /** 0-based count of prior sibling Antigravity subagent spawns with the same (typeName, role). */
  antigravitySpawnOrdinal?: number
  /** Seen Antigravity subagent tool_use IDs grouped by `${typeName}\0${role}` across the scanned file. */
  antigravitySpawnsByKey?: Record<string, string[]>
}

export type SessionWorkspaceState = 'available' | 'worktree_removed' | 'missing'

export type SessionListShadowComparison = {
  matched: boolean
  fileTotal: number
  indexedTotal: number
  fileCount: number
  indexedCount: number
  differenceCount: number
  fieldHashes: Array<{
    field: string
    fileHash: string
    indexedHash: string
  }>
}

/** R1: read-path observability only — no behavior change. */
export type JsonlParseMetric = {
  cacheHit: boolean
  mode: 'tail' | 'full' | 'append'
  fileBytes: number
  readBytes: number
  entryCount: number
  durationMs: number
  /** Whether this miss stored entries in the ≤16MiB read cache. */
  cachedAfterRead: boolean
  /** Basename only (usually sessionId.jsonl) — never a full user path. */
  fileName: string
  /**
   * Reads of the same file folded into this event by the diagnostics throttle.
   * Present only when at least one read was suppressed.
   */
  suppressedReads?: number
}

export type SessionServiceLocalIndexOptions = {
  now?: () => number
  indexFailureCooldownMs?: number
  shadowComparisonMinIntervalMs?: number
  recordShadowComparison?: (comparison: SessionListShadowComparison) => void
  /** Optional override for tests; default writes a diagnostics event. */
  recordJsonlParseMetric?: (metric: JsonlParseMetric) => void
  /**
   * Minimum gap between diagnostics writes for the same transcript. Reads are
   * polled every few seconds per active session, so without a floor the log
   * line for each poll becomes its own load. 0 disables the throttle.
   */
  jsonlMetricMinIntervalMs?: number
  /** A read slower than this is always reported, throttle or not. */
  jsonlMetricSlowMs?: number
  targetedEntryReader?: typeof readSessionEntriesByLocator
  sessionListCacheMaxEntries?: number
  sessionListSummaryCacheMaxEntries?: number
  /** Override full-file JSONL parse ceiling (bytes). Production default 50 MiB. */
  maxFullJsonlReadBytes?: number
  /**
   * R2: minimum interval between oversized console.warn for the same path.
   * Default 5 minutes. Set 0 to warn every time (tests / emergency).
   */
  oversizedWarnMinIntervalMs?: number
}

export type SessionEntriesAtLinesResult = {
  entries: Array<{ entry: Record<string, unknown>; lineNumber: number }>
  bytesRead: number
  rangesRead: number
}

export type IndexedSessionSearchMetadata = {
  title: string
  modifiedAt: string
  workDir: string | null
  projectPath: string
  sourceSnapshot?: {
    dev: number
    ino: number
    size: number
    mtimeMs: number
    ctimeMs: number
  }
}

export type DeleteSessionFailure = {
  sessionId: string
  message: string
  code?: string
}

export type DeleteSessionsResult = {
  successes: string[]
  failures: DeleteSessionFailure[]
}

export type SessionDetail = SessionListItem & {
  messages: MessageEntry[]
}

export type SessionProviderTransition = {
  sourceSessionId: string
  selectionHash: string
}

export type SessionLaunchInfo = {
  additionalDirectories?: string[]
  filePath: string
  projectDir: string
  workDir: string
  repository?: PreparedSessionWorkspace['repository']
  worktreeSession?: PersistedWorktreeSession | null
  transcriptMessageCount: number
  customTitle: string | null
  agentProfile?: 'standard' | 'lean'
  permissionMode?: string
  prePlanPermissionMode?: string
  runtimeProviderId?: string | null
  runtimeModelId?: string
  effortLevel?: string
  thinkingEnabled?: boolean
  providerTransition?: SessionProviderTransition
  openAIFastMode?: boolean
  nativeSessionId?: string
  antigravityForkSeedPending?: boolean
}

type SessionMetadataPatch = {
  workDir: string
  customTitle?: string | null
  additionalDirectories?: string[]
  repository?: PreparedSessionWorkspace['repository']
  worktreeSession?: PersistedWorktreeSession | null
  removeOldPlaceholders?: boolean
  permissionMode?: string
  prePlanPermissionMode?: string | null
  runtimeProviderId?: string | null
  runtimeModelId?: string
  effortLevel?: string
  openAIFastMode?: boolean
  nativeSessionId?: string
  antigravityForkSeedPending?: boolean
}

type ProviderContextWindowHint = Pick<SessionLaunchInfo, 'runtimeProviderId' | 'runtimeModelId'>

export type SessionInspectionTranscriptSnapshot = {
  launchInfo: SessionLaunchInfo
  metadata: TranscriptMetadataSnapshot
  usage: TranscriptUsageSnapshot | null
  contextEstimate: TranscriptContextEstimate | null
}

type SessionMetadataProjection = {
  summary: SessionListSummary
  launchInfo: SessionLaunchInfo
  customTitle: string | null
  goalTitle: string | null
  aiTitle: string | null
  transcriptMetadata: TranscriptMetadataSnapshot
}

export type TrimSessionResult = {
  removedCount: number
  removedMessageIds: string[]
}

export type MessageUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export type MessageEntry = {
  scheduledTask?: ScheduledTaskMetadata
  /** Set when a bounded history reader omitted part of the original content. */
  bodyTruncated?: boolean
  id: string
  type: 'user' | 'assistant' | 'system' | 'tool_use' | 'tool_result'
  content: unknown
  isApiErrorMessage?: boolean
  error?: string
  businessErrorCode?: string
  toolUseResult?: unknown
  durationMs?: number
  timestamp: string
  model?: string
  usage?: MessageUsage
  /**
   * Identity of the API response `usage` belongs to, when it has one.
   *
   * A single assistant reply is persisted as one line per content block, each repeating the
   * whole `usage` object, so any consumer that totals usage must count a given key once.
   * Computed here (rather than by each consumer) so the rule lives in one place; absent when
   * the line carries no message id, which by the same convention means "always count it".
   */
  usageKey?: string
  parentUuid?: string
  parentToolUseId?: string
  isSidechain?: boolean
  cwd?: string
  /** Set when this entry is a cross-session collaboration delivery. */
  collaboration?: { sourceSessionId: string; messageId: string }
  /** Sessions this turn referenced, split out of the prompt's reference block. */
  sessionReferences?: { sessionId: string }[]
}

export type SessionMessagesWithEvidence = {
  messages: MessageEntry[]
  transcriptEvidenceComplete: boolean
}

/**
 * `includeSubagents: false` returns the root transcript alone, which is what HTTP callers
 * need: the child transcripts are read per run from `/subagents/by-tool`.
 */
export type SessionMessagesOptions = {
  includeSubagents?: boolean
  /**
   * Parse without tool output bodies, for callers that read only tool identity
   * and outcome, charging what is read and kept to this budget.
   */
  omitToolOutputs?: TranscriptReadBudget
}

/**
 * One request's allowance for transcript reads. Pass the same budget to every
 * read the request keeps in memory together (messages and file-history
 * snapshots); exceeding either limit throws `overBudgetError`.
 */
export type TranscriptReadBudget = {
  /** Bounds parse time and transient garbage, which grow with the source. */
  maxSourceBytes: number
  /** Bounds what stays in memory once outputs are dropped. */
  maxRetainedBytes: number
  overBudgetError: ApiError
  signal?: AbortSignal
  sourceBytes: number
  retainedBytes: number
}

export function createTranscriptReadBudget(
  limits: Pick<TranscriptReadBudget, 'maxSourceBytes' | 'maxRetainedBytes' | 'overBudgetError' | 'signal'>,
): TranscriptReadBudget {
  return { ...limits, sourceBytes: 0, retainedBytes: 0 }
}

function chargeRetained(budget: TranscriptReadBudget, bytes: number): void {
  budget.retainedBytes += bytes
  if (budget.retainedBytes > budget.maxRetainedBytes) throw budget.overBudgetError
}

/** Workspace status keeps one baseline per tracked path. */
const MAX_FILE_HISTORY_BASELINE_PATHS = 10_000

/**
 * Agent results keep their text: it carries the id that links the subagent
 * transcript. Other outputs, structured results and image data are dropped.
 * Returns whether the entry changed.
 */
function omitEntryToolOutputs(entry: RawEntry, agentToolUseIds: Set<string>): boolean {
  let changed = false
  if (entry.toolUseResult !== undefined) {
    delete entry.toolUseResult
    changed = true
  }
  const content = entry.message?.content
  if (!Array.isArray(content)) return changed
  entry.message!.content = content.map((block: unknown) => {
    if (!block || typeof block !== 'object') return block
    const record = block as Record<string, unknown>
    if (record.type === 'tool_use' && typeof record.id === 'string' &&
      (record.name === 'Agent' || record.name === 'Task')) {
      agentToolUseIds.add(record.id)
      return block
    }
    if (record.type === 'tool_result' && record.content !== undefined && record.content !== '' &&
      !(typeof record.tool_use_id === 'string' && agentToolUseIds.has(record.tool_use_id))) {
      changed = true
      return { ...record, content: '' }
    }
    const source = record.type === 'image' ? record.source as Record<string, unknown> | undefined : undefined
    if (source && typeof source === 'object' && 'data' in source) {
      changed = true
      return { ...record, source: { type: source.type, media_type: source.media_type } }
    }
    return block
  })
  return changed
}

type SubagentMessagesResult = {
  messages: MessageEntry[]
  subagentEvidenceComplete: boolean
}

export type SessionTaskNotification = {
  taskId: string
  toolUseId: string
  /** Transcript owner for nested lifecycle events. Undefined is root/legacy. */
  ownerAgentId?: string
  status: 'completed' | 'failed' | 'stopped'
  workflowRunId?: string
  summary?: string
  result?: string
  outputFile?: string
  timestamp?: string
}

/** Canonical terminal identity within a session. Child agents may reuse the
 * same raw leaf tool id, so toolUseId alone is not a stable dedupe key. */
export function sessionTaskNotificationIdentity(
  notification: Pick<SessionTaskNotification, 'ownerAgentId' | 'toolUseId'>,
): string {
  return JSON.stringify([notification.ownerAgentId ?? null, notification.toolUseId])
}

export type TranscriptUsageSnapshot = {
  source: 'transcript'
  totalCostUSD: number
  costDisplay: string
  hasUnknownModelCost: boolean
  totalAPIDuration: number
  totalDecodeDuration: number
  totalTtftDuration: number
  totalDuration: number
  totalLinesAdded: number
  totalLinesRemoved: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadInputTokens: number
  totalCacheCreationInputTokens: number
  totalWebSearchRequests: number
  models: Array<{
    model: string
    displayName: string
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
    webSearchRequests: number
    costUSD: number
    costDisplay: string
    contextWindow: number
    maxOutputTokens: number
  }>
}

export type TranscriptMetadataSnapshot = {
  model?: string
  cwd?: string
  version?: string
}

export type TranscriptContextEstimate = {
  categories: Array<{
    name: string
    tokens: number
    color: string
    isDeferred?: boolean
  }>
  totalTokens: number
  maxTokens: number
  rawMaxTokens: number
  percentage: number
  gridRows: Array<Array<{
    color: string
    isFilled: boolean
    categoryName: string
    tokens: number
    percentage: number
    squareFullness: number
  }>>
  model: string
  memoryFiles: Array<{ path: string; type: string; tokens: number }>
  mcpTools: Array<{ name: string; serverName: string; tokens: number; isLoaded?: boolean }>
  agents: Array<{ agentType: string; source: string; tokens: number }>
  apiUsage: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens: number
    cache_read_input_tokens: number
  }
}

/** Raw entry parsed from a single JSONL line */
type RawEntry = {
  scheduledTask?: unknown
  type?: string
  subtype?: string
  content?: unknown
  uuid?: string
  messageId?: string
  parentUuid?: string | null
  logicalParentUuid?: string | null
  parent_tool_use_id?: string | null
  isSidechain?: boolean
  isMeta?: boolean
  forkedFrom?: unknown
  cwd?: string
  message?: {
    role?: string
    content?: unknown
    model?: string
    id?: string
    type?: string
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
      server_tool_use?: {
        web_search_requests?: number
      }
      speed?: string
    }
  }
  timestamp?: string
  durationMs?: number
  version?: string
  snapshot?: {
    messageId?: string
    trackedFileBackups?: Record<string, unknown>
    completedFileBackups?: Record<string, unknown>
    timestamp?: string
  }
  customTitle?: string
  agentProfile?: 'standard' | 'lean'
  permissionMode?: string
  worktreeSession?: PersistedWorktreeSession | null
  title?: string
  [key: string]: unknown
}

type RawMessageUsage = NonNullable<RawEntry['message']>['usage']

type TranscriptContextAccumulator = {
  latestModel: string | null
  latestUsage: {
    model: string
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
  } | null
  estimatedTokensFromMessages: number
  estimatedTokensAfterUsage: number
  latestUsageResponseId: string | undefined
  unreportedOutputTokens: number
  currentResponse: { id: string; outputTokens: number; tailTokens: number } | null
  transcriptHasMediaInput: boolean
}

/**
 * What this line's `usage` adds to its reply's running total, or null when the line is not
 * billable (e.g. inherited by a fork).
 *
 * Claude Code writes one JSONL line per content block of an assistant message, each carrying a
 * `usage` object — a reply with thinking, text and 12 tool_use blocks is 14 lines. Summing raw
 * lines overstated real transcripts by 2.2x, while keeping only the first line under-counted
 * replies whose first line was written with zero/partial usage. Each field is therefore counted at
 * the largest value any line reported and only the excess is billed.
 *
 * Rules (and the key shape) come from `usageAccounting.ts` so every reader of a transcript
 * agrees about what one session cost.
 */
function claimUsageRecord(
  entry: RawEntry,
  ledger: UsageLedger,
  tokens: PricedTokens,
): UsageIncrement | null {
  const record = entry as unknown as Record<string, unknown>
  const identity = {
    version: record.version,
    sessionId: record.sessionId,
    requestId: record.requestId,
    messageId: entry.message?.id,
    forkedFrom: record.forkedFrom,
  }
  if (!isBillableUsageRecord(identity)) return null
  const key = usageRecordKey(identity)
  if (key !== null && !ledger.has(key) && (ledger.size >= 50_000 || key.length > 4096)) {
    throw new ApiError(413, 'Usage inspection exceeds its record budget', 'HISTORY_INSPECTION_LIMIT')
  }
  return claimUsageIncrement(ledger, key, tokens)
}

function createTranscriptContextAccumulator(): TranscriptContextAccumulator {
  return {
    latestModel: null,
    latestUsage: null,
    estimatedTokensFromMessages: 0,
    estimatedTokensAfterUsage: 0,
    latestUsageResponseId: undefined,
    unreportedOutputTokens: 0,
    currentResponse: null,
    transcriptHasMediaInput: false,
  }
}

function accumulateTranscriptContext(
  state: TranscriptContextAccumulator,
  entry: RawEntry,
): void {
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
    state.latestUsage = null
    state.estimatedTokensFromMessages = 0
    state.estimatedTokensAfterUsage = 0
    state.latestUsageResponseId = undefined
    state.unreportedOutputTokens = 0
    state.currentResponse = null
    state.transcriptHasMediaInput = false
  }

  if (typeof entry.message?.model === 'string') {
    state.latestModel = entry.message.model
  }

  const assistant = entry.type === 'assistant' && entry.message
    ? { ...entry, message: { ...entry.message, content: entry.message.content ?? [] } } as unknown as AssistantMessage
    : undefined
  const responseId = assistant?.message.model !== SYNTHETIC_MODEL
    ? assistant?.message.id
    : undefined
  let tokens = 0
  if (
    entry.type === 'user' ||
    entry.type === 'assistant' ||
    entry.type === 'attachment'
  ) {
    tokens = roughTokenCountEstimationForMessage(entry)
    state.estimatedTokensFromMessages += tokens
    if (!state.transcriptHasMediaInput && hasMediaInput([entry])) {
      state.transcriptHasMediaInput = true
    }
  }

  // A streamed response has one assistant record per content block, sometimes
  // interleaved with tool results. Keep only its counters, so later siblings
  // neither erase earlier results nor charge the response's output twice.
  if (responseId && state.currentResponse?.id !== responseId) {
    state.currentResponse = { id: responseId, outputTokens: 0, tailTokens: 0 }
  }
  if (responseId && state.currentResponse) {
    state.currentResponse.outputTokens += tokens
  } else if (state.currentResponse) {
    state.currentResponse.tailTokens += tokens
  }
  if (responseId && responseId === state.latestUsageResponseId) {
    if (state.latestUsage?.outputTokens === 0) state.unreportedOutputTokens += tokens
  } else {
    state.estimatedTokensAfterUsage += tokens
  }

  const usage = assistant ? getTokenUsage(assistant) : undefined
  const model = entry.message?.model
  if (!usage || typeof model !== 'string' || !isUsableContextUsage(usage)) return

  const inputTokens =
    typeof usage.input_tokens === 'number' ? usage.input_tokens : 0
  const outputTokens =
    typeof usage.output_tokens === 'number' ? usage.output_tokens : 0
  const cacheReadInputTokens =
    typeof usage.cache_read_input_tokens === 'number'
      ? usage.cache_read_input_tokens
      : 0
  const cacheCreationInputTokens =
    typeof usage.cache_creation_input_tokens === 'number'
      ? usage.cache_creation_input_tokens
      : 0

  state.latestUsage = {
    model,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
  }
  state.latestUsageResponseId = responseId
  state.estimatedTokensAfterUsage = responseId ? state.currentResponse!.tailTokens : 0
  state.unreportedOutputTokens = outputTokens === 0
    ? responseId ? state.currentResponse!.outputTokens : tokens
    : 0
}

function resolveTranscriptContextUsage(
  state: TranscriptContextAccumulator,
): NonNullable<TranscriptContextAccumulator['latestUsage']> | null {
  if (state.latestUsage) return state.latestUsage
  if (!state.latestModel) return null
  return {
    model: state.latestModel,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  }
}

function normalizeMessageUsage(usage: RawMessageUsage): MessageUsage | undefined {
  if (!usage) return undefined

  const normalized: MessageUsage = {}
  if (typeof usage.input_tokens === 'number' && Number.isFinite(usage.input_tokens)) {
    normalized.input_tokens = usage.input_tokens
  }
  if (typeof usage.output_tokens === 'number' && Number.isFinite(usage.output_tokens)) {
    normalized.output_tokens = usage.output_tokens
  }
  if (
    typeof usage.cache_read_input_tokens === 'number' &&
    Number.isFinite(usage.cache_read_input_tokens)
  ) {
    normalized.cache_read_input_tokens = usage.cache_read_input_tokens
  }
  if (
    typeof usage.cache_creation_input_tokens === 'number' &&
    Number.isFinite(usage.cache_creation_input_tokens)
  ) {
    normalized.cache_creation_input_tokens = usage.cache_creation_input_tokens
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined
}

type SessionListSummaryCacheEntry = {
  mtimeMs: number
  size: number
  summary: SessionListSummary
}

/** Index rows minus the transcripts the index could not project, which are read from disk. */
type DegradedListPlan = {
  excludedPaths: ReadonlySet<string>
  revision: string
}

/** The index's own list order: modified_at_ms DESC, session_id ASC, transcript_path ASC. */
function compareIndexedListRows(left: IndexedSessionRow, right: IndexedSessionRow): number {
  const byTime = Date.parse(right.modifiedAt) - Date.parse(left.modifiedAt)
  if (byTime) return byTime
  if (left.id !== right.id) return left.id < right.id ? -1 : 1
  if (left.transcriptPath !== right.transcriptPath) return left.transcriptPath < right.transcriptPath ? -1 : 1
  return 0
}

const DEFAULT_SESSION_LIST_CACHE_MAX_ENTRIES = 16
const DEFAULT_SESSION_LIST_SUMMARY_CACHE_MAX_ENTRIES = 20_000
const SESSION_LIST_WORKSPACE_PROBE_TIMEOUT_MS = 500

const VALID_SESSION_PERMISSION_MODES = new Set([
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
  'dontAsk',
  'auto',
])
const VALID_SESSION_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

type ContentBlock = Record<string, unknown>

const USER_INTERRUPTION_TEXTS = new Set([
  '[Request interrupted by user]',
  '[Request interrupted by user for tool use]',
])

const NO_RESPONSE_REQUESTED_TEXT = 'No response requested.'
const TASK_NOTIFICATION_RE = /^<task-notification>\s*[\s\S]*<\/task-notification>$/i
const TASK_NOTIFICATION_BLOCK_RE = /<task-notification>\s*[\s\S]*?<\/task-notification>/i
const TASK_NOTIFICATION_BLOCKS_RE = /<task-notification>\s*[\s\S]*?<\/task-notification>/gi
const PERSISTED_TASK_NOTIFICATION_ENTRY_TYPE = 'cc-haha-task-notification'
const PROVIDER_MODEL_ALIAS_SEPARATORS = ['-', '_', ':', '/', '.', ' ']

function normalizeProviderModelAlias(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[1m\]$/i, '')
    .replace(/:1m$/i, '')
    .trim()
}

function providerModelLooksRelated(
  transcriptModel: string,
  configuredModel: string,
): boolean {
  const transcript = normalizeProviderModelAlias(transcriptModel)
  const configured = normalizeProviderModelAlias(configuredModel)
  if (!transcript || !configured) return false
  if (transcript === configured) return true

  const shorter = Math.min(transcript.length, configured.length)
  if (shorter < 6) return false

  return PROVIDER_MODEL_ALIAS_SEPARATORS.some((separator) => (
    transcript.startsWith(`${configured}${separator}`) ||
    configured.startsWith(`${transcript}${separator}`)
  ))
}

/**
 * Accumulator for the getInspectionTranscriptSnapshot fold.
 *
 * Every field is monotonic with respect to appended transcript records — sums
 * only grow, scalars are last-wins, firstUsageAt/lastUsageAt are min/max, and
 * `models` is upserted per model. That is what makes resuming from a byte
 * offset equivalent to re-reading the whole file.
 */
type InspectionFoldState = {
  latestWorkDir: string | null
  latestCwd: string | null
  repository: PreparedSessionWorkspace['repository'] | undefined
  worktreeSession: PersistedWorktreeSession | null | undefined
  additionalDirectories: string[]
  agentProfile?: 'standard' | 'lean'
  permissionMode: string | undefined
  runtimeProviderId: string | null | undefined
  runtimeModelId: string | undefined
  nativeSessionId: string | undefined
  effortLevel: string | undefined
  openAIFastMode: boolean | undefined
  customTitle: string | null
  transcriptMessageCount: number
  metadata: TranscriptMetadataSnapshot
  models: Map<string, TranscriptUsageSnapshot['models'][number]>
  /**
   * The runtime metadata in force when each model's usage was recorded. A session can
   * switch providers mid-transcript, so a model's context window has to be resolved
   * against the runtime that produced it rather than against the session's latest one.
   */
  modelRuntimeHints: Map<string, ProviderContextWindowHint>
  totalCostUSD: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadInputTokens: number
  totalCacheCreationInputTokens: number
  totalWebSearchRequests: number
  hasUnknownModelCost: boolean
  firstUsageAt: number | null
  lastUsageAt: number | null
  contextState: TranscriptContextAccumulator
  /** Running per-reply maxima, retained so an append is not billed a second time. */
  usageLedger: UsageLedger
}

function createInspectionFoldState(): InspectionFoldState {
  return {
    latestWorkDir: null,
    latestCwd: null,
    repository: undefined,
    worktreeSession: undefined,
    additionalDirectories: [],
    permissionMode: undefined,
    runtimeProviderId: undefined,
    runtimeModelId: undefined,
    nativeSessionId: undefined,
    effortLevel: undefined,
    openAIFastMode: undefined,
    customTitle: null,
    transcriptMessageCount: 0,
    metadata: {},
    models: new Map(),
    modelRuntimeHints: new Map(),
    totalCostUSD: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadInputTokens: 0,
    totalCacheCreationInputTokens: 0,
    totalWebSearchRequests: 0,
    hasUnknownModelCost: false,
    firstUsageAt: null,
    lastUsageAt: null,
    contextState: createTranscriptContextAccumulator(),
    usageLedger: new Map(),
  }
}

/**
 * Isolate a fold state so cache and caller never share mutable structure.
 * Callers mutate `models` entries after the fold (contextWindow lookup), which
 * would otherwise corrupt the cached aggregate for the next resume.
 */
function cloneInspectionFoldState(state: InspectionFoldState): InspectionFoldState {
  return {
    ...state,
    additionalDirectories: [...(state.additionalDirectories ?? [])],
    metadata: { ...state.metadata },
    repository: state.repository ? { ...state.repository } : state.repository,
    contextState: {
      ...state.contextState,
      latestUsage: state.contextState.latestUsage ? { ...state.contextState.latestUsage } : null,
      currentResponse: state.contextState.currentResponse ? { ...state.contextState.currentResponse } : null,
    },
    models: new Map(
      [...state.models.entries()].map(([key, value]) => [key, { ...value }]),
    ),
    modelRuntimeHints: new Map(
      [...state.modelRuntimeHints.entries()].map(([key, value]) => [key, { ...value }]),
    ),
    usageLedger: new Map(
      [...state.usageLedger.entries()].map(([key, value]) => [key, { ...value }]),
    ),
  }
}

type FileIdentity = { dev: bigint, ino: bigint }

async function statFileIdentity(filePath: string): Promise<FileIdentity | null> {
  try {
    const stat = await fs.stat(filePath, { bigint: true })
    return { dev: stat.dev, ino: stat.ino }
  } catch {
    return null
  }
}

function isSameFileIdentity(left: FileIdentity, right: FileIdentity | null): boolean {
  return right !== null && left.dev === right.dev && left.ino === right.ino
}

// ============================================================================
// Service
// ============================================================================

type SharedSessionMutationState = {
  epoch: number
  bypass: {
    completionMarker: string | null
    requiresAdditionalCompletion: boolean
  } | null
}

const sharedSessionMutationStates = new WeakMap<LocalIndexGateway, SharedSessionMutationState>()
// SDK init and startup can update the same session through different service
// instances. Cleanup must not remove a launch snapshot during a metadata read.
const sessionMetadataMutationQueues = new Map<string, Promise<void>>()

function getSharedSessionMutationState(
  gateway: LocalIndexGateway,
): SharedSessionMutationState {
  const existing = sharedSessionMutationStates.get(gateway)
  if (existing) return existing
  const created: SharedSessionMutationState = { epoch: 0, bypass: null }
  sharedSessionMutationStates.set(gateway, created)
  return created
}

// Read-time evidence only: spreads preserve it, JSON serialization does not.
// A malformed before map must not become indistinguishable from a valid {}.
const malformedFileHistoryBefore = Symbol('malformed-file-history-before')

export function hasMalformedFileHistoryBefore(snapshot: FileHistorySnapshot): boolean {
  return (snapshot as FileHistorySnapshot & { [malformedFileHistoryBefore]?: true })[malformedFileHistoryBefore] === true
}

const ANTIGRAVITY_LIST_INVALIDATE_THROTTLE_MS = 5_000
const MAX_ANTIGRAVITY_APPEND_TARGETS = 64

export class SessionService {
  private readonly uiFileHistoryReads = new Map<string, Promise<RawEntry[]>>()
  private readonly antigravityAppendTargets = new Map<string, {
    nativeSessionId: string
    filePath: string
    workDir: string
    dev: bigint
    ino: bigint
    size: bigint
    mtimeNs: bigint
    lastListInvalidatedAt: number
  }>()

  private providerService = new ProviderService()
  // Keep launch state available when retention disables or removes transcripts.
  // Scope keys by config directory so test/embedded server instances cannot mix state.
  private readonly memoryLaunchInfo = new Map<string, SessionLaunchInfo>()
  // Creation or a valid runtime metadata update establishes a session lifetime
  // independently of its transcript. Cleanup can remove that file before the
  // next runtime update supplies memoryLaunchInfo.
  private readonly knownSessionKeys = new Set<string>()
  private readonly privateTitles = new Map<string, Set<string>>()

  shouldPersistSession(): boolean {
    return getSettings_DEPRECATED()?.cleanupPeriodDays !== 0
  }

  private memorySessionKey(sessionId: string): string {
    return `${this.getConfigDir()}:${sessionId}`
  }

  private async withSessionMetadataMutation<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
    const key = this.memorySessionKey(sessionId)
    const previous = sessionMetadataMutationQueues.get(key) ?? Promise.resolve()
    const operation = previous.then(action)
    const queued = operation.then(() => {}, () => {})
    sessionMetadataMutationQueues.set(key, queued)
    try {
      return await operation
    } finally {
      if (sessionMetadataMutationQueues.get(key) === queued) sessionMetadataMutationQueues.delete(key)
    }
  }

  private rememberPrivateTitle(sessionId: string, title: string): void {
    const key = this.memorySessionKey(sessionId)
    const titles = this.privateTitles.get(key) ?? new Set<string>()
    titles.add(title)
    this.privateTitles.set(key, titles)
  }

  private canPersistTitle(sessionId: string, title: string): boolean {
    return this.shouldPersistSession() &&
      !this.privateTitles.get(this.memorySessionKey(sessionId))?.has(title)
  }

  /**
   * Patch an existing index row with a title the transcript just received.
   *
   * A title entry is a tiny, authoritative mutation. Without this the row keeps the old
   * title until the transcript watcher runs its full projection, which a cold restart can
   * outrun — serving a stale title for a session whose transcript already has the new one.
   */
  private syncIndexedSessionTitle(sessionId: string, title: string): void {
    this.localIndexGateway.updateSessionTitle?.(sessionId, title)
  }

  private readonly pendingTaskNotificationWrites = new Map<
    string,
    Set<{
      controller: AbortController
      promise: Promise<void>
      notification: SessionTaskNotification
      persisted: boolean
    }>
  >()
  private readonly taskNotificationMutationEpochs = new Map<string, number>()

  async drainForMigration(): Promise<void> {
    const writes = [...this.pendingTaskNotificationWrites.values()].flatMap(entries => [...entries].map(entry => entry.promise))
    await Promise.all(writes)
  }
  private readonly clearingTaskNotificationSessions = new Set<string>()

  private readonly localIndexGateway: LocalIndexGateway
  private readonly now: () => number
  private readonly indexFailureCooldownMs: number
  private readonly shadowComparisonMinIntervalMs: number
  private readonly recordShadowComparison: (comparison: SessionListShadowComparison) => void
  private readonly targetedEntryReader: typeof readSessionEntriesByLocator
  private indexFailureCooldownUntil = 0
  private observedSharedMutationEpoch: number
  private lastShadowComparisonSignature: string | null = null
  private lastShadowComparisonRecordedAt = Number.NEGATIVE_INFINITY

  private readonly sessionListCacheTtlMs = 5_000
  private readonly sessionListCacheMaxEntries: number
  private readonly sessionListSummaryCacheMaxEntries: number
  private readonly sessionListCache = new Map<string, {
    expiresAt: number
    result: { sessions: SessionListItem[]; total: number }
  }>()
  private readonly sessionListRequests = new Map<
    string,
    Promise<{ sessions: SessionListItem[]; total: number }>
  >()
  private sessionListCacheGeneration = 0
  private readonly sessionListSummaryCache = new Map<string, SessionListSummaryCacheEntry>()
  private readonly sessionListSummaryRequests = new Map<string, Promise<SessionListSummary>>()
  private activeSessionListCacheScope: string | null = null
  private readonly readCacheMaxTotalBytes = 64 * 1024 * 1024
  // Matches CLI MAX_TRANSCRIPT_READ_BYTES (50 MiB) — never whole-load multi-GB transcripts.
  private readonly maxFullJsonlReadBytes: number
  private readCacheTotalBytes = 0
  private readonly readJsonlCache = new Map<string, {
    mtimeMs: number
    size: number
    entries: RawEntry[]
    parseComplete: boolean
    /**
     * Byte offset of the last complete line folded into `entries`.
     *
     * An active transcript gains one line per event, so (mtime, size) changes
     * on every append and the whole file was re-read + re-parsed each poll —
     * 10 GB/day of redundant `JSON.parse` on a single 27 MB session, which is
     * the main-thread cost behind the "UI stutters while a fast model streams"
     * report. Recording the offset lets an append resume from the tail.
     *
     * `entries` is only valid up to this offset: a file rewritten in place can
     * keep growing while its prefix changes, so the resume path additionally
     * verifies trailing records at the cached offset (see `readAppendedJsonl`).
     */
    offset: number
    /**
     * How many leading records of `entries` lie within `offset`.
     *
     * A transcript whose final record has no terminating newline is still
     * parsed (a full read wants its content), but that record sits *past* the
     * offset — the writer may still be appending to it. Resuming from the
     * offset therefore has to start from this count, not from `entries.length`,
     * or the unterminated record gets read a second time once it is complete
     * and appears twice in the transcript.
     */
    resumableEntries: number
  }>()
  private readonly readJsonlInFlight = new Map<
    string,
    Promise<{ entries: RawEntry[]; exists: boolean; parseComplete: boolean }>
  >()
  /**
   * Resumable fold state for getInspectionTranscriptSnapshot, keyed by path.
   *
   * The snapshot is a fold over an append-only transcript whose every
   * accumulator is monotonic (sums, min/max, last-wins scalars, Map upserts),
   * so resuming from a byte offset yields the same result as a full re-parse.
   * Holds small aggregates, not file content. Sized to match
   * `inspectionSnapshots`: a session whose fold seed was evicted re-reads its
   * whole transcript, and several sessions poll at once.
   */
  private readonly inspectionFoldCache = new Map<string, {
    offset: number
    fold: InspectionFoldState
  }>()
  private readonly inspectionFoldCacheMaxEntries = 32
  /**
   * Resume point for the session-list summary fold, keyed by transcript path.
   *
   * `sessionListSummaryCache` already skips files whose (mtime, size) are
   * unchanged, so the files that reach `scanSessionListSummary` on a sidebar
   * refresh are the ones being appended to right now — the active session. On a
   * multi-hundred-MB transcript that full re-parse is seconds of CPU per
   * refresh. Holding the reducer's projection lets the next scan fold only the
   * appended bytes.
   */
  private readonly sessionSummaryFoldCache = new Map<string, {
    size: number
    mtimeMs: number
    projection: TranscriptProjection
    fallbackModifiedAt: string
  }>()
  private readonly sessionSummaryFoldCacheMaxEntries = 8
  private readonly recordJsonlParseMetric: (metric: JsonlParseMetric) => void
  /** R2: rate-limit oversized console.warn per path so logs don't look like a storm. */
  private readonly oversizedWarnLastAt = new Map<string, number>()
  private readonly oversizedWarnMinIntervalMs: number
  /**
   * Per-file throttle for the diagnostics write, plus the count suppressed
   * since the last emitted event.
   *
   * The read path is polled every few seconds per active session, and writing
   * a line for every hit and miss made the diagnostics log its own load: a
   * single busy session produced ~1.7k lines in a day, which both costs an
   * append per poll and buries the reads worth looking at. Notable events
   * (oversized-tail reads, slow reads) still always get through.
   */
  private readonly jsonlMetricLastAt = new Map<string, number>()
  private readonly jsonlMetricSuppressed = new Map<string, number>()
  private readonly jsonlMetricMinIntervalMs: number
  private readonly jsonlMetricSlowMs: number
  /**
   * How much of the cached prefix an append resume re-reads to confirm the file
   * was not rewritten in place, and how many trailing records it anchors on.
   *
   * Reading the whole prefix would cost as much as the full read it replaces
   * (31 MB here), so the check is deliberately an anchor on the prefix's end.
   */
  private readonly appendVerifyWindowBytes = 64 * 1024
  private readonly appendVerifyEntries = 3
  private readonly projectHistory: ProjectSessionHistory
  /**
   * Recovery snapshots keyed by session, invalidated by the transcript's stat
   * signature. A recovery pass is a whole-source state reduction (usage totals,
   * tool ownership, budget eviction), so an append cannot be folded incrementally
   * and every miss re-reads the transcript from byte 0 — measured at ~920ms per
   * round for four sessions when the cap of two let active polls evict each
   * other. The cap must cover every session a user can keep open at once, and
   * the in-flight request is stored so concurrent callers share one pass instead
   * of queueing behind the single recovery read lane.
   */
  private readonly historyRecoveryCacheMaxEntries = 16
  private readonly historyRecoveryCache = new Map<string, { signature: string; request: Promise<SessionHistoryRecovery> }>()
  private readonly historyRecoveryRequests = new Map<string, Promise<SessionHistoryRecovery>>()
  /**
   * Bounded metadata projection shared by launch-info, work-dir and title reads
   * (re-ported from upstream). One fold means a picker asking for a title never
   * re-scans a transcript the sidebar already folded, and the fixed per-record
   * budget stops a maliciously large scalar from materializing the whole file.
   */
  private readonly metadataProjectionCache = new Map<string, SessionMetadataProjection & { signature: string }>()
  private readonly metadataProjectionRequests = new Map<string, Promise<SessionMetadataProjection>>()
  /**
   * Runtime metadata past a pending source's committed projection, keyed by
   * transcript path. `end` is where folding stopped, so a growing transcript
   * only reads its new bytes.
   *
   * Populated off the request path: `overlayUnindexedRuntime` only ever reads
   * this map, it never folds a transcript itself. A miss or a stale
   * `indexedBytes` queues `refreshUnindexedRuntimeOverlay` on
   * `overlayRefreshQueue` instead, so a request for a session whose source is
   * still far behind (a multi-hundred-MB pending gap) returns immediately
   * with the index's last-known runtime and never blocks the event loop.
   */
  private readonly unindexedRuntimeCache = new Map<string, {
    identity: string
    indexedBytes: number
    end: number
    overlay: RuntimeOverlay
  }>()
  /** FIFO of transcript paths queued for `refreshUnindexedRuntimeOverlay`; presence means queued or in-flight. */
  private readonly overlayRefreshQueue: string[] = []
  /** Freshest known base overlay per queued path, applied when its turn in the queue comes up. */
  private readonly overlayRefreshBase = new Map<string, RuntimeOverlay>()
  private overlayRefreshRunning = false
  /** Addressed Agent call lookups, keyed by `[filePath, toolRef]` and stat signature. */
  private readonly subagentLookupCache = new Map<string, { version: string; transcript: SubagentTranscript }>()
  /**
   * Inspection snapshots shared by the metadata/context/usage readers, keyed by the
   * transcript's stat signature plus the provider/env revision its token budget depends on.
   *
   * An append changes the stat signature, so every active conversation creates a
   * new entry on each poll. The cap must therefore cover every session a user can
   * have open at once, or the oldest are evicted before their next tick and the
   * whole transcript is folded again — measured at ~3.9s per round for twelve
   * sessions with a cap of 8. `inspectionFoldCache` resumes a fold from a byte
   * offset and is what keeps a cache miss cheap, so both are sized together.
   */
  private readonly inspectionSnapshots = new Map<string, { signature: string; request: Promise<SessionInspectionTranscriptSnapshot | null> }>()
  /** Room for every session a user plausibly keeps open at once. */
  private readonly inspectionSnapshotsMaxEntries = 32
  /**
   * Coalesces overlapping whole-history reads. Deliberately not a cache: retaining
   * histories would pin hundreds of MB per session after callers close their views.
   */
  private readonly sessionHistoryRequests = new Map<string, Promise<{ messages: MessageEntry[]; taskNotifications: SessionTaskNotification[] }>>()

  constructor(
    localIndexGateway: LocalIndexGateway = localIndexCoordinator,
    options: SessionServiceLocalIndexOptions = {},
  ) {
    this.localIndexGateway = localIndexGateway
    this.observedSharedMutationEpoch = getSharedSessionMutationState(localIndexGateway).epoch
    this.now = options.now ?? Date.now
    this.indexFailureCooldownMs = options.indexFailureCooldownMs ?? 5_000
    this.shadowComparisonMinIntervalMs = options.shadowComparisonMinIntervalMs ?? 30_000
    this.sessionListCacheMaxEntries = this.normalizeCacheCapacity(
      options.sessionListCacheMaxEntries,
      DEFAULT_SESSION_LIST_CACHE_MAX_ENTRIES,
    )
    this.sessionListSummaryCacheMaxEntries = this.normalizeCacheCapacity(
      options.sessionListSummaryCacheMaxEntries,
      DEFAULT_SESSION_LIST_SUMMARY_CACHE_MAX_ENTRIES,
    )
    this.recordShadowComparison = options.recordShadowComparison ?? ((comparison) => {
      void diagnosticsService.recordEvent({
        type: 'local_index_session_shadow_comparison',
        severity: comparison.matched ? 'info' : 'warn',
        summary: comparison.matched
          ? 'Local session index shadow comparison matched'
          : 'Local session index shadow comparison differed',
        details: comparison,
      })
    })
    this.recordJsonlParseMetric =
      options.recordJsonlParseMetric ??
      ((metric) => {
        const throttled = this.throttleJsonlMetric(metric)
        if (!throttled) return
        void diagnosticsService.recordEvent({
          type: 'session_jsonl_parse',
          severity: throttled.mode === 'tail' ? 'warn' : 'info',
          summary: throttled.cacheHit
            ? `JSONL cache hit ${throttled.fileName} (${throttled.fileBytes} bytes)`
            : `JSONL ${throttled.mode} parse ${throttled.fileName} read=${throttled.readBytes}B in ${throttled.durationMs}ms`,
          details: throttled,
        })
      })
    this.targetedEntryReader = options.targetedEntryReader ?? readSessionEntriesByLocator
    this.maxFullJsonlReadBytes =
      typeof options.maxFullJsonlReadBytes === 'number' &&
      Number.isFinite(options.maxFullJsonlReadBytes) &&
      options.maxFullJsonlReadBytes > 0
        ? Math.floor(options.maxFullJsonlReadBytes)
        : 50 * 1024 * 1024
    this.oversizedWarnMinIntervalMs =
      typeof options.oversizedWarnMinIntervalMs === 'number' &&
      Number.isFinite(options.oversizedWarnMinIntervalMs) &&
      options.oversizedWarnMinIntervalMs >= 0
        ? Math.floor(options.oversizedWarnMinIntervalMs)
        : 5 * 60 * 1000
    this.jsonlMetricMinIntervalMs =
      typeof options.jsonlMetricMinIntervalMs === 'number' &&
      Number.isFinite(options.jsonlMetricMinIntervalMs) &&
      options.jsonlMetricMinIntervalMs >= 0
        ? Math.floor(options.jsonlMetricMinIntervalMs)
        : 30_000
    this.jsonlMetricSlowMs =
      typeof options.jsonlMetricSlowMs === 'number' &&
      Number.isFinite(options.jsonlMetricSlowMs) &&
      options.jsonlMetricSlowMs >= 0
        ? options.jsonlMetricSlowMs
        : 250
    this.projectHistory = new ProjectSessionHistory({
      now: this.now,
      scope: () => this.getConfigDir(),
      revision: () => this.projectHistoryRevision(),
      mutation: () => `${this.getConfigDir()}:${getSharedSessionMutationState(this.localIndexGateway).epoch}:${readSessionArchives(this.getConfigDir()).revision}:${readProjectIdentity(this.getConfigDir()).revision}`,
      identityRevision: () => readProjectIdentity(this.getConfigDir()).revision,
      load: () => this.loadProjectHistoryRows(),
      archiveIds: () => readSessionArchives(this.getConfigDir()).ids,
      pinnedIds: () => readPinnedSessionIds(this.getConfigDir()).ids,
      pinnedRevision: () => readPinnedSessionIds(this.getConfigDir()).revision,
      hydrate: async (row, archived) => {
        try {
          await this.validateIndexedTranscriptPath(
            row.transcriptPath, row.projectPath, row.id, await fs.realpath(this.getProjectsDir()),
          )
          return await this.hydrateIndexedSession(row, undefined, archived)
        } catch (error) {
          if (isENOENT(error)) return null
          this.markIndexReadFailure()
          throw new ApiError(409, 'Project history changed; retry from the first page', 'PROJECT_HISTORY_CHANGED')
        }
      },
    })
  }

  /** R2: true if we should emit console.warn for this oversized path now. */
  private shouldWarnOversized(filePath: string): boolean {
    if (this.oversizedWarnMinIntervalMs <= 0) return true
    const now = this.now()
    const last = this.oversizedWarnLastAt.get(filePath)
    if (last !== undefined && now - last < this.oversizedWarnMinIntervalMs) {
      return false
    }
    this.oversizedWarnLastAt.set(filePath, now)
    // Bound map growth: drop oldest-ish entries when large.
    if (this.oversizedWarnLastAt.size > 200) {
      const oldest = this.oversizedWarnLastAt.keys().next().value
      if (oldest !== undefined) this.oversizedWarnLastAt.delete(oldest)
    }
    return true
  }

  private normalizeCacheCapacity(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
      ? value
      : fallback
  }

  private sessionListCacheKey(options: SessionListOptions | undefined, scope = this.getConfigDir()): string {
    return JSON.stringify({
      scope,
      project: options?.project ?? null,
      limit: options?.limit ?? 50,
      offset: options?.offset ?? 0,
      archived: options?.archived ?? false,
      archiveRevision: readSessionArchives(scope).revision,
      projectIdentityRevision: readProjectIdentity(scope).revision,
    })
  }

  private cloneSessionListResult(result: { sessions: SessionListItem[]; total: number }): { sessions: SessionListItem[]; total: number } {
    return {
      total: result.total,
      sessions: result.sessions.map((session) => ({ ...session })),
    }
  }

  invalidateSessionListCache(): void {
    this.sessionListCache.clear()
    this.sessionListCacheGeneration += 1
    const sharedState = getSharedSessionMutationState(this.localIndexGateway)
    sharedState.epoch += 1
    sharedState.bypass = this.readIndexMutationBypass()
    this.observedSharedMutationEpoch = sharedState.epoch
  }

  private invalidateReadCache(filePath: string): void {
    const existing = this.readJsonlCache.get(filePath)
    if (!existing) return
    this.readCacheTotalBytes -= existing.size
    this.readJsonlCache.delete(filePath)
  }

  private storeReadCache(
    filePath: string,
    mtimeMs: number,
    size: number,
    entries: RawEntry[],
    parseComplete: boolean = true,
    offset: number = size,
    resumableEntries: number = entries.length,
  ): void {
    const previous = this.readJsonlCache.get(filePath)
    if (previous) {
      this.readCacheTotalBytes -= previous.size
      this.readJsonlCache.delete(filePath)
    }
    this.readJsonlCache.set(filePath, {
      mtimeMs,
      size,
      entries,
      parseComplete,
      offset,
      resumableEntries: Math.max(0, Math.min(resumableEntries, entries.length)),
    })
    this.readCacheTotalBytes += size
    while (this.readCacheTotalBytes > this.readCacheMaxTotalBytes) {
      const oldest = this.readJsonlCache.keys().next().value
      if (typeof oldest !== 'string') break
      const evicted = this.readJsonlCache.get(oldest)
      this.readJsonlCache.delete(oldest)
      if (evicted) this.readCacheTotalBytes -= evicted.size
    }
  }

  private prepareSessionListCaches(scope: string): void {
    if (this.activeSessionListCacheScope !== scope) {
      this.sessionListCache.clear()
      this.sessionListSummaryCache.clear()
      this.sessionListCacheGeneration += 1
      this.activeSessionListCacheScope = scope
    }

    const now = this.now()
    for (const [key, entry] of this.sessionListCache) {
      if (entry.expiresAt <= now) this.sessionListCache.delete(key)
    }
  }

  private touchSessionListCacheEntry(
    key: string,
    entry: { expiresAt: number; result: { sessions: SessionListItem[]; total: number } },
  ): void {
    this.sessionListCache.delete(key)
    this.sessionListCache.set(key, entry)
  }

  private enforceSessionListCacheCapacity(): void {
    while (this.sessionListCache.size > this.sessionListCacheMaxEntries) {
      const oldestKey = this.sessionListCache.keys().next().value
      if (oldestKey === undefined) break
      this.sessionListCache.delete(oldestKey)
    }
  }

  private enforceSessionListSummaryCacheCapacity(): void {
    while (this.sessionListSummaryCache.size > this.sessionListSummaryCacheMaxEntries) {
      const oldestKey = this.sessionListSummaryCache.keys().next().value
      if (oldestKey === undefined) break
      this.sessionListSummaryCache.delete(oldestKey)
    }
  }

  private syncSharedMutationEpoch(): void {
    const sharedState = getSharedSessionMutationState(this.localIndexGateway)
    if (sharedState.epoch === this.observedSharedMutationEpoch) return
    this.sessionListCache.clear()
    this.sessionListCacheGeneration += 1
    this.observedSharedMutationEpoch = sharedState.epoch
  }

  private readIndexMutationBypass(): NonNullable<SharedSessionMutationState['bypass']> {
    try {
      const status = this.localIndexGateway.getPublicStatus()
      return {
        completionMarker: status.lastUpdatedAt,
        requiresAdditionalCompletion: status.state === 'building',
      }
    } catch {
      return {
        completionMarker: 'unavailable',
        requiresAdditionalCompletion: true,
      }
    }
  }

  private markIndexReadFailure(): void {
    this.indexFailureCooldownUntil = Math.max(
      this.indexFailureCooldownUntil,
      this.now() + this.indexFailureCooldownMs,
    )
  }

  private getUsableIndexMode(): 'shadow' | 'on' | null {
    let mode: 'off' | 'shadow' | 'on'
    try {
      mode = this.localIndexGateway.getMode()
    } catch {
      this.markIndexReadFailure()
      return null
    }
    if (mode === 'off' || this.now() < this.indexFailureCooldownUntil) return null

    let status: LocalIndexStatus
    try {
      status = this.localIndexGateway.getPublicStatus()
    } catch {
      this.markIndexReadFailure()
      return null
    }

    if (!this.passesMutationBypass(status, status.state === 'ready')) return null

    if (status.state === 'off' || status.state === 'degraded') return null
    try {
      // While building, the scope is expected to be incomplete: routing to the index is
      // what keeps an in-progress build from being answered by a full JSONL scan.
      if (status.state !== 'building' && !this.localIndexGateway.isSessionScopeReady()) {
        return null
      }
    } catch {
      this.markIndexReadFailure()
      return null
    }
    return mode
  }

  /**
   * After an app mutation, index reads wait until the index completes a
   * reconciliation that started after it. `servable` says whether the current
   * snapshot could be served at all once that has happened.
   */
  private passesMutationBypass(status: LocalIndexStatus, servable: boolean): boolean {
    const sharedState = getSharedSessionMutationState(this.localIndexGateway)
    if (sharedState.bypass === null) return true
    if (!servable || status.lastUpdatedAt === sharedState.bypass.completionMarker) {
      return false
    }
    if (sharedState.bypass.requiresAdditionalCompletion) {
      sharedState.bypass = {
        completionMarker: status.lastUpdatedAt,
        requiresAdditionalCompletion: false,
      }
      return false
    }
    sharedState.bypass = null
    return true
  }

  /**
   * A degraded index whose failures all belong to individual transcripts is
   * still a complete snapshot of every other transcript. Session lists keep
   * serving it and read only those transcripts from disk, instead of scanning
   * every JSONL because a handful could not be projected. Only called once
   * `getUsableIndexMode()` has declined the index.
   */
  private getDegradedListPlan(): DegradedListPlan | null {
    const gateway = this.localIndexGateway
    if (!gateway.getSourceScopedFailurePaths) return null
    try {
      if (gateway.getMode() !== 'on' || this.now() < this.indexFailureCooldownUntil) return null
      const status = gateway.getPublicStatus()
      if (status.state !== 'degraded') return null
      const failedPaths = gateway.getSourceScopedFailurePaths()
      if (!failedPaths) return null
      if (!this.passesMutationBypass(status, true)) return null
      const excludedPaths = new Set(failedPaths.map(filePath => path.resolve(filePath)))
      return {
        excludedPaths,
        revision: JSON.stringify([status.lastUpdatedAt, [...excludedPaths].sort()]),
      }
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  /** Whether a degraded-list read may still trust the rows it has collected. */
  private degradedListRemainsServable(): boolean {
    try {
      const status = this.localIndexGateway.getPublicStatus()
      if (status.state === 'off') return false
      if (status.state !== 'degraded') return true
      return this.localIndexGateway.getSourceScopedFailurePaths?.() != null
    } catch {
      return false
    }
  }

  /** Rows for excluded root transcripts, summarized from disk like the file-mode list. */
  private async readExcludedTranscriptRows(
    plan: DegradedListPlan,
    scope: string,
    projectDir?: string,
  ): Promise<IndexedSessionRow[]> {
    const projectsDir = path.resolve(this.getProjectsDir())
    const projectsRoot = await fs.realpath(projectsDir)
    const rows: IndexedSessionRow[] = []
    for (const filePath of plan.excludedPaths) {
      const physicalProjectDir = path.basename(path.dirname(filePath))
      if (path.dirname(path.dirname(filePath)) !== projectsDir) continue
      if (projectDir !== undefined && physicalProjectDir !== projectDir) continue
      const sessionId = path.basename(filePath, '.jsonl')
      try {
        const stat = await this.validateIndexedTranscriptPath(filePath, physicalProjectDir, sessionId, projectsRoot)
        const summary = await this.getCachedSessionListSummary(filePath, physicalProjectDir, stat, scope)
        if (!summary.isTeamWorker) {
          rows.push({ ...summary, id: sessionId, projectPath: physicalProjectDir, transcriptPath: filePath })
        }
      } catch { /* Deleted or unreadable, like the file-mode list. */ }
    }
    return rows
  }

  private indexStatusRemainsUsable(): boolean {
    try {
      const status = this.localIndexGateway.getPublicStatus()
      return status.state !== 'off' && status.state !== 'degraded'
    } catch {
      return false
    }
  }

  private cloneSessionListSummary(summary: SessionListSummary): SessionListSummary {
    return {
      ...summary,
      repository: summary.repository ? { ...summary.repository } : undefined,
      worktreeSession: summary.worktreeSession
        ? { ...summary.worktreeSession }
        : summary.worktreeSession,
    }
  }

  private latestTimestamp(current: string | null, candidate: unknown): string | null {
    if (typeof candidate !== 'string') return current
    const candidateTime = Date.parse(candidate)
    if (!Number.isFinite(candidateTime)) return current
    if (!current) return candidate
    const currentTime = Date.parse(current)
    return !Number.isFinite(currentTime) || candidateTime > currentTime
      ? candidate
      : current
  }

  private metadataMatchesLaunchInfo(
    launchInfo: SessionLaunchInfo | null,
    metadata: SessionMetadataPatch,
  ): boolean {
    if (!launchInfo) return false
    if (metadata.additionalDirectories !== undefined && JSON.stringify(launchInfo.additionalDirectories ?? []) !== JSON.stringify(metadata.additionalDirectories)) return false
    if (normalizeDriveRootPathForPlatform(launchInfo.workDir) !== metadata.workDir) {
      return false
    }
    if (
      JSON.stringify(launchInfo.repository ?? null) !==
      JSON.stringify(metadata.repository ?? null)
    ) {
      return false
    }
    if (
      metadata.worktreeSession !== undefined &&
      JSON.stringify(launchInfo.worktreeSession ?? null) !==
        JSON.stringify(metadata.worktreeSession ?? null)
    ) {
      return false
    }
    if (
      metadata.permissionMode &&
      VALID_SESSION_PERMISSION_MODES.has(metadata.permissionMode) &&
      launchInfo.permissionMode !== metadata.permissionMode
    ) {
      return false
    }
    if (
      metadata.prePlanPermissionMode !== undefined &&
      launchInfo.prePlanPermissionMode !== (metadata.prePlanPermissionMode ?? undefined)
    ) {
      return false
    }
    if (
      metadata.runtimeProviderId !== undefined &&
      launchInfo.runtimeProviderId !== metadata.runtimeProviderId
    ) {
      return false
    }
    if (metadata.runtimeModelId && launchInfo.runtimeModelId !== metadata.runtimeModelId) {
      return false
    }
    if (metadata.nativeSessionId !== undefined && launchInfo.nativeSessionId !== metadata.nativeSessionId) {
      return false
    }
    if (
      typeof metadata.antigravityForkSeedPending === 'boolean' &&
      Boolean(launchInfo.antigravityForkSeedPending) !== metadata.antigravityForkSeedPending
    ) {
      return false
    }
    if (launchInfo.effortLevel !== resolveSessionEffortLevel(metadata, launchInfo.effortLevel)) {
      return false
    }
    if (typeof metadata.openAIFastMode === 'boolean' && launchInfo.openAIFastMode !== metadata.openAIFastMode) {
      return false
    }
    return true
  }

  private async getCachedSessionListSummary(
    filePath: string,
    projectDir: string,
    stat: Stats,
    scope: string,
  ): Promise<SessionListSummary> {
    const cached = this.sessionListSummaryCache.get(filePath)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      this.sessionListSummaryCache.delete(filePath)
      this.sessionListSummaryCache.set(filePath, cached)
      return this.cloneSessionListSummary(cached.summary)
    }

    const requestKey = `${filePath}:${stat.mtimeMs}:${stat.size}`
    const inFlight = this.sessionListSummaryRequests.get(requestKey)
    if (inFlight) {
      return this.cloneSessionListSummary(await inFlight)
    }

    const request = this.scanSessionListSummary(filePath, projectDir, stat)
    this.sessionListSummaryRequests.set(requestKey, request)
    try {
      const summary = await request
      if (this.activeSessionListCacheScope === scope) {
        this.sessionListSummaryCache.set(filePath, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          summary: this.cloneSessionListSummary(summary),
        })
        this.enforceSessionListSummaryCacheCapacity()
      }
      return this.cloneSessionListSummary(summary)
    } finally {
      if (this.sessionListSummaryRequests.get(requestKey) === request) {
        this.sessionListSummaryRequests.delete(requestKey)
      }
    }
  }

  // --------------------------------------------------------------------------
  // Config helpers
  // --------------------------------------------------------------------------

  private getConfigDir(): string {
    return path.resolve(getClaudeConfigHomeDir())
  }

  private getProjectsDir(): string {
    return path.join(this.getConfigDir(), 'projects')
  }

  /**
   * Sanitize a path the same way the shared session storage does.
   * This must remain Windows-safe, so reserved characters such as ':' are normalized too.
   */
  private sanitizePath(dirPath: string): string {
    return sanitizePortablePath(dirPath)
  }

  // --------------------------------------------------------------------------
  // JSONL parsing
  // --------------------------------------------------------------------------

  private async readJsonlFileWithDiagnostics(
    filePath: string,
    options: {
      /** Drops tool outputs and charges the source and what is kept. */
      omission?: TranscriptReadBudget
      /** Lines failing this can never hold a wanted entry and are not parsed. */
      mayContainEntry?: (line: string) => boolean
    } = {},
  ): Promise<{
    entries: RawEntry[]
    exists: boolean
    parseComplete: boolean
  }> {
    const { omission, mayContainEntry } = options
    // The omission budget cannot use the entry cache: a cached read kept the
    // tool outputs the caller asked to drop, so charging it would undercount
    // and caching the omitted result would poison later full reads. Omitted
    // reads always go through the streaming path below.
    if (omission || mayContainEntry) {
      const entries: RawEntry[] = []
      const agentToolUseIds = new Set<string>()
      let parseComplete = true
      if (omission) {
        const size = await fs.stat(filePath).then((stat) => stat.size, () => 0)
        omission.sourceBytes += size
        if (omission.sourceBytes > omission.maxSourceBytes) throw omission.overBudgetError
      }
      const stream = createReadStream(filePath, { encoding: 'utf8' })
      const lines = createInterface({ input: stream, crlfDelay: Infinity })
      try {
        for await (const line of lines) {
          omission?.signal?.throwIfAborted()
          const trimmed = line.trim()
          if (!trimmed) continue
          if (mayContainEntry && !mayContainEntry(trimmed)) continue
          let entry: RawEntry
          try {
            entry = JSON.parse(trimmed) as RawEntry
          } catch {
            parseComplete = false
            continue
          }
          if (omission) {
            // Snapshots are read (and charged) on their own and never become messages.
            if (entry.type === 'file-history-snapshot') continue
            chargeRetained(omission, omitEntryToolOutputs(entry, agentToolUseIds)
              ? JSON.stringify(entry).length
              : trimmed.length)
          }
          entries.push(entry)
        }
        return { entries, exists: true, parseComplete }
      } catch (err: unknown) {
        if (isENOENT(err)) {
          return { entries: [], exists: false, parseComplete: false }
        }
        throw err
      } finally {
        lines.close()
        stream.destroy()
      }
    }
    let stat: { mtimeMs: number; size: number }
    try {
      stat = await fs.stat(filePath)
    } catch (err: unknown) {
      if (isENOENT(err)) {
        return { entries: [], exists: false, parseComplete: false }
      }
      throw err
    }

    const cached = this.readJsonlCache.get(filePath)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      const started = performance.now()
      const entries = cached.entries.slice()
      this.emitJsonlParseMetric({
        cacheHit: true,
        mode: stat.size > this.maxFullJsonlReadBytes ? 'tail' : 'full',
        fileBytes: stat.size,
        readBytes: 0,
        entryCount: entries.length,
        durationMs: performance.now() - started,
        cachedAfterRead: false,
        fileName: path.basename(filePath),
      })
      return {
        entries,
        exists: true,
        parseComplete: cached.parseComplete,
      }
    }

    const inFlight = this.readJsonlInFlight.get(filePath)
    if (inFlight) {
      const result = await inFlight
      return {
        entries: result.entries.slice(),
        exists: result.exists,
        parseComplete: result.parseComplete,
      }
    }

    const readPromise = (async () => {
      const cached = this.readJsonlCache.get(filePath)
      if (cached) {
        const appended = await this.readAppendedJsonl(filePath, stat, cached)
        if (appended) return appended
      }
      return this.readAndParseJsonl(filePath, stat)
    })()
    this.readJsonlInFlight.set(filePath, readPromise)
    try {
      const result = await readPromise
      return {
        entries: result.entries.slice(),
        exists: result.exists,
        parseComplete: result.parseComplete,
      }
    } finally {
      this.readJsonlInFlight.delete(filePath)
    }
  }

  /**
   * Serve a growing transcript by parsing only the bytes appended since the
   * cached read.
   *
   * An active session appends a line per event, so (mtime, size) never matches
   * the previous read and every poll re-parsed the whole file — a 31 MB
   * transcript re-read every few seconds while a model streams, which is the
   * largest single cost behind the "UI stutters" report. Resuming from the last
   * complete-line offset turns that into a read of just the new tail.
   *
   * Returns null whenever the append-only assumption cannot be confirmed, so
   * the caller falls back to a full read. Size alone cannot confirm it: a file
   * rewritten in place (session rewind truncates and rewrites) can end up
   * *larger* than the cached size with a completely different prefix, so the
   * bytes at the end of the cached prefix are re-verified against disk before
   * anything is reused.
   */
  private async readAppendedJsonl(
    filePath: string,
    stat: { mtimeMs: number; size: number },
    cached: {
      mtimeMs: number
      size: number
      entries: RawEntry[]
      parseComplete: boolean
      offset: number
      resumableEntries: number
    },
  ): Promise<{ entries: RawEntry[]; exists: boolean; parseComplete: boolean } | null> {
    // Shrink or a backwards clock: not an append.
    if (stat.size < cached.offset || stat.mtimeMs < cached.mtimeMs) return null
    // Nothing cached to resume from, or nothing new — the exact-match path
    // above already handled an unchanged file.
    if (cached.offset <= 0 || stat.size <= cached.offset) return null
    // Stay out of the oversized regime the tail path owns; a transcript that
    // crosses the ceiling must keep degrading to a tail window rather than
    // accumulating in the cache.
    if (stat.size > this.maxFullJsonlReadBytes) return null

    const started = performance.now()
    const fileName = path.basename(filePath)
    const windowStart = Math.max(0, cached.offset - this.appendVerifyWindowBytes)
    const tail = await this.readJsonlRange(filePath, windowStart, cached.offset)
    if (tail === null || !this.jsonlTailMatch(tail, cached.entries, cached.resumableEntries)) {
      return null
    }

    // Only the records inside the offset are reused. Anything past it came from
    // a line that had not been terminated yet and is about to be read again.
    const entries = cached.entries.slice(0, cached.resumableEntries)
    let parseComplete = cached.parseComplete
    let malformed = false
    const appended = await this.streamJsonlFileFrom(
      filePath,
      cached.offset,
      (entry) => entries.push(entry),
      true,
      () => {
        malformed = true
      },
    )
    if (malformed) parseComplete = false

    // `consumed` stops at the last complete line, so a record still being
    // written is kept in `entries` (matching a full read) but excluded from the
    // resumable prefix — the next append re-parses it whole rather than
    // splicing its halves together.
    this.storeReadCache(
      filePath,
      stat.mtimeMs,
      stat.size,
      entries,
      parseComplete,
      appended.consumed,
      cached.resumableEntries + appended.completeEntries,
    )
    this.emitJsonlParseMetric({
      cacheHit: false,
      mode: 'append',
      fileBytes: stat.size,
      readBytes: stat.size - cached.offset,
      entryCount: entries.length,
      durationMs: performance.now() - started,
      cachedAfterRead: true,
      fileName,
    })
    return { entries: entries.slice(), exists: true, parseComplete }
  }

  /** Read `[start, end)`, or null if the file cannot supply it. */
  private async readJsonlRange(
    filePath: string,
    start: number,
    end: number,
  ): Promise<Buffer | null> {
    const length = end - start
    if (length <= 0) return null
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined
    try {
      handle = await fs.open(filePath, 'r')
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, start)
      return bytesRead === length ? buffer : null
    } catch (err: unknown) {
      if (isENOENT(err)) return null
      throw err
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  /**
   * Does the end of the cached prefix still match the bytes on disk?
   *
   * `tail` is the window ending exactly at the cached offset. The last few
   * *complete* records must sit inside it in order, and the window must end
   * right after one of them — that is, at the offset the cache believes the
   * file ended. Records are located by searching for their serialization rather
   * than by re-serializing to a fixed width, so the check stays exact for
   * transcripts that were pretty-printed or had their keys reordered.
   *
   * Anchoring on records rather than on raw bytes is what makes this robust to
   * the trailing partial: a record still being written is in `entries` but past
   * the offset, and the bytes just before the offset are a complete line either
   * way. For the same reason the window must end in a newline — anything else
   * means the cached offset is not a record boundary on disk.
   *
   * Only the records inside the cached offset are checked — `resumableEntries`,
   * not `entries.length`. A record still being written sits past the offset and
   * its bytes on disk may already have grown beyond what the cache parsed, so
   * requiring it to match would fail the check on exactly the transcripts the
   * resume path exists for.
   *
   * This anchors the prefix's *end*, it does not compare the whole prefix. A
   * rewrite that edits an earlier record *without changing the file's total
   * byte length* leaves the final records byte-identical at the same offsets
   * and is not caught — the stale record survives until the file is read whole
   * again. Every writer in this codebase is strictly append-only
   * (`appendFile` / `createWriteStream(flags:'a')`), and the one in-place
   * rewrite that exists (session rewind from a checkpoint) truncates first, so
   * the size guard rejects it. The residual case needs an external process
   * editing the transcript in place, which is out of scope for a read cache;
   * comparing the whole prefix would cost as much as the full read this path
   * exists to avoid. A window too small to hold the verified records fails the
   * check, which degrades to a full read rather than to a wrong one.
   */
  private jsonlTailMatch(tail: Buffer, entries: RawEntry[], resumableEntries: number): boolean {
    if (tail.length === 0 || tail[tail.length - 1] !== 0x0a) return false
    const last = Math.min(resumableEntries, entries.length)
    if (last <= 0) return false
    const first = Math.max(0, last - this.appendVerifyEntries)

    let cursor = 0
    for (let i = first; i < last; i += 1) {
      const line = Buffer.from(JSON.stringify(entries[i]), 'utf8')
      const start = tail.indexOf(line, cursor)
      if (start === -1) return false
      const newline = start + line.length
      if (tail[newline] !== 0x0a) return false
      // The window ends at the cached offset, so the record whose newline is
      // the final byte is the one the offset was measured after.
      if (newline === tail.length - 1) return true
      cursor = newline + 1
    }
    return false
  }

  private emitJsonlParseMetric(metric: JsonlParseMetric): void {
    try {
      this.recordJsonlParseMetric({
        ...metric,
        durationMs: Math.round(metric.durationMs * 1000) / 1000,
      })
    } catch {
      // Observability must never break transcript reads.
    }
  }

  /**
   * Apply the per-file throttle to a metric about to be written to the
   * diagnostics log, returning null when this read should not be reported.
   *
   * The read path is polled every few seconds per active session, and a line
   * per poll made the log its own load — one busy session produced ~1.7k lines
   * in a day. Reads that are slow, or that degraded to a tail window, always
   * get through; suppressed reads are counted and folded into the next event so
   * the volume stays visible rather than silently vanishing.
   *
   * Applied at the diagnostics sink rather than at `emitJsonlParseMetric`, so
   * an injected recorder still observes every read.
   */
  private throttleJsonlMetric(metric: JsonlParseMetric): JsonlParseMetric | null {
    const suppressed = this.jsonlMetricSuppressed.get(metric.fileName) ?? 0
    const notable = metric.mode === 'tail' || metric.durationMs >= this.jsonlMetricSlowMs
    if (!notable && this.jsonlMetricMinIntervalMs > 0) {
      const now = this.now()
      const last = this.jsonlMetricLastAt.get(metric.fileName)
      if (last !== undefined && now - last < this.jsonlMetricMinIntervalMs) {
        this.jsonlMetricSuppressed.set(metric.fileName, suppressed + 1)
        return null
      }
    }
    this.jsonlMetricLastAt.set(metric.fileName, this.now())
    this.jsonlMetricSuppressed.set(metric.fileName, 0)
    // Bound map growth the same way the oversized-warn throttle does.
    if (this.jsonlMetricLastAt.size > 200) {
      const oldest = this.jsonlMetricLastAt.keys().next().value
      if (oldest !== undefined) {
        this.jsonlMetricLastAt.delete(oldest)
        this.jsonlMetricSuppressed.delete(oldest)
      }
    }
    return suppressed > 0 ? { ...metric, suppressedReads: suppressed } : metric
  }

  private async readAndParseJsonl(
    filePath: string,
    stat: { mtimeMs: number; size: number },
  ): Promise<{ entries: RawEntry[]; exists: boolean; parseComplete: boolean }> {
    const started = performance.now()
    const fileName = path.basename(filePath)

    if (stat.size > this.maxFullJsonlReadBytes) {
      if (this.shouldWarnOversized(filePath)) {
        console.warn(
          `[SessionService] oversized transcript ${filePath} (${stat.size} bytes); parsing last ${this.maxFullJsonlReadBytes} bytes only`,
        )
      }
      const entries = await this.readJsonlTail(filePath, this.maxFullJsonlReadBytes)
      this.invalidateReadCache(filePath)
      this.emitJsonlParseMetric({
        cacheHit: false,
        mode: 'tail',
        fileBytes: stat.size,
        readBytes: Math.min(stat.size, this.maxFullJsonlReadBytes),
        entryCount: entries.length,
        durationMs: performance.now() - started,
        cachedAfterRead: false,
        fileName,
      })
      // Tail window is intentionally incomplete evidence for rewind/history.
      return { entries, exists: true, parseComplete: false }
    }

    let content: string
    try {
      content = await fs.readFile(filePath, 'utf-8')
    } catch (err: unknown) {
      if (isENOENT(err)) {
        this.invalidateReadCache(filePath)
        return { entries: [], exists: false, parseComplete: false }
      }
      throw err
    }

    const { entries, parseComplete, consumed, resumableEntries } = this.parseJsonlContent(content)
    // Any file that reaches here was fully read (the >maxFullJsonlReadBytes
    // tail path returned earlier and is the only non-cacheable case), so it is
    // always cacheable. The readCacheMaxTotalBytes budget + LRU eviction in
    // storeReadCache bounds memory. A per-file cap here used to exclude exactly
    // the largest, most-frequently-polled active transcripts from the cache,
    // forcing a full re-parse on every sidebar refresh / workbench poll.
    const cachedAfterRead = true
    // `consumed`, not `stat.size`: the read happens after the stat, so an
    // actively-appended transcript usually has entries past `stat.size`. The
    // append resume anchors on this offset, so it has to describe the bytes
    // that were actually parsed.
    this.storeReadCache(
      filePath,
      stat.mtimeMs,
      stat.size,
      entries,
      parseComplete,
      consumed,
      resumableEntries,
    )
    this.emitJsonlParseMetric({
      cacheHit: false,
      mode: 'full',
      fileBytes: stat.size,
      readBytes: stat.size,
      entryCount: entries.length,
      durationMs: performance.now() - started,
      cachedAfterRead,
      fileName,
    })
    return { entries, exists: true, parseComplete }
  }

  private parseJsonlContent(content: string): {
    entries: RawEntry[]
    parseComplete: boolean
    /** Byte offset just past the last complete line. */
    consumed: number
    /** How many leading `entries` lie within `consumed`. */
    resumableEntries: number
  } {
    const parts = content.split('\n')
    // Without a terminating newline the final part is a record still being
    // written: parsed, but not part of the resumable prefix.
    const completeLines = content.endsWith('\n') ? parts.length : parts.length - 1
    const entries: RawEntry[] = []
    let parseComplete = true
    let resumableEntries = 0
    for (let i = 0; i < parts.length; i += 1) {
      const trimmed = parts[i]!.trim()
      if (trimmed) {
        try {
          entries.push(JSON.parse(trimmed) as RawEntry)
        } catch {
          parseComplete = false
        }
      }
      if (i < completeLines) resumableEntries = entries.length
    }
    // A record with no terminating newline is still parsed (callers want the
    // partial line's content), but it is not part of the resumable prefix: the
    // writer may still be appending to it. Byte length, not string length —
    // transcripts are usually CJK.
    const lastNewline = content.lastIndexOf('\n')
    const consumed = lastNewline < 0
      ? 0
      : Buffer.byteLength(content, 'utf8') - Buffer.byteLength(content.slice(lastNewline + 1), 'utf8')
    return { entries, parseComplete, consumed, resumableEntries }
  }

  private async readJsonlFile(filePath: string): Promise<RawEntry[]> {
    return (await this.readJsonlFileWithDiagnostics(filePath)).entries
  }

  /** Read last maxBytes; drop the first partial line if the window starts mid-record. */
  private async readJsonlTail(
    filePath: string,
    maxBytes: number,
  ): Promise<RawEntry[]> {
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined
    try {
      handle = await fs.open(filePath, 'r')
      const { size } = await handle.stat()
      if (size <= 0) return []
      const readSize = Math.min(size, maxBytes)
      const start = size - readSize
      const buffer = Buffer.alloc(readSize)
      await handle.read(buffer, 0, readSize, start)
      let text = buffer.toString('utf-8')
      if (start > 0) {
        const firstNewline = text.indexOf('\n')
        if (firstNewline === -1) return []
        text = text.slice(firstNewline + 1)
      }
      return this.parseJsonlContent(text).entries
    } catch (err: unknown) {
      if (isENOENT(err)) {
        return []
      }
      throw err
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  private async readTargetedJsonlEntries(
    found: { filePath: string; projectDir: string },
    entryTypes: string[],
  ): Promise<RawEntry[] | null> {
    if (
      this.getUsableIndexMode() !== 'on' ||
      !this.localIndexGateway.getSessionEntryLocators
    ) {
      return null
    }

    const mutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    try {
      // A missing page (source not indexed yet) or an unverifiable/over-budget
      // read concerns this transcript only: fall back to reading it, without
      // cooling down index reads for every other session. Read failures are
      // reported by the gateway itself and still reach the catch below.
      const page = this.localIndexGateway.getSessionEntryLocators(
        found.filePath,
        entryTypes,
      )
      if (!page) return null
      const result = await this.targetedEntryReader({
        transcriptPath: found.filePath,
        projectsRoot: this.getProjectsDir(),
        expectedProjectDir: found.projectDir,
        page,
      })
      if (!result) return null
      if (
        mutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch ||
        !this.indexStatusRemainsUsable()
      ) {
        return null
      }
      return result.entries as RawEntry[]
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  /**
   * Resolve physical JSONL line numbers through verified byte locators.
   * Returns null whenever the index cannot prove an exact, current mapping so
   * callers can preserve their canonical-file behavior.
   */
  async readSessionEntriesAtLines(
    filePath: string,
    lineNumbers: Set<number>,
    entryTypes: string[],
  ): Promise<SessionEntriesAtLinesResult | null> {
    if (
      this.getUsableIndexMode() !== 'on' ||
      !this.localIndexGateway.getSessionEntryLocators
    ) return null

    const projectDir = path.basename(path.dirname(filePath))
    const mutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    try {
      // Fetch all scalar locators so a ripgrep hit on a non-message entry is
      // distinguishable from an uncovered partial/stale physical line.
      const page = this.localIndexGateway.getSessionEntryLocators(filePath)
      if (!page) return null
      const byLine = new Map(page.entries.map(locator => [locator.jsonlLine, locator]))
      if ([...lineNumbers].some(lineNumber => !byLine.has(lineNumber))) return null

      const allowedTypes = new Set(entryTypes)
      const selected = [...lineNumbers]
        .sort((a, b) => a - b)
        .map(lineNumber => byLine.get(lineNumber)!)
        .filter(locator => allowedTypes.has(locator.entryType))
      const result = await this.targetedEntryReader({
        transcriptPath: filePath,
        projectsRoot: this.getProjectsDir(),
        expectedProjectDir: projectDir,
        page: { source: page.source, entries: selected },
      })
      if (
        !result ||
        mutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch ||
        !this.indexStatusRemainsUsable()
      ) return null

      return {
        entries: result.entries.map((entry, index) => ({
          entry,
          lineNumber: selected[index]!.jsonlLine,
        })),
        bytesRead: result.bytesRead,
        rangesRead: result.rangesRead,
      }
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  private async streamJsonlFile(
    filePath: string,
    onEntry: (entry: RawEntry) => void,
  ): Promise<void> {
    // Whole-file read: a last line with no trailing newline is still a record.
    await this.streamJsonlFileFrom(filePath, 0, onEntry, true)
  }

  /**
   * Stream JSONL records starting at a byte offset.
   *
   * Returns `consumed`, the offset just past the last complete (newline
   * terminated) line. Transcripts are append-only, so a caller that remembers
   * this offset can resume and see only new records instead of re-parsing the
   * whole file. That matters on multi-hundred-MB transcripts, where a full
   * re-parse costs seconds and is triggered per message by inspection/sidebar
   * refreshes.
   *
   * With `includeTrailingPartial`, a final line lacking a newline is still
   * parsed — but it is excluded from both `consumed` and `completeEntries`,
   * because a resuming caller must re-read it once it is complete and so must
   * not fold it into a cached aggregate.
   */
  private async streamJsonlFileFrom(
    filePath: string,
    startOffset: number,
    onEntry: (entry: RawEntry) => void,
    includeTrailingPartial = false,
    onMalformedLine?: () => void,
  ): Promise<{ consumed: number; completeEntries: number }> {
    let consumed = startOffset
    let completeEntries = 0
    const stream = createReadStream(filePath, { start: startOffset })
    // Buffer-based splitting: a multi-byte character can straddle a chunk
    // boundary, so decoding each chunk to a string independently would corrupt
    // it. CJK transcripts are the common case here.
    let pending: Buffer[] = []
    let pendingLength = 0

    const handleLine = (line: Buffer, completeLine: boolean): void => {
      const trimmed = line.toString('utf8').trim()
      if (!trimmed) return
      // Only a JSON parse failure is a malformed line. `onEntry` may throw a real error
      // (an oversized-record budget, for one) and swallowing it would report a partial
      // fold as authoritative.
      let entry: RawEntry
      try {
        entry = JSON.parse(trimmed) as RawEntry
      } catch {
        // A malformed *complete* line is a real gap in the transcript. A
        // trailing partial is not: it is a record still being written, and the
        // full-read path does not treat it as malformed either.
        if (completeLine) onMalformedLine?.()
        return
      }
      onEntry(entry)
      if (completeLine) completeEntries += 1
    }

    try {
      for await (const chunk of stream) {
        let buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        let newlineIndex = buffer.indexOf(0x0a)
        while (newlineIndex !== -1) {
          const segment = buffer.subarray(0, newlineIndex)
          let line: Buffer
          if (pendingLength > 0) {
            pending.push(segment)
            line = Buffer.concat(pending, pendingLength + segment.length)
            pending = []
            pendingLength = 0
          } else {
            line = segment
          }
          consumed += line.length + 1
          handleLine(line, true)
          buffer = buffer.subarray(newlineIndex + 1)
          newlineIndex = buffer.indexOf(0x0a)
        }
        if (buffer.length > 0) {
          pending.push(buffer)
          pendingLength += buffer.length
        }
      }

      // A file whose final record has no trailing newline. It is parsed but not
      // counted as consumed: the writer may still be appending to this line, so
      // a resuming caller has to re-read it once it is terminated.
      if (includeTrailingPartial && pendingLength > 0) {
        const line = pending.length === 1
          ? pending[0]!
          : Buffer.concat(pending, pendingLength)
        handleLine(line, false)
      }
    } catch (err: unknown) {
      if (!isENOENT(err)) {
        throw err
      }
    } finally {
      stream.destroy()
    }

    return { consumed, completeEntries }
  }

  /**
   * Fold a transcript into its session-list summary, resuming from the last
   * scan when the file has only grown.
   *
   * `reduceTranscript` resumes only from the exact projection object it
   * produced (it keeps reducer state in a WeakMap keyed by that object), so the
   * cache holds the projection itself rather than a serialized copy.
   */
  private async scanSessionListSummary(
    filePath: string,
    projectDir: string,
    stat: { birthtime: Date; mtime: Date; mtimeMs: number; size: number },
  ): Promise<SessionListSummary> {
    const fallbackModifiedAt = stat.mtime.toISOString()
    const seed = this.takeSessionSummaryFoldSeed(filePath, stat)
    let projection: TranscriptProjection = seed?.projection ?? {
      summary: {
        title: 'Untitled Session',
        createdAt: stat.birthtime.toISOString(),
        modifiedAt: fallbackModifiedAt,
        messageCount: 0,
        workDir: this.desanitizePath(projectDir),
      },
      indexedBytes: 0,
      pendingTailBytes: 0,
      malformedLineCount: 0,
    }
    const startOffset = seed?.projection.indexedBytes ?? 0
    const stream = createReadStream(filePath, { start: startOffset })
    let lineSegments: Buffer[] = []
    let lineSegmentsLength = 0
    let lineByteStart = startOffset
    let bytesRead = startOffset
    let chunks: TranscriptChunk[] = []

    const flushChunks = () => {
      if (chunks.length === 0) return
      projection = reduceTranscript(chunks, projection)
      chunks = []
    }

    try {
      for await (const data of stream) {
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
        const bufferStart = bytesRead
        bytesRead += buffer.length
        let segmentStart = 0

        while (segmentStart < buffer.length) {
          const newlineIndex = buffer.indexOf(0x0a, segmentStart)
          if (newlineIndex === -1) {
            if (lineSegments.length === 0) {
              lineByteStart = bufferStart + segmentStart
            }
            const segment = buffer.subarray(segmentStart)
            lineSegments.push(segment)
            lineSegmentsLength += segment.length
            break
          }

          const finalSegment = buffer.subarray(segmentStart, newlineIndex + 1)
          let line: Buffer
          if (lineSegments.length === 0) {
            line = finalSegment
          } else {
            lineSegments.push(finalSegment)
            lineSegmentsLength += finalSegment.length
            line = Buffer.concat(lineSegments, lineSegmentsLength)
          }
          chunks.push({
            text: line.toString('utf8'),
            byteStart: lineByteStart,
            completeLine: true,
          })
          if (chunks.length >= 256) flushChunks()

          lineSegments = []
          lineSegmentsLength = 0
          segmentStart = newlineIndex + 1
          lineByteStart = bufferStart + segmentStart
        }
      }

      flushChunks()
      // Only complete lines are resumable: the writer may still be appending to
      // a trailing partial, so it is folded in after the seed is stored.
      this.storeSessionSummaryFoldSeed(filePath, stat, projection, fallbackModifiedAt)
      if (lineSegmentsLength > 0) {
        const pending = lineSegments.length === 1
          ? lineSegments[0]!
          : Buffer.concat(lineSegments, lineSegmentsLength)
        projection = reduceTranscript([{
          text: pending.toString('utf8'),
          byteStart: lineByteStart,
          completeLine: false,
        }], projection)
      }
    } finally {
      stream.destroy()
    }

    const summary = projection.summary
    // A transcript with no parseable timestamps falls back to the stat mtime the
    // reducer was seeded with. On a resume that seed is the *first* scan's
    // mtime, so refresh it or the sidebar would sort on a stale value.
    return seed && summary.modifiedAt === seed.fallbackModifiedAt
      ? { ...summary, modifiedAt: fallbackModifiedAt }
      : summary
  }

  /**
   * Cached projection to resume a session-list summary scan from, if the file
   * has only been appended to since it was produced.
   *
   * Returns undefined on a shrink or an mtime that moved backwards — both mean
   * the transcript was rewritten, so the append-only assumption is broken and
   * the cached fold is wrong.
   */
  private takeSessionSummaryFoldSeed(
    filePath: string,
    stat: { size: number; mtimeMs: number },
  ): {
    projection: TranscriptProjection
    fallbackModifiedAt: string
  } | undefined {
    const cached = this.sessionSummaryFoldCache.get(filePath)
    if (!cached) return undefined
    // Drop the entry either way: on a resume the fresh projection replaces it,
    // and on a rewrite it is worthless.
    this.sessionSummaryFoldCache.delete(filePath)
    if (stat.size < cached.projection.indexedBytes) return undefined
    if (stat.mtimeMs < cached.mtimeMs) return undefined
    return cached
  }

  private storeSessionSummaryFoldSeed(
    filePath: string,
    stat: { size: number; mtimeMs: number },
    projection: TranscriptProjection,
    fallbackModifiedAt: string,
  ): void {
    this.sessionSummaryFoldCache.delete(filePath)
    this.sessionSummaryFoldCache.set(filePath, {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      projection,
      fallbackModifiedAt,
    })
    while (this.sessionSummaryFoldCache.size > this.sessionSummaryFoldCacheMaxEntries) {
      const oldest = this.sessionSummaryFoldCache.keys().next().value
      if (oldest === undefined) break
      this.sessionSummaryFoldCache.delete(oldest)
    }
  }

  private async getMetadataProjection(filePath: string, projectDir: string): Promise<SessionMetadataProjection> {
    const stat = await fs.stat(filePath, { bigint: true })
    const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
    const key = `${this.getConfigDir()}\0${filePath}`
    const cached = this.metadataProjectionCache.get(key)
    if (cached?.signature === signature) {
      this.metadataProjectionCache.delete(key)
      this.metadataProjectionCache.set(key, cached)
      return cached
    }
    const requestKey = `${key}\0${signature}`
    const pending = this.metadataProjectionRequests.get(requestKey)
    if (pending) return pending
    const request = withHistoryReadBudget(undefined, async () => {
      const makeState = () => ({
        additionalDirectories: undefined as string[] | undefined,
        workDir: undefined as string | undefined, cwd: undefined as string | undefined,
        repository: undefined as PreparedSessionWorkspace['repository'] | undefined,
        worktreeSession: undefined as PersistedWorktreeSession | null | undefined,
        agentProfile: 'standard' as 'standard' | 'lean',
        permissionMode: undefined as string | undefined,
        prePlanPermissionMode: undefined as string | undefined,
        runtimeProviderId: undefined as string | null | undefined,
        runtimeModelId: undefined as string | undefined, effortLevel: undefined as string | undefined,
        providerTransition: undefined as SessionProviderTransition | undefined,
        thinkingEnabled: undefined as boolean | undefined,
        openAIFastMode: undefined as boolean | undefined,
        nativeSessionId: undefined as string | undefined,
        antigravityForkSeedPending: undefined as boolean | undefined,
        customTitle: null as string | null, nonemptyCustomTitle: null as string | null,
        goalTitle: null as string | null, aiTitle: null as string | null, firstUserTitle: null as string | null,
        createdAt: null as string | null, modifiedAt: null as string | null,
        count: 0, launchCount: 0, isTeamWorker: false,
      })
      const launch = makeState()
      const summary = makeState()
      const transcriptMetadata: TranscriptMetadataSnapshot = {}
      const apply = (state: ReturnType<typeof makeState>, entry: RawEntry) => {
        if (!state.createdAt && entry.timestamp) state.createdAt = entry.timestamp
        if ((entry.type === 'user' || entry.type === 'assistant') && resolveEntryMessageRole(entry)) {
          state.count++
          if (!entry.isMeta) state.modifiedAt = this.latestTimestamp(state.modifiedAt, entry.timestamp)
        }
        state.launchCount += this.countTranscriptMessages([entry])
        if (typeof entry.cwd === 'string' && entry.cwd.trim()) state.cwd = normalizeDriveRootPathForPlatform(entry.cwd)
        const record = entry as Record<string, unknown>
        if (record.entrypoint === 'claude-desktop-team-worker') state.isTeamWorker = true
        if (entry.type === 'session-meta') {
          if (record.additionalDirectories !== undefined) state.additionalDirectories = normalizeAdditionalDirectories(record.additionalDirectories)
          if (entry.agentProfile === 'standard' || entry.agentProfile === 'lean') state.agentProfile = entry.agentProfile
          if (typeof record.workDir === 'string') state.workDir = normalizeDriveRootPathForPlatform(record.workDir)
          state.permissionMode = this.resolvePermissionModeFromEntries([entry]) ?? state.permissionMode
          // Fork §F: persist the pre-plan permission mode across reloads. The
          // upstream #1851 mid-turn switch writes it into session-meta, but the
          // projection below never read it back out, so a resume lost the mode.
          // Distinguish "field absent" (keep the previous value) from "explicit
          // null" (clear it) — `?? oldValue` alone would never clear.
          if (record.prePlanPermissionMode !== undefined) {
            state.prePlanPermissionMode = this.resolvePrePlanPermissionModeFromEntries([entry])
          }
          if (record.runtimeProviderId === null || typeof record.runtimeProviderId === 'string') state.runtimeProviderId = record.runtimeProviderId as string | null
          if (typeof record.runtimeModelId === 'string') state.runtimeModelId = record.runtimeModelId
          // Provider-transition provenance: createProviderTransitionSession
          // writes it so a retried request can prove it is the same one. The
          // projection must read it back or every retry looks like a conflict.
          if (
            record.providerTransition &&
            typeof record.providerTransition === 'object'
          ) {
            const transition = record.providerTransition as Record<string, unknown>
            if (
              typeof transition.sourceSessionId === 'string' &&
              typeof transition.selectionHash === 'string'
            ) {
              state.providerTransition = {
                sourceSessionId: transition.sourceSessionId,
                selectionHash: transition.selectionHash,
              }
            }
          }
          state.effortLevel = resolveSessionEffortLevel(record, state.effortLevel)
          if (typeof record.thinkingEnabled === 'boolean') state.thinkingEnabled = record.thinkingEnabled
          if (typeof record.openAIFastMode === 'boolean') state.openAIFastMode = record.openAIFastMode
          // 兼容旧字段 antigravitySessionId 与当前 nativeSessionId，不重写旧记录。
          const rawNativeId = typeof record.nativeSessionId === 'string'
            ? record.nativeSessionId
            : typeof record.antigravitySessionId === 'string'
              ? record.antigravitySessionId
              : undefined
          if (rawNativeId && rawNativeId.length <= 512) {
            state.nativeSessionId = rawNativeId
          }
          if (typeof record.antigravityForkSeedPending === 'boolean') {
            state.antigravityForkSeedPending = record.antigravityForkSeedPending
          }
        }
        state.repository = this.resolveRepositoryFromEntries([entry]) ?? state.repository
        const worktree = this.resolveWorktreeSessionFromEntries([entry])
        if (worktree !== undefined) state.worktreeSession = worktree
        if (entry.type === 'custom-title') {
          if (typeof entry.customTitle === 'string') state.customTitle = entry.customTitle
          if (typeof entry.customTitle === 'string' && entry.customTitle.trim()) state.nonemptyCustomTitle = entry.customTitle
        }
        state.goalTitle ??= extractGoalCreationTitle(entry)
        if (entry.type === 'ai-title' && entry.aiTitle) state.aiTitle = cleanSessionTitleSource(String(entry.aiTitle)) || state.aiTitle
        if (!state.firstUserTitle && entry.type === 'user' && !entry.isMeta && resolveEntryMessageRole(entry) === 'user') state.firstUserTitle = extractTranscriptUserTitle(entry.message?.content)
        // Metadata has a separate fixed bound even when a file contains only
        // a handful of maliciously large scalar values or repository fields.
        if (Buffer.byteLength(JSON.stringify(state)) > 128 * 1024) throw new ApiError(413, 'Session metadata exceeds its resource budget', 'SESSION_METADATA_TOO_LARGE')
      }
      const scan = await streamSessionMetadata(filePath, (entry, completeLine) => {
        const record = entry as RawEntry
        apply(launch, record)
        if (completeLine) apply(summary, record)
        const model = record.message?.model
        if (typeof model === 'string' && model.length <= 512) transcriptMetadata.model = model
        if (typeof record.version === 'string' && record.version.length <= 512) transcriptMetadata.version = record.version
      })
      const shared = (state: typeof summary) => ({
        ...(state.additionalDirectories !== undefined ? { additionalDirectories: state.additionalDirectories } : {}),
        agentProfile: state.agentProfile,
        ...(state.permissionMode ? { permissionMode: state.permissionMode } : {}),
        ...(state.prePlanPermissionMode ? { prePlanPermissionMode: state.prePlanPermissionMode } : {}),
        ...(state.runtimeProviderId !== undefined ? { runtimeProviderId: state.runtimeProviderId } : {}),
        ...(state.runtimeModelId ? { runtimeModelId: state.runtimeModelId } : {}),
        ...(state.effortLevel ? { effortLevel: state.effortLevel } : {}),
        ...(state.providerTransition ? { providerTransition: state.providerTransition } : {}),
        ...(state.thinkingEnabled !== undefined ? { thinkingEnabled: state.thinkingEnabled } : {}),
        ...(state.openAIFastMode !== undefined ? { openAIFastMode: state.openAIFastMode } : {}),
        ...(state.repository ? { repository: state.repository } : {}),
        ...(state.worktreeSession !== undefined ? { worktreeSession: state.worktreeSession } : {}),
      })
      const result = {
        summary: {
          title: summary.customTitle || summary.goalTitle || summary.aiTitle || summary.firstUserTitle || 'Untitled Session',
          createdAt: summary.createdAt ?? stat.birthtime.toISOString(),
          modifiedAt: summary.modifiedAt ?? stat.mtime.toISOString(),
          messageCount: summary.count,
          ...(summary.isTeamWorker ? { isTeamWorker: true } : {}),
          workDir: summary.workDir || summary.cwd || this.desanitizePath(projectDir),
          ...shared(summary),
        },
        launchInfo: {
          filePath, projectDir,
          workDir: (launch.workDir !== undefined ? launch.workDir : launch.cwd ?? this.desanitizePath(projectDir)) || process.cwd(),
          customTitle: launch.customTitle,
          transcriptMessageCount: launch.launchCount,
          ...shared(launch),
          ...(launch.nativeSessionId ? { nativeSessionId: launch.nativeSessionId } : {}),
          ...(launch.antigravityForkSeedPending ? { antigravityForkSeedPending: true } : {}),
        },
        customTitle: launch.nonemptyCustomTitle,
        goalTitle: summary.goalTitle,
        aiTitle: summary.aiTitle,
        transcriptMetadata: { ...transcriptMetadata, cwd: launch.cwd },
      }
      this.metadataProjectionCache.delete(key)
      this.metadataProjectionCache.set(key, { signature: scan.sourceVersion, ...result })
      while (this.metadataProjectionCache.size > 32) this.metadataProjectionCache.delete(this.metadataProjectionCache.keys().next().value!)
      return result
    }, 'metadata')
    this.metadataProjectionRequests.set(requestKey, request)
    try { return await request } finally { this.metadataProjectionRequests.delete(requestKey) }
  }

  /**
   * Resolve a session's display title + lightweight metadata from its JSONL file.
   *
   * Reuses the same title precedence as the session list (custom-title > goal >
   * ai-title > first user message), so global session search shows real titles
   * instead of the raw UUID file name.
   */
  async getSessionTitleAndMeta(filePath: string): Promise<{
    title: string
    modifiedAt: string
    workDir: string | null
    projectPath: string
  }> {
    const stat = await fs.stat(filePath)
    const projectPath = path.basename(path.dirname(filePath))
    // Go through the shared summary cache rather than scanning directly: trace polling
    // and session summaries ask for the same file, and an uncached scan makes each
    // caller re-read a transcript the others just parsed.
    const scope = this.getConfigDir()
    this.prepareSessionListCaches(scope)
    const summary = await this.getCachedSessionListSummary(filePath, projectPath, stat, scope)
    return {
      title: summary.title,
      modifiedAt: summary.modifiedAt,
      workDir: summary.workDir ?? null,
      projectPath,
    }
  }

  async getIndexedSessionSearchMetadata(
    filePaths: string[],
  ): Promise<Map<string, IndexedSessionSearchMetadata> | null> {
    if (this.getUsableIndexMode() !== 'on') return null
    const wanted = new Set(filePaths.map(filePath => path.resolve(filePath)))
    const projects = new Set(filePaths.map(filePath => path.basename(path.dirname(filePath))))
    const mutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    const result = new Map<string, IndexedSessionSearchMetadata>()
    try {
      for (const project of projects) {
        const page = this.localIndexGateway.listSessions({
          project,
          limit: 2_147_483_647,
          offset: 0,
        })
        for (const session of page.sessions) {
          const transcriptPath = path.resolve(session.transcriptPath)
          if (!wanted.has(transcriptPath)) continue
          result.set(transcriptPath, {
            title: session.title,
            modifiedAt: session.modifiedAt,
            workDir: session.workDir,
            projectPath: session.projectPath,
          })
        }
      }
      if (
        mutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch ||
        !this.indexStatusRemainsUsable()
      ) return null
      return result
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  /**
   * Return a complete, filterable session path set for search phase A.
   * Null means the index cannot currently prove completeness, so callers must
   * preserve canonical filesystem scanning.
   */
  async getIndexedSessionSearchCandidates(filters: {
    project?: string
    modifiedAfter?: string
    modifiedBefore?: string
  }): Promise<Map<string, IndexedSessionSearchMetadata> | null> {
    // A date-only canonical search recursively includes nested subagent JSONL
    // files, which are not rows in the main-session table. Project-filtered
    // search already excludes those paths by parent directory, so only that
    // shape can be narrowed without changing historical results.
    if (
      !filters.project ||
      filters.project === '.' ||
      filters.project === '..' ||
      filters.project.includes('/') ||
      filters.project.includes('\\') ||
      path.basename(filters.project) !== filters.project
    ) return null
    if (this.getUsableIndexMode() !== 'on') return null
    const mutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    try {
      const statusBefore = this.localIndexGateway.getPublicStatus()
      if (
        statusBefore.state !== 'ready' ||
        statusBefore.degradedSources !== 0 ||
        statusBefore.discovered !== statusBefore.indexed
      ) return null

      const modifiedAfterMs = filters.modifiedAfter
        ? Date.parse(filters.modifiedAfter)
        : Number.NEGATIVE_INFINITY
      const modifiedBeforeMs = filters.modifiedBefore
        ? Date.parse(filters.modifiedBefore)
        : Number.POSITIVE_INFINITY
      if (Number.isNaN(modifiedAfterMs) || Number.isNaN(modifiedBeforeMs)) {
        return new Map()
      }

      const findCandidates = this.localIndexGateway.findSearchCandidates
      if (!findCandidates) return null
      const allCandidates = findCandidates.call(this.localIndexGateway, {
        project: filters.project,
      })
      if (!allCandidates) return null
      const candidates = Number.isFinite(modifiedAfterMs) || Number.isFinite(modifiedBeforeMs)
        ? findCandidates.call(this.localIndexGateway, {
            project: filters.project,
            ...(Number.isFinite(modifiedAfterMs) ? { modifiedAfterMs } : {}),
            ...(Number.isFinite(modifiedBeforeMs) ? { modifiedBeforeMs } : {}),
          })
        : allCandidates
      if (!candidates) return null

      const projectsRoot = path.resolve(this.getProjectsDir())
      const projectRoot = path.resolve(projectsRoot, filters.project)
      const projectRelative = path.relative(projectsRoot, projectRoot)
      if (
        projectRelative !== filters.project ||
        projectRelative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(projectRelative)
      ) return null

      const directoryBefore = await fs.stat(projectRoot)
      if (!directoryBefore.isDirectory()) return null
      const directoryEntries = await fs.readdir(projectRoot, { withFileTypes: true })
      const canonicalPaths = new Set(directoryEntries
        .filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
        .map(entry => path.resolve(projectRoot, entry.name)))

      const validateCandidates = (
        values: IndexedSessionSearchCandidate[],
      ): Map<string, IndexedSessionSearchMetadata> | null => {
        const validated = new Map<string, IndexedSessionSearchMetadata>()
        for (const session of values) {
          const transcriptPath = path.resolve(session.transcriptPath)
          const expectedPath = path.resolve(
            projectsRoot,
            session.projectPath,
            `${session.id}.jsonl`,
          )
          if (
            !session.projectPath ||
            path.basename(session.projectPath) !== session.projectPath ||
            transcriptPath !== expectedPath ||
            session.projectPath !== filters.project ||
            !Number.isFinite(Date.parse(session.modifiedAt))
          ) return null
          validated.set(transcriptPath, {
            title: session.title,
            modifiedAt: session.modifiedAt,
            workDir: session.workDir,
            projectPath: session.projectPath,
          })
        }
        return validated
      }

      const allValidated = validateCandidates(allCandidates)
      const result = validateCandidates(candidates)
      if (!allValidated || !result) return null
      if (
        canonicalPaths.size !== allValidated.size ||
        [...canonicalPaths].some(transcriptPath => !allValidated.has(transcriptPath))
      ) return null

      const currentFilteredPaths = new Set<string>()
      for (const [transcriptPath, metadata] of allValidated) {
        const snapshot = await fs.stat(transcriptPath)
        if (!snapshot.isFile()) return null
        const sourceSnapshot = {
          dev: snapshot.dev,
          ino: snapshot.ino,
          size: snapshot.size,
          mtimeMs: snapshot.mtimeMs,
          ctimeMs: snapshot.ctimeMs,
        }
        metadata.sourceSnapshot = sourceSnapshot
        const selectedMetadata = result.get(transcriptPath)
        if (selectedMetadata) selectedMetadata.sourceSnapshot = sourceSnapshot
        if (Number.isFinite(modifiedAfterMs) || Number.isFinite(modifiedBeforeMs)) {
          if (
            snapshot.mtimeMs >= modifiedAfterMs &&
            snapshot.mtimeMs <= modifiedBeforeMs
          ) currentFilteredPaths.add(transcriptPath)
        }
      }
      if (Number.isFinite(modifiedAfterMs) || Number.isFinite(modifiedBeforeMs)) {
        if (
          currentFilteredPaths.size !== result.size ||
          [...currentFilteredPaths].some(transcriptPath => !result.has(transcriptPath))
        ) return null
      }

      const directoryAfter = await fs.stat(projectRoot)
      if (
        directoryBefore.dev !== directoryAfter.dev ||
        directoryBefore.ino !== directoryAfter.ino ||
        directoryBefore.size !== directoryAfter.size ||
        directoryBefore.mtimeMs !== directoryAfter.mtimeMs ||
        directoryBefore.ctimeMs !== directoryAfter.ctimeMs
      ) return null

      const statusAfter = this.localIndexGateway.getPublicStatus()
      if (
        mutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch ||
        statusAfter.state !== 'ready' ||
        statusAfter.degradedSources !== 0 ||
        statusAfter.discovered !== statusAfter.indexed ||
        statusAfter.indexed !== statusBefore.indexed ||
        statusAfter.lastUpdatedAt !== statusBefore.lastUpdatedAt
      ) return null
      return result
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  private async appendJsonlEntry(
    filePath: string,
    entry: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!this.shouldPersistSession()) return
    const line = JSON.stringify(entry) + '\n'
    // A delayed title/notification must not recreate a transcript removed by
    // retention cleanup after lookup. Metadata relocation opts into creation.
    let handle: fs.FileHandle
    try {
      handle = await fs.open(filePath, constants.O_WRONLY | constants.O_APPEND |
        (entry.type === 'session-meta' ? constants.O_CREAT : 0))
    } catch (error) {
      if (isENOENT(error)) return
      throw error
    }
    try {
      if (!this.shouldPersistSession()) return
      await handle.writeFile(line, { encoding: 'utf-8', signal })
    } finally {
      await handle.close()
    }
    this.invalidateReadCache(filePath)
  }

  private resolveWorkDirFromEntries(
    entries: RawEntry[],
    fallbackProjectDir?: string,
  ): string | null {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]
      if (entry.type === 'session-meta' && typeof (entry as Record<string, unknown>).workDir === 'string') {
        return normalizeDriveRootPathForPlatform((entry as Record<string, unknown>).workDir as string)
      }
    }

    for (let i = entries.length - 1; i >= 0; i--) {
      const cwd = entries[i]?.cwd
      if (typeof cwd === 'string' && cwd.trim()) {
        return normalizeDriveRootPathForPlatform(cwd)
      }
    }

    return fallbackProjectDir ? this.desanitizePath(fallbackProjectDir) : null
  }

  private resolveRepositoryFromEntries(entries: RawEntry[]): PreparedSessionWorkspace['repository'] | undefined {
    for (let i = entries.length - 1; i >= 0; i--) {
      const repository = (entries[i] as Record<string, unknown>)?.repository
      if (repository && typeof repository === 'object') {
        return repository as PreparedSessionWorkspace['repository']
      }
    }
    return undefined
  }

  private resolvePermissionModeFromEntries(entries: RawEntry[]): string | undefined {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]
      if (entry?.type !== 'session-meta') continue
      const permissionMode = entry.permissionMode
      if (
        typeof permissionMode === 'string' &&
        VALID_SESSION_PERMISSION_MODES.has(permissionMode)
      ) {
        return permissionMode
      }
    }
    return undefined
  }

  private resolvePrePlanPermissionModeFromEntries(entries: RawEntry[]): string | undefined {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]
      if (entry?.type !== 'session-meta') continue
      const prePlanPermissionMode = entry.prePlanPermissionMode
      if (prePlanPermissionMode === null) return undefined
      if (
        typeof prePlanPermissionMode === 'string' &&
        VALID_SESSION_PERMISSION_MODES.has(prePlanPermissionMode) &&
        prePlanPermissionMode !== 'plan'
      ) {
        return prePlanPermissionMode
      }
    }
    return undefined
  }

  private resolveTranscriptModifiedAtFromEntries(entries: RawEntry[]): string | null {
    let modifiedAt: string | null = null
    for (const entry of entries) {
      if (
        !entry.isMeta &&
        (entry.type === 'user' || entry.type === 'assistant') &&
        resolveEntryMessageRole(entry)
      ) {
        modifiedAt = this.latestTimestamp(modifiedAt, entry.timestamp)
      }
    }
    return modifiedAt
  }

  private resolveRuntimeContextMetadataFromEntries(entries: RawEntry[]): ProviderContextWindowHint {
    let runtimeProviderId: string | null | undefined
    let runtimeModelId: string | undefined

    for (const entry of entries) {
      if (entry.type !== 'session-meta') continue
      const record = entry as Record<string, unknown>
      if (record.runtimeProviderId === null || typeof record.runtimeProviderId === 'string') {
        runtimeProviderId = record.runtimeProviderId as string | null
      }
      if (typeof record.runtimeModelId === 'string') {
        runtimeModelId = record.runtimeModelId
      }
    }

    return {
      ...(runtimeProviderId !== undefined ? { runtimeProviderId } : {}),
      ...(runtimeModelId ? { runtimeModelId } : {}),
    }
  }

  private applyRuntimeContextMetadata(
    hint: ProviderContextWindowHint,
    entry: RawEntry,
  ): ProviderContextWindowHint {
    if (entry.type !== 'session-meta') return hint

    const record = entry as Record<string, unknown>
    const nextHint: ProviderContextWindowHint = { ...hint }
    if (record.runtimeProviderId === null || typeof record.runtimeProviderId === 'string') {
      nextHint.runtimeProviderId = record.runtimeProviderId as string | null
    }
    if (typeof record.runtimeModelId === 'string') {
      nextHint.runtimeModelId = record.runtimeModelId
    }
    return nextHint
  }

  private resolveWorktreeSessionFromEntries(entries: RawEntry[]): PersistedWorktreeSession | null | undefined {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]
      if (entry?.type !== 'worktree-state') continue

      const worktreeSession = entry.worktreeSession
      if (worktreeSession === null) return null
      if (
        worktreeSession &&
        typeof worktreeSession === 'object' &&
        typeof worktreeSession.worktreePath === 'string' &&
        typeof worktreeSession.worktreeName === 'string'
      ) {
        return worktreeSession
      }
    }
    return undefined
  }

  private async resolveProjectRootFromEntries(
    entries: RawEntry[],
    workDir: string | null,
    fallbackProjectDir?: string,
  ): Promise<string | null> {
    const worktreeSession = this.resolveWorktreeSessionFromEntries(entries)
    const repository = this.resolveRepositoryFromEntries(entries)
    return this.resolveProjectRootFromSessionMetadata({
      worktreeSession,
      repository,
      workDir,
      fallbackProjectDir,
    })
  }

  private async resolveProjectRootFromSessionMetadata({
    worktreeSession,
    repository,
    workDir,
    fallbackProjectDir,
  }: {
    worktreeSession?: PersistedWorktreeSession | null
    repository?: PreparedSessionWorkspace['repository']
    workDir: string | null
    fallbackProjectDir?: string
  }): Promise<string | null> {
    const sourceDirectory = worktreeSession?.originalCwd || repository?.requestedWorkDir || workDir
    const identity = readProjectIdentity(this.getConfigDir())
    if (sourceDirectory && identity.roots.length > 0) {
      const nativeDirectory = await fs.realpath(sourceDirectory).catch(() => sourceDirectory)
      const explicitRoot = findExplicitProjectRoot(nativeDirectory, identity.roots)
      if (explicitRoot) {
        const sourceGitRoot = findCanonicalGitRootPreservingPathIdentity(nativeDirectory)
        if (!sourceGitRoot || findExplicitProjectRoot(explicitRoot, [sourceGitRoot])) return explicitRoot
      }
    }

    const candidate = worktreeSession?.originalCwd ||
      repository?.repoRoot ||
      workDir ||
      (fallbackProjectDir ? this.desanitizePath(fallbackProjectDir) : null)

    if (!candidate) return null

    const canonicalCandidate = await this.canonicalizeProjectPath(candidate)
    const marker = `${path.sep}.claude${path.sep}worktrees${path.sep}`
    const markerIndex = workDir ? canonicalCandidate.indexOf(marker) : -1
    if (markerIndex > 0) {
      const nestedMarkerIndex = canonicalCandidate.indexOf(marker, markerIndex + marker.length)
      if (nestedMarkerIndex > markerIndex) return canonicalCandidate.slice(0, markerIndex)
      // 保留显式命名的 Agent worktree；普通子目录身份由 explicitProjectRoots 决定。
      if (await this.candidateHasOwnProjectDir(canonicalCandidate)) return canonicalCandidate
    }
    const gitRoot = findCanonicalGitRoot(canonicalCandidate)
    if (gitRoot) return gitRoot
    if (markerIndex > 0) return canonicalCandidate.slice(0, markerIndex)

    return canonicalCandidate
  }

  private async candidateHasOwnProjectDir(candidatePath: string): Promise<boolean> {
    try {
      const sanitizedId = this.sanitizePath(candidatePath)
      if (!sanitizedId) return false
      const projectDir = path.join(this.getProjectsDir(), sanitizedId)
      const stat = await fs.stat(projectDir)
      return stat.isDirectory()
    } catch {
      return false
    }
  }

  private async canonicalizeProjectPath(projectPath: string): Promise<string> {
    try {
      return normalizeDriveRootPathForPlatform(await fs.realpath(projectPath)).normalize('NFC')
    } catch {
      return projectPath.normalize('NFC')
    }
  }

  private countTranscriptMessages(entries: RawEntry[]): number {
    return entries.filter((entry) =>
      !entry.isMeta &&
      !!resolveEntryMessageRole(entry) &&
      (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system')
    ).length
  }

  /** A real conversation, including a collaboration delivery persisted as isMeta. */
  private hasConversationTranscript(entries: RawEntry[]): boolean {
    return entries.some((entry) => {
      if (!resolveEntryMessageRole(entry)) return false
      if (entry.type !== 'user' && entry.type !== 'assistant' && entry.type !== 'system') return false
      if (!entry.isMeta) return true
      return entry.type === 'user' && parseSessionCollaborationEnvelope(entry.message?.content) !== null
    })
  }

  private async fileHasConversationTranscript(filePath: string): Promise<boolean> {
    // The first conversation record settles the answer. Scanning on would make
    // every session lookup cost a full parse of the transcript.
    const found = new AbortController()
    try {
      const scan = await withHistoryReadBudget(undefined, () => streamBoundedHistory(
        filePath,
        entry => {
          if (this.hasConversationTranscript([entry as RawEntry])) found.abort()
        },
        found.signal,
        { maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES },
      ), 'metadata')
      // An oversized record may be the only conversation turn. Prefer that
      // transcript over a newer metadata-only placeholder until it can be read.
      // A final line without a newline is reported after the last abort check.
      return found.signal.aborted || scan.oversizedRecords > 0
    } catch (error) {
      if (found.signal.aborted && error === found.signal.reason) return true
      throw error
    }
  }

  /** Content is only needed to choose between several files for one session. */
  private async rankSessionFileMatches<T extends { filePath: string; mtimeMs: number }>(
    matches: T[],
    onReadError: (error: unknown) => 'drop' | 'fail',
  ): Promise<T[] | null> {
    if (matches.length < 2) return matches
    const ranked: Array<T & { hasTranscript: boolean }> = []
    for (const match of matches) {
      try {
        ranked.push({ ...match, hasTranscript: await this.fileHasConversationTranscript(match.filePath) })
      } catch (error) {
        if (onReadError(error) === 'fail') return null
      }
    }
    return ranked.sort((a, b) => Number(b.hasTranscript) - Number(a.hasTranscript) || b.mtimeMs - a.mtimeMs || a.filePath.localeCompare(b.filePath))
  }

  // --------------------------------------------------------------------------
  // Entry → MessageEntry conversion
  // --------------------------------------------------------------------------

  private entryToMessage(
    entry: RawEntry,
    parentToolUseId?: string,
  ): MessageEntry | null {
    const msg = entry.message
    const role = resolveEntryMessageRole(entry)
    if (!msg || !role) return null

    // The CLI records an explicit interrupt as a synthetic user message.
    // Project it as a status so history retains the stop boundary without
    // displaying the model-facing sentinel as a user prompt.
    if (role === 'user' && this.isSyntheticUserInterruption(msg.content)) {
      return {
        id: entry.uuid || crypto.randomUUID(),
        type: 'system',
        content: { subtype: 'generation_stopped' },
        timestamp: entry.timestamp || new Date().toISOString(),
      }
    }

    // Determine our normalized type
    let type: MessageEntry['type']

    if (role === 'user') {
      // Check if the content is a tool_result array
      if (Array.isArray(msg.content)) {
        const hasToolResult = msg.content.some(
          (block: Record<string, unknown>) => block.type === 'tool_result'
        )
        if (hasToolResult) {
          type = 'tool_result'
        } else {
          type = 'user'
        }
      } else {
        type = 'user'
      }
    } else if (role === 'assistant') {
      // Check if the content contains tool_use blocks
      if (Array.isArray(msg.content)) {
        const hasToolUse = msg.content.some(
          (block: Record<string, unknown>) => block.type === 'tool_use'
        )
        type = hasToolUse ? 'tool_use' : 'assistant'
      } else {
        type = 'assistant'
      }
    } else {
      type = 'system'
    }

    const usage = isForkInheritedUsageRecord(entry)
      ? undefined
      : normalizeMessageUsage(msg.usage)
    const usageKey = usage
      ? usageRecordKey({
          version: entry.version,
          sessionId: entry.sessionId,
          requestId: entry.requestId,
          messageId: entry.message?.id,
        }) ?? undefined
      : undefined

    // A scheduled-task prompt has a human-facing display body. Keep collaboration
    // deliveries and reference context processing on the content selected above.
    const scheduledTask = type === 'user' ? readScheduledTaskMetadata(entry.scheduledTask) : undefined
    let content = scheduledTask ? scheduledTaskDisplayText(msg.content) : msg.content
    let sessionReferences: { sessionId: string }[] | undefined
    let collaboration: { sourceSessionId: string; messageId: string } | undefined
    if (type === 'user') {
      const envelope = parseSessionCollaborationEnvelope(content)
      if (envelope) {
        // Render only the payload; the prompt wrapper is model-facing transport.
        content = envelope.text
        collaboration = { sourceSessionId: envelope.senderSessionId, messageId: envelope.messageId }
      } else if (typeof content === 'string') {
        const parsed = splitSessionReferenceContext(content)
        content = parsed.content
        sessionReferences = parsed.sessionReferences
      } else if (Array.isArray(content)) {
        content = content.map((block: Record<string, unknown>) => {
          if (block.type !== 'text' || typeof block.text !== 'string') return block
          const parsed = splitSessionReferenceContext(block.text)
          if (parsed.sessionReferences) sessionReferences = parsed.sessionReferences
          return { ...block, text: parsed.content }
        })
      }
    }
    const durationMs =
      type === 'tool_result' &&
      typeof entry.durationMs === 'number' &&
      Number.isFinite(entry.durationMs) &&
      entry.durationMs >= 0
        ? entry.durationMs
        : undefined
    return {
      id: entry.uuid || crypto.randomUUID(),
      type,
      content,
      ...(type === 'assistant' && entry.isApiErrorMessage === true ? { isApiErrorMessage: true } : {}),
      ...(type === 'assistant' && typeof entry.error === 'string' ? { error: entry.error } : {}),
      ...(type === 'assistant' && typeof entry.businessErrorCode === 'string' ? { businessErrorCode: entry.businessErrorCode } : {}),
      ...(sessionReferences ? { sessionReferences } : {}),
      ...(collaboration ? { collaboration } : {}),
      ...(scheduledTask ? { scheduledTask } : {}),
      ...(entry.bodyTruncated === true ? { bodyTruncated: true } : {}),
      ...(entry.toolUseResult !== undefined ? { toolUseResult: entry.toolUseResult } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      timestamp: entry.timestamp || new Date().toISOString(),
      model: msg.model,
      ...(usage ? { usage } : {}),
      ...(usageKey ? { usageKey } : {}),
      parentUuid: entry.parentUuid ?? undefined,
      parentToolUseId,
      isSidechain: entry.isSidechain,
      ...(typeof entry.cwd === 'string' && entry.cwd.trim() ? { cwd: entry.cwd } : {}),
    }
  }

  private extractTextBlocks(content: unknown): string[] {
    if (typeof content === 'string') return [content]
    if (!Array.isArray(content)) return []

    return content
      .flatMap((block) => {
        if (!block || typeof block !== 'object') return []
        const record = block as Record<string, unknown>
        return record.type === 'text' && typeof record.text === 'string'
          ? [record.text]
          : []
      })
      .map((text) => text.trim())
      .filter(Boolean)
  }

  private isSyntheticUserInterruption(content: unknown): boolean {
    const textBlocks = this.extractTextBlocks(content)
    return (
      textBlocks.length > 0 &&
      textBlocks.every((text) => USER_INTERRUPTION_TEXTS.has(text))
    )
  }

  private isSyntheticNoResponseAssistant(content: unknown): boolean {
    const textBlocks = this.extractTextBlocks(content)
    return (
      textBlocks.length > 0 &&
      textBlocks.every((text) => text === NO_RESPONSE_REQUESTED_TEXT)
    )
  }

  private isToolResultContent(content: unknown): boolean {
    return (
      Array.isArray(content) &&
      content.some((block) =>
        block &&
        typeof block === 'object' &&
        (block as Record<string, unknown>).type === 'tool_result'
      )
    )
  }

  private isToolUseContent(content: unknown): boolean {
    return (
      Array.isArray(content) &&
      content.some((block) =>
        block &&
        typeof block === 'object' &&
        (block as Record<string, unknown>).type === 'tool_use'
      )
    )
  }

  private isTaskNotificationContent(content: unknown): boolean {
    const textBlocks = this.extractTextBlocks(content)
    return (
      textBlocks.length > 0 &&
      textBlocks.every((text) => this.extractTaskNotificationXml(text) !== null)
    )
  }

  private extractTaskNotificationXml(text: string): string | null {
    const trimmed = text.trim()
    if (TASK_NOTIFICATION_RE.test(trimmed)) return trimmed
    return trimmed.match(TASK_NOTIFICATION_BLOCK_RE)?.[0] ?? null
  }

  private decodeXmlText(text: string): string {
    return text
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
  }

  private readXmlTag(xml: string, tag: string): string | undefined {
    const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'))
    return match?.[1] ? this.decodeXmlText(match[1].trim()) : undefined
  }

  /**
   * A <task-notification> user entry is the prompt of a turn the user did not
   * start: one idle notification, or the isMeta batch of settled agents.
   * Notifications drained mid-turn are attachments and never get here. Like
   * generation_stopped, project it as a status so history keeps why the reply
   * that follows exists, without the model-facing XML.
   */
  private backgroundContinueEntryToMessage(entry: RawEntry): MessageEntry | null {
    if (entry.type !== 'user' || resolveEntryMessageRole(entry) !== 'user') return null
    const content = entry.message?.content
    if (!this.isTaskNotificationContent(content)) return null
    const notifications = this.extractTextBlocks(content)
      .flatMap((text) => text.match(TASK_NOTIFICATION_BLOCKS_RE) ?? [])
      .map((xml) => {
        const rawStatus = this.readXmlTag(xml, 'status')
        const summary = this.readXmlTag(xml, 'summary')
        return {
          taskId: this.readXmlTag(xml, 'task-id') || this.readXmlTag(xml, 'tool-use-id') || '',
          ...(rawStatus ? { status: rawStatus === 'killed' ? 'stopped' : rawStatus } : {}),
          ...(summary ? { summary } : {}),
        }
      })
    return {
      id: entry.uuid || crypto.randomUUID(),
      type: 'system',
      content: { subtype: 'background_continue', notifications },
      timestamp: entry.timestamp || new Date().toISOString(),
    }
  }

  private parseTaskNotificationContent(
    content: unknown,
    timestamp?: string,
  ): SessionTaskNotification | null {
    const xml = this.extractTextBlocks(content)
      .map((text) => this.extractTaskNotificationXml(text))
      .find((value): value is string => value !== null)
    if (!xml) return null

    const toolUseId = this.readXmlTag(xml, 'tool-use-id')
    const rawStatus = this.readXmlTag(xml, 'status')
    const status = rawStatus === 'killed' ? 'stopped' : rawStatus
    if (
      !toolUseId ||
      (status !== 'completed' && status !== 'failed' && status !== 'stopped')
    ) {
      return null
    }

    const taskId = this.readXmlTag(xml, 'task-id') || toolUseId
    const workflowRunId = this.readXmlTag(xml, 'workflow-run-id')
    const summary = this.readXmlTag(xml, 'summary')
    const result = this.readXmlTag(xml, 'result')
    const outputFile = this.readXmlTag(xml, 'output-file')
    const ownerAgentId = this.readXmlTag(xml, 'owner-agent-id')
    return {
      taskId,
      toolUseId,
      ...(ownerAgentId ? { ownerAgentId } : {}),
      status,
      ...(workflowRunId ? { workflowRunId } : {}),
      ...(summary ? { summary } : {}),
      ...(result ? { result } : {}),
      ...(outputFile ? { outputFile } : {}),
      ...(timestamp ? { timestamp } : {}),
    }
  }

  // A notification the CLI drains while a turn is running is recorded as a
  // queued_command attachment instead of a user turn, and one that was queued
  // but never delivered (e.g. the session exited first) only as a
  // queue-operation. For a session the desktop never ran, these are the only
  // records that the task finished.
  private parseQueuedTaskNotification(
    entry: RawEntry,
  ): SessionTaskNotification | null {
    if (entry.type === 'queue-operation') {
      return this.parseTaskNotificationContent(entry.content, entry.timestamp)
    }
    if (entry.type !== 'attachment') return null
    const attachment = entry.attachment
    if (
      !attachment ||
      typeof attachment !== 'object' ||
      Array.isArray(attachment)
    ) {
      return null
    }
    const record = attachment as Record<string, unknown>
    if (
      record.type !== 'queued_command' ||
      record.commandMode === 'prompt'
    ) {
      return null
    }
    return this.parseTaskNotificationContent(record.prompt, entry.timestamp)
  }

  private parsePersistedTaskNotification(
    value: unknown,
    timestamp?: string,
  ): SessionTaskNotification | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const notification = value as Record<string, unknown>
    const toolUseId = typeof notification.toolUseId === 'string'
      ? notification.toolUseId
      : null
    const status = notification.status
    if (
      !toolUseId ||
      (status !== 'completed' && status !== 'failed' && status !== 'stopped')
    ) {
      return null
    }

    const optionalString = (key: string) =>
      typeof notification[key] === 'string' && notification[key]
        ? notification[key] as string
        : undefined
    const workflowRunId = optionalString('workflowRunId')
    const rawResult = optionalString('result')
    const result = rawResult ? (repairTruncatedAntigravityJsonString(rawResult) ?? rawResult) : undefined
    return {
      taskId: optionalString('taskId') ?? toolUseId,
      toolUseId,
      ...(optionalString('ownerAgentId')
        ? { ownerAgentId: optionalString('ownerAgentId') }
        : {}),
      status,
      ...(workflowRunId ? { workflowRunId } : {}),
      ...(optionalString('summary') ? { summary: optionalString('summary') } : {}),
      ...(result ? { result } : {}),
      ...(optionalString('outputFile') ? { outputFile: optionalString('outputFile') } : {}),
      ...(timestamp ? { timestamp } : {}),
    }
  }

  private shouldHideTranscriptEntry(entry: RawEntry): boolean {
    const role = resolveEntryMessageRole(entry)
    const content = entry.message?.content

    if (role === 'user') {
      return (
        isShutdownTeamPrompt(content) ||
        isTeamLeadNotice(content) ||
        shouldHideCommandMetadataContent(content) ||
        this.isTaskNotificationContent(content)
      )
    }

    if (role === 'assistant') {
      return this.isSyntheticNoResponseAssistant(content)
    }

    return false
  }

  /**
   * A real conversation, including a collaboration delivery persisted as isMeta.
   *
   * Re-ported from upstream: when the CLI moves into a worktree, the same session id can
   * exist under two project dirs and only one of them holds the conversation. Picking by
   * mtime alone can surface the placeholder transcript instead.
   */
  /**
   * Whether an entry is a message the reader should see, as opposed to command
   * metadata or a synthetic turn marker. Re-ported from upstream because the paged
   * history and recovery paths filter through it.
   */
  private isVisibleTranscriptMessageEntry(entry: RawEntry): boolean {
    if (!resolveEntryMessageRole(entry)) return false
    // Collaboration deliveries are persisted as isMeta prompts; they carry a real
    // cross-session message the user must see, so they are the one exception.
    if (entry.isMeta && !parseSessionCollaborationEnvelope(entry.message?.content)) return false
    if (
      entry.type !== 'user' &&
      entry.type !== 'assistant' &&
      entry.type !== 'system'
    ) {
      return false
    }
    return !this.shouldHideTranscriptEntry(entry)
  }

  private isGoalLocalCommandOutput(output: string): boolean {
    const trimmed = output.trim()
    return (
      trimmed.startsWith('Goal set:') ||
      trimmed.startsWith('Goal continuing:') ||
      trimmed.startsWith('Goal cleared:') ||
      trimmed === 'Goal cleared.' ||
      trimmed === 'Goal marked complete.' ||
      trimmed === 'No active goal.'
    )
  }

  private isGoalLocalCommandEntry(entry: RawEntry): boolean {
    if (
      entry.type !== 'system' ||
      entry.subtype !== 'local_command' ||
      typeof entry.content !== 'string'
    ) {
      return false
    }

    const commandName = this.readXmlTag(entry.content, 'command-name')?.replace(/^\//, '')
    if (commandName) return commandName === 'goal'

    const output =
      this.readXmlTag(entry.content, 'local-command-stdout') ??
      this.readXmlTag(entry.content, 'local-command-stderr')
    return output ? this.isGoalLocalCommandOutput(output) : false
  }

  private goalLocalCommandEntryToMessage(entry: RawEntry): MessageEntry | null {
    if (!this.isGoalLocalCommandEntry(entry)) return null
    return {
      id: entry.uuid || crypto.randomUUID(),
      type: 'system',
      content: entry.content,
      timestamp: entry.timestamp || new Date().toISOString(),
      parentUuid: entry.parentUuid ?? undefined,
      isSidechain: entry.isSidechain,
    }
  }

  private extractAgentToolUseId(entry: RawEntry): string | undefined {
    const content = entry.message?.content
    if (!Array.isArray(content)) return undefined

    for (const block of content as Array<Record<string, unknown>>) {
      if (
        block.type === 'tool_use' &&
        (block.name === 'Agent' || block.name === 'Task') &&
        typeof block.id === 'string'
      ) {
        return block.id
      }
    }

    return undefined
  }

  private extractAgentToolUseIdsFromMessage(message: MessageEntry): string[] {
    if (message.type !== 'tool_use' || !Array.isArray(message.content)) {
      return []
    }

    return (message.content as ContentBlock[])
      .filter((block) =>
        block.type === 'tool_use' && (block.name === 'Agent' || block.name === 'Task')
      )
      .flatMap((block) => (typeof block.id === 'string' ? [block.id] : []))
  }

  private extractTextFromContent(content: unknown): string {
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''

    return (content as ContentBlock[])
      .flatMap((block) => (typeof block.text === 'string' ? [block.text] : []))
      .join('\n')
  }

  private extractAgentIdFromResultText(text: string): string | undefined {
    const match = text.match(/(?:^|\n)\s*agentId:\s*([A-Za-z0-9_-]+)/)
    return match?.[1]
  }

  private extractAgentResultLinks(messages: MessageEntry[]): Map<string, string> {
    const agentToolUseIds = new Set(
      messages.flatMap((message) => this.extractAgentToolUseIdsFromMessage(message)),
    )
    const resultLinks = new Map<string, string>()

    for (const message of messages) {
      if (message.type !== 'tool_result' || !Array.isArray(message.content)) {
        continue
      }

      for (const block of message.content as ContentBlock[]) {
        if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') {
          continue
        }
        if (!agentToolUseIds.has(block.tool_use_id)) {
          continue
        }

        const agentId = this.extractAgentIdFromResultText(
          this.extractTextFromContent(block.content),
        )
        if (agentId) {
          resultLinks.set(block.tool_use_id, agentId)
        }
      }
    }

    return resultLinks
  }

  private namespaceSubagentContentIds(content: unknown, namespace: string): unknown {
    if (!Array.isArray(content)) return content

    return (content as ContentBlock[]).map((block) => {
      if (!block || typeof block !== 'object') return block
      if (block.type === 'tool_use' && typeof block.id === 'string') {
        return {
          ...block,
          id: `${namespace}/${block.id}`,
          original_tool_use_id: block.id,
        }
      }
      if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        return {
          ...block,
          tool_use_id: `${namespace}/${block.tool_use_id}`,
          original_tool_use_id: block.tool_use_id,
        }
      }
      return block
    })
  }

  private subagentTranscriptPath(
    projectDir: string,
    sessionId: string,
    agentId: string,
  ): string {
    const normalizedAgentId = agentId.startsWith('agent-') ? agentId : `agent-${agentId}`
    return path.join(
      this.getProjectsDir(),
      projectDir,
      sessionId,
      'subagents',
      `${normalizedAgentId}.jsonl`,
    )
  }

  private async loadSubagentToolMessages(
    projectDir: string,
    sessionId: string,
    parentToolUseId: string,
    agentId: string,
    omission?: TranscriptReadBudget,
  ): Promise<SubagentMessagesResult> {
    const filePath = this.subagentTranscriptPath(projectDir, sessionId, agentId)
    const { entries, exists, parseComplete } = await this.readJsonlFileWithDiagnostics(filePath, { omission })
    const namespace = `${parentToolUseId}/${agentId}`
    const messages: MessageEntry[] = []

    for (const entry of entries) {
      if (!entry.message || !resolveEntryMessageRole(entry) || entry.isMeta) continue
      if (this.shouldHideTranscriptEntry(entry)) continue
      if (entry.type !== 'user' && entry.type !== 'assistant' && entry.type !== 'system') {
        continue
      }

      const message = this.entryToMessage(
        {
          ...entry,
          message: {
            ...entry.message,
            content: this.namespaceSubagentContentIds(entry.message.content, namespace),
          },
        },
        parentToolUseId,
      )
      if (message && (message.type === 'tool_use' || message.type === 'tool_result')) {
        messages.push(message)
      }
    }

    return {
      messages,
      subagentEvidenceComplete: exists && parseComplete,
    }
  }

  private async appendSubagentToolMessages(
    projectDir: string,
    sessionId: string,
    messages: MessageEntry[],
    omission?: TranscriptReadBudget,
  ): Promise<SubagentMessagesResult> {
    const maxSubagentDepth = 16
    const maxSubagentTranscripts = 128
    const maxSubagentMessages = 20_000
    type PendingLink = {
      parentToolUseId: string
      agentId: string
      depth: number
      ancestry: Set<string>
    }
    const transcriptIdentity = (agentId: string) => {
      const transcriptPath = path.resolve(
        this.subagentTranscriptPath(projectDir, sessionId, agentId),
      )
      return process.platform === 'win32' ? transcriptPath.toLowerCase() : transcriptPath
    }

    const allMessages = [...messages]
    const loadedLinks = new Set<string>()
    let loadedTranscriptCount = 0
    let loadedMessageCount = 0
    let subagentEvidenceComplete = true
    const initialResultLinks = this.extractAgentResultLinks(messages)
    if (messages.some((message) =>
      this.extractAgentToolUseIdsFromMessage(message).some((id) => !initialResultLinks.has(id))
    )) {
      subagentEvidenceComplete = false
    }
    let pendingLinks: PendingLink[] = [...initialResultLinks.entries()]
      .map(([parentToolUseId, agentId]) => ({
        parentToolUseId,
        agentId,
        depth: 1,
        ancestry: new Set<string>(),
      }))

    while (pendingLinks.length > 0) {
      const newLinks = pendingLinks.filter(({ parentToolUseId, agentId, depth, ancestry }) => {
        const identity = transcriptIdentity(agentId)
        if (ancestry.has(identity)) {
          return false
        }
        if (depth > maxSubagentDepth || loadedTranscriptCount >= maxSubagentTranscripts) {
          subagentEvidenceComplete = false
          return false
        }
        const key = `${parentToolUseId}\u0000${agentId}`
        if (loadedLinks.has(key)) return false
        loadedLinks.add(key)
        loadedTranscriptCount += 1
        return true
      })
      if (newLinks.length === 0) break

      const loadedChildren = await Promise.all(
        newLinks.map(async (link) => ({
          link,
          result: await this.loadSubagentToolMessages(
            projectDir,
            sessionId,
            link.parentToolUseId,
            link.agentId,
            omission,
          ),
        })),
      )
      pendingLinks = []
      for (const { link, result } of loadedChildren) {
        const childMessages = result.messages
        if (!result.subagentEvidenceComplete) subagentEvidenceComplete = false
        const remainingMessageCapacity = maxSubagentMessages - loadedMessageCount
        if (remainingMessageCapacity <= 0) {
          subagentEvidenceComplete = false
          break
        }
        const acceptedMessages = childMessages.slice(0, remainingMessageCapacity)
        if (acceptedMessages.length < childMessages.length) {
          subagentEvidenceComplete = false
        }
        loadedMessageCount += acceptedMessages.length
        allMessages.push(...acceptedMessages)

        const ancestry = new Set(link.ancestry)
        ancestry.add(transcriptIdentity(link.agentId))
        const childResultLinks = this.extractAgentResultLinks(acceptedMessages)
        if (acceptedMessages.some((message) =>
          this.extractAgentToolUseIdsFromMessage(message)
            .some((id) => !childResultLinks.has(id))
        )) {
          subagentEvidenceComplete = false
        }
        for (const [parentToolUseId, agentId] of childResultLinks) {
          pendingLinks.push({
            parentToolUseId,
            agentId,
            depth: link.depth + 1,
            ancestry,
          })
        }
      }
    }

    return { messages: allMessages, subagentEvidenceComplete }
  }

  private resolveParentToolUseId(
    entry: RawEntry,
    entriesByUuid: Map<string, RawEntry>,
    cache: Map<string, string | undefined>,
  ): string | undefined {
    if (
      typeof entry.parent_tool_use_id === 'string' &&
      entry.parent_tool_use_id.length > 0
    ) {
      return entry.parent_tool_use_id
    }

    if (entry.isSidechain !== true) {
      return undefined
    }

    const cacheKey = entry.uuid
    if (cacheKey && cache.has(cacheKey)) {
      return cache.get(cacheKey)
    }

    let resolved: string | undefined
    let currentParentUuid =
      typeof entry.parentUuid === 'string' ? entry.parentUuid : undefined
    const visited = new Set<string>()

    while (currentParentUuid && !visited.has(currentParentUuid)) {
      visited.add(currentParentUuid)
      const parentEntry = entriesByUuid.get(currentParentUuid)
      if (!parentEntry) break

      const directAgentToolUseId = this.extractAgentToolUseId(parentEntry)
      if (directAgentToolUseId) {
        resolved = directAgentToolUseId
        break
      }

      if (parentEntry.uuid && cache.has(parentEntry.uuid)) {
        resolved = cache.get(parentEntry.uuid)
        break
      }

      currentParentUuid =
        typeof parentEntry.parentUuid === 'string'
          ? parentEntry.parentUuid
          : undefined
    }

    if (cacheKey) {
      cache.set(cacheKey, resolved)
    }

    return resolved
  }

  // --------------------------------------------------------------------------
  // Title extraction
  // --------------------------------------------------------------------------

  private extractTitle(entries: RawEntry[]): string {
    // 1. Look for custom title entry (appended by renameSession) — highest priority
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!
      if (e.type === 'custom-title' && e.customTitle) {
        return e.customTitle
      }
    }

    // 2. Goal sessions should keep the original objective as the stable title.
    for (const e of entries) {
      const goalTitle = extractGoalCreationTitle(e)
      if (goalTitle) return goalTitle
    }

    // 3. Look for AI-generated title (written by titleService)
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!
      if (e.type === 'ai-title' && e.aiTitle) {
        const title = cleanSessionTitleSource(String(e.aiTitle))
        if (title) return title
      }
    }

    // 4. Look for first non-meta user message as title
    for (const e of entries) {
      if (e.type === 'user' && !e.isMeta && resolveEntryMessageRole(e) === 'user') {
        const title = extractTranscriptUserTitle(e.message?.content)
        if (title) return title
      }
    }

    return 'Untitled Session'
  }

  // --------------------------------------------------------------------------
  // Session file discovery
  // --------------------------------------------------------------------------

  /**
   * Find all .jsonl session files across all project directories.
   * Returns an array of { filePath, projectDir, sessionId }.
   */
  private async discoverSessionFiles(projectFilter?: string, scope = this.getConfigDir()): Promise<
    Array<{ filePath: string; projectDir: string; sessionId: string }>
  > {
    const projectsDir = path.join(scope, 'projects')
    let projectDirs: string[]

    try {
      projectDirs = await fs.readdir(projectsDir)
    } catch {
      return []
    }

    // Optionally filter to a specific project
    if (projectFilter) {
      const sanitized = this.sanitizePath(normalizeDriveRootPathForPlatform(projectFilter))
      projectDirs = projectDirs.filter((d) => d === sanitized)
    }

    const results: Array<{ filePath: string; projectDir: string; sessionId: string }> = []

    for (const dir of projectDirs) {
      const dirPath = path.join(projectsDir, dir)

      // Ensure it's a directory
      try {
        const stat = await fs.stat(dirPath)
        if (!stat.isDirectory()) continue
      } catch {
        continue
      }

      let files: string[]
      try {
        files = await fs.readdir(dirPath)
      } catch {
        continue
      }

      for (const file of files) {
        if (!file.endsWith('.jsonl')) continue
        const sessionId = file.replace('.jsonl', '')
        results.push({
          filePath: path.join(dirPath, file),
          projectDir: dir,
          sessionId,
        })
      }
    }

    return results
  }

  /**
   * Convert a sanitized directory name back to the original absolute path.
   * Reverses sanitizePath(): `-Users-nanmi-workspace` → `/Users/nanmi/workspace`.
   */
  desanitizePath(sanitized: string): string {
    // The sanitized form replaces all non-alphanumeric characters with '-'.
    // This fallback is necessarily lossy, but old Windows transcripts without
    // session-meta still need the drive separator restored well enough to resume.
    const windowsDrivePath = sanitized.match(/^([a-zA-Z])--(.+)$/)
    if (windowsDrivePath) {
      return `${windowsDrivePath[1]}:${path.win32.sep}${windowsDrivePath[2].replace(/-/g, path.win32.sep)}`
    }

    const windowsDriveRoot = sanitized.match(/^([a-zA-Z])--$/)
    if (windowsDriveRoot) {
      return `${windowsDriveRoot[1]}:${path.win32.sep}`
    }

    // On POSIX the original path starts with '/', so the sanitized form starts with '-'.
    // UNC-style Windows paths also recover to a leading double separator on Windows.
    return sanitized.replace(/-/g, path.sep)
  }

  /**
   * Find the .jsonl file for a given session ID.
   * Searches across all project directories since sessions may belong to any project.
   */
  private async validateIndexedTranscriptPath(
    filePath: string,
    projectDir: string,
    sessionId: string,
    projectsRoot: string,
  ): Promise<Stats> {
    const invalid = (): Error & { code: string } => Object.assign(
      new Error('Indexed transcript path failed scope validation'),
      { code: 'LOCAL_INDEX_PATH_INVALID' },
    )
    if (
      !this.isValidSessionId(sessionId) ||
      !projectDir ||
      path.basename(projectDir) !== projectDir ||
      path.basename(filePath) !== `${sessionId}.jsonl` ||
      path.basename(path.dirname(filePath)) !== projectDir
    ) {
      throw invalid()
    }

    const projectsDir = this.getProjectsDir()
    const expectedPath = path.join(projectsDir, projectDir, `${sessionId}.jsonl`)
    const indexedRealPath = await fs.realpath(filePath)
    const expectedRealPath = path.resolve(expectedPath) === path.resolve(filePath)
      ? indexedRealPath
      : await fs.realpath(expectedPath)
    const relativePath = path.relative(projectsRoot, indexedRealPath)
    if (
      expectedRealPath !== indexedRealPath ||
      relativePath === '..' ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)
    ) {
      throw invalid()
    }

    const stat = await fs.stat(indexedRealPath)
    if (!stat.isFile()) throw invalid()
    return stat
  }

  private async findSessionFiles(
    sessionId: string
  ): Promise<Array<{ filePath: string; projectDir: string }>> {
    this.syncSharedMutationEpoch()
    if (!this.isValidSessionId(sessionId)) {
      return []
    }

    const indexMode = this.getUsableIndexMode()
    if (indexMode === 'on') {
      const indexedMutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
      try {
        const indexedMatches = this.localIndexGateway.findSessionFiles(sessionId)
        if (!this.indexStatusRemainsUsable()) {
          this.markIndexReadFailure()
        } else {
          const projectsRoot = indexedMatches.length > 0
            ? await fs.realpath(this.getProjectsDir())
            : null
          const hydratedMatches: Array<SessionFileMatch & { mtimeMs: number }> = []
          let hydrationFailed = false
          const failUnlessMissing = (error: unknown) =>
            isENOENT(error) ? 'drop' as const : 'fail' as const
          for (const match of indexedMatches) {
            try {
              const stat = await this.validateIndexedTranscriptPath(
                match.filePath,
                match.projectDir,
                sessionId,
                projectsRoot!,
              )
              hydratedMatches.push({ ...match, mtimeMs: stat.mtimeMs })
            } catch (error) {
              if (failUnlessMissing(error) === 'fail') {
                hydrationFailed = true
                break
              }
            }
          }
          const rankedMatches = hydrationFailed
            ? null
            : await this.rankSessionFileMatches(hydratedMatches, failUnlessMissing)
          if (!rankedMatches) hydrationFailed = true
          if (
            rankedMatches &&
            rankedMatches.length > 0 &&
            indexedMutationEpoch === getSharedSessionMutationState(this.localIndexGateway).epoch
          ) {
            return rankedMatches.map(({ filePath, projectDir }) => ({ filePath, projectDir }))
          }
          if (hydrationFailed) this.markIndexReadFailure()
        }
      } catch {
        this.markIndexReadFailure()
      }
    }

    this.syncSharedMutationEpoch()
    return this.findSessionFilesFromFiles(sessionId)
  }

  private async findSessionFilesFromFiles(
    sessionId: string,
    strict = false,
  ): Promise<Array<{ filePath: string; projectDir: string }>> {
    const onReadError = (error: unknown): 'drop' => {
      if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return 'drop'
    }
    const projectsDir = this.getProjectsDir()
    let projectDirs: string[]

    try {
      projectDirs = await fs.readdir(projectsDir)
    } catch (error) {
      onReadError(error)
      return []
    }

    const matches: Array<{ filePath: string; projectDir: string; mtimeMs: number }> = []
    for (const dir of projectDirs) {
      const filePath = path.join(projectsDir, dir, `${sessionId}.jsonl`)
      try {
        // Project roots can contain ordinary files. They are not uncertain
        // directories, and must not turn a strict absence check into ENOTDIR.
        if (strict && !(await fs.stat(path.join(projectsDir, dir))).isDirectory()) continue
        const stat = await fs.stat(filePath)
        if (strict && !stat.isFile()) throw Object.assign(new Error('Session transcript is not a regular file'), { code: 'INVALID_SESSION_TRANSCRIPT' })
        matches.push({ filePath, projectDir: dir, mtimeMs: stat.mtimeMs })
      } catch (error) {
        onReadError(error)
        continue
      }
    }

    const ranked = await this.rankSessionFileMatches(matches, onReadError)
    return ranked!.map(({ filePath, projectDir }) => ({ filePath, projectDir }))
  }

  async findSessionFile(
    sessionId: string
  ): Promise<{ filePath: string; projectDir: string } | null> {
    if (isSideChatId(sessionId)) return null
    return (await this.findSessionFiles(sessionId))[0] ?? null
  }

  /** Authoritative absence for decision cleanup; UI/index fallbacks stay forgiving. */
  async hasSessionStrict(sessionId: string): Promise<boolean> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      return !!side && !side.closed
    }
    if (!this.isValidSessionId(sessionId)) return false
    return (await this.findSessionFilesFromFiles(sessionId, true)).length > 0
  }

  private isValidSessionId(id: string): boolean {
    // UUID v4 format
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  }

  private formatCost(cost: number): string {
    return `$${cost > 0.5 ? (Math.round(cost * 100) / 100).toFixed(2) : cost.toFixed(4)}`
  }

  /**
   * `hints.autoCompactWindow` receives the fallback window of the provider the
   * session runs on, so the shown window can honour the same cap compaction does.
   */
  private async getProviderContextWindowForSession(
    sessionId: string,
    model: string,
    launchInfoOverride?: ProviderContextWindowHint | null,
    hints: { autoCompactWindow?: string } = {},
    officialRuntimeEnvs?: {
      openAI?: Record<string, string> | null
      grok?: Record<string, string> | null
    },
  ): Promise<number | undefined> {
    const launchInfo = launchInfoOverride ?? await this.getSessionLaunchInfo(sessionId).catch(() => null)
    const providerIds: string[] = []
    const recordedProviderId = launchInfo?.runtimeProviderId
    if (recordedProviderId === ANTIGRAVITY_PROVIDER_ID) {
      // Antigravity ACP runs its own CLI runtime and model catalog; never fall
      // back to the active Claude/custom provider's context window or auto-compact cap.
      return undefined
    }
    let activeProviderId: string | null | undefined

    const getActiveProviderId = async (): Promise<string | null> => {
      if (activeProviderId === undefined) {
        const { activeId } = await this.providerService.listProviders().catch(() => ({ activeId: null }))
        activeProviderId = activeId
      }
      return activeProviderId
    }

    if (typeof recordedProviderId === 'string') {
      providerIds.push(recordedProviderId)
    } else if (recordedProviderId !== null) {
      const activeId = await getActiveProviderId()
      if (activeId) providerIds.push(activeId)
    }

    // Provider env model keys — these are the configured model names that
    // should be used as fallback matching keys when the transcript model name
    // (from the API response) doesn't match the modelContextWindows keys.
    // Third-party APIs may return model names with provider-specific suffixes
    // (e.g. "LongCat-2.0-Preview-LongCatAI" instead of "LongCat-2.0-Preview").
    const providerEnvModelKeys = [
      'ANTHROPIC_MODEL',
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
    ] as const

    // The provider the session actually runs on is the first one that still
    // exists: a recorded provider that was deleted hands over to the active one.
    let sessionProviderAutoCompactWindow: string | undefined
    let sawSessionProvider = false
    for (const providerId of providerIds) {
      const env = officialRuntimeEnvs?.openAI !== undefined && isOpenAIOfficialProviderId(providerId)
        ? officialRuntimeEnvs.openAI
        : officialRuntimeEnvs?.grok !== undefined && isGrokOfficialProviderId(providerId)
          ? officialRuntimeEnvs.grok
          : await this.providerService.getProviderRuntimeEnv(providerId, { cachedCatalogOnly: true }).catch(() => null)
      hints.autoCompactWindow = env?.[AUTO_COMPACT_WINDOW_ENV_KEY]
      if (env && !sawSessionProvider) {
        sawSessionProvider = true
        sessionProviderAutoCompactWindow = hints.autoCompactWindow
      }
      if (!env && providerId === recordedProviderId) {
        // The provider this session recorded no longer exists (deleted or
        // re-created under a new id). A resumed session is relaunched with the
        // default provider in that case, so resolve the window the same way.
        const activeId = await getActiveProviderId()
        if (activeId && !providerIds.includes(activeId)) providerIds.push(activeId)
      }
      const rawContextWindows = env?.[MODEL_CONTEXT_WINDOWS_ENV_KEY] ?? null
      // Step 1: Try matching the transcript model name directly (current behavior)
      const contextWindow = getModelContextWindowFromEnvValue(
        model,
        rawContextWindows,
      )
      if (contextWindow !== undefined) {
        if (contextWindow > MODEL_CONTEXT_WINDOW_DEFAULT && is1mContextDisabled()) {
          return MODEL_CONTEXT_WINDOW_DEFAULT
        }
        return contextWindow
      }

      // Step 2: Prefer the model this session actually launched with. Some
      // third-party APIs return provider-specific aliases, but Desktop persists
      // the requested runtime model in session metadata.
      if (launchInfo?.runtimeModelId) {
        const runtimeModelWindow = getModelContextWindowFromEnvValue(
          launchInfo.runtimeModelId,
          rawContextWindows,
        )
        if (runtimeModelWindow !== undefined) {
          if (runtimeModelWindow > MODEL_CONTEXT_WINDOW_DEFAULT && is1mContextDisabled()) {
            return MODEL_CONTEXT_WINDOW_DEFAULT
          }
          return runtimeModelWindow
        }
      }

      // Step 3: If transcript model name didn't match, try matching with
      // the provider's configured model names as fallback keys.
      // This handles the case where the API response returns a model name
      // that differs from the user-configured model name (e.g. provider
      // appends its own suffix like "-LongCatAI").
      if (env && rawContextWindows) {
        for (const envKey of providerEnvModelKeys) {
          const configuredModel = env[envKey]
          if (!configuredModel) continue
          if (!providerModelLooksRelated(model, configuredModel)) continue
          const fallbackWindow = getModelContextWindowFromEnvValue(
            configuredModel,
            rawContextWindows,
          )
          if (fallbackWindow !== undefined) {
            if (fallbackWindow > MODEL_CONTEXT_WINDOW_DEFAULT && is1mContextDisabled()) {
              return MODEL_CONTEXT_WINDOW_DEFAULT
            }
            return fallbackWindow
          }
        }
      }
    }

    // Nothing matched: the model is resolved without provider configuration, and
    // only the provider the session started on may cap it.
    hints.autoCompactWindow = sessionProviderAutoCompactWindow

    // A session without recorded provider metadata always infers from saved
    // providers. When a provider was recorded but could not tell us the window
    // (Claude Official, a stale id, or a provider that never configured this
    // model), a unique saved-provider match still beats the 200K default — but
    // only for models whose window is not already known (built-in table,
    // OpenAI catalog, ...), so an official session is never overridden by a
    // proxy provider's configuration.
    if (
      recordedProviderId === undefined ||
      !hasKnownContextWindow(model)
    ) {
      return this.getUniqueSavedProviderContextWindow(model)
    }

    return undefined
  }

  private async getUniqueSavedProviderContextWindow(model: string): Promise<number | undefined> {
    const { providers } = await this.providerService.listProviders().catch(() => ({ providers: [] }))
    const matches: number[] = []
    const providerEnvModelKeys = [
      'ANTHROPIC_MODEL',
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
    ] as const

    for (const provider of providers) {
      const env = await this.providerService.getProviderRuntimeEnv(provider.id).catch(() => null)
      const rawContextWindows = env?.[MODEL_CONTEXT_WINDOWS_ENV_KEY] ?? null
      // Step 1: Try matching the transcript model name directly
      const contextWindow = getModelContextWindowFromEnvValue(
        model,
        rawContextWindows,
      )
      if (contextWindow !== undefined) {
        matches.push(contextWindow)
        continue
      }

      // Step 2: Fallback to provider configured model names.
      if (env && rawContextWindows) {
        for (const envKey of providerEnvModelKeys) {
          const configuredModel = env[envKey]
          if (!configuredModel) continue
          if (!providerModelLooksRelated(model, configuredModel)) continue
          const fallbackWindow = getModelContextWindowFromEnvValue(
            configuredModel,
            rawContextWindows,
          )
          if (fallbackWindow !== undefined) {
            matches.push(fallbackWindow)
            break // One match per provider is enough
          }
        }
      }
    }

    if (matches.length === 0) {
      return undefined
    }

    const uniqueWindows = new Set(matches)
    if (uniqueWindows.size !== 1) {
      return undefined
    }

    const contextWindow = [...uniqueWindows][0]!
    if (
      contextWindow > MODEL_CONTEXT_WINDOW_DEFAULT &&
      is1mContextDisabled()
    ) {
      return MODEL_CONTEXT_WINDOW_DEFAULT
    }
    return contextWindow
  }

  async getSessionModelContextWindow(
    sessionId: string,
    model: string,
    launchInfo?: ProviderContextWindowHint | null,
    officialRuntimeEnvs?: {
      openAI?: Record<string, string> | null
      grok?: Record<string, string> | null
    },
  ): Promise<number> {
    const hints: { autoCompactWindow?: string } = {}
    const providerContextWindow = await this.getProviderContextWindowForSession(
      sessionId,
      model,
      launchInfo,
      hints,
      officialRuntimeEnvs,
    )
    if (providerContextWindow !== undefined) {
      return applyAutoCompactWindowLimit(providerContextWindow, hints.autoCompactWindow, true)
    }

    try {
      return applyAutoCompactWindowLimit(
        getContextWindowForModel(model),
        hints.autoCompactWindow,
        isModelWindowKnownForAutoCompact(model),
      )
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.includes('Config accessed before allowed')
      ) {
        return MODEL_CONTEXT_WINDOW_DEFAULT
      }
      throw err
    }
  }

  async getTranscriptMetadata(sessionId: string): Promise<TranscriptMetadataSnapshot | null> {
    // Reads through the shared inspection snapshot rather than loading the whole
    // transcript: the three inspection readers are polled together and a full read
    // per reader is what this cache exists to avoid.
    return (await this.getInspectionTranscriptSnapshot(sessionId))?.metadata ?? null
  }

  private buildTranscriptContextEstimate(
    rawMaxTokens: number,
    latest: {
      model: string
      inputTokens: number
      outputTokens: number
      cacheReadInputTokens: number
      cacheCreationInputTokens: number
    },
    estimatedTokensFromMessages: number,
    estimatedTokensAfterUsage: number,
    transcriptHasMediaInput: boolean,
  ): TranscriptContextEstimate {
    const promptTokens = latest.inputTokens + latest.cacheReadInputTokens + latest.cacheCreationInputTokens
    const providerTokens = promptTokens + latest.outputTokens
    const hasProviderUsage = promptTokens > 0
    const estimatedTokens = estimatedTokensFromMessages || promptTokens
    const contextBudget = calculateContextBudget({
      estimatedTokens,
      contextWindow: rawMaxTokens,
      currentUsage: {
        input_tokens: latest.inputTokens,
        output_tokens: latest.outputTokens,
        cache_read_input_tokens: latest.cacheReadInputTokens,
        cache_creation_input_tokens: latest.cacheCreationInputTokens,
      },
      usageTrust: getProviderUsageTrust({
        isFirstPartyAnthropic: isFirstPartyAnthropicBaseUrl(),
      }),
      hasMediaInput: transcriptHasMediaInput,
    })
    const totalTokens =
      hasProviderUsage && !contextBudget.ignoredUsageReason
        ? Math.min(
            providerTokens + estimatedTokensAfterUsage,
            rawMaxTokens,
          )
        : contextBudget.usedTokens
    const percentage = rawMaxTokens > 0 ? Math.round((totalTokens / rawMaxTokens) * 100) : 0
    const usageCategories: TranscriptContextEstimate['categories'] = [
      { name: 'Input tokens', tokens: latest.inputTokens, color: '#8f3217' },
      { name: 'Cache read', tokens: latest.cacheReadInputTokens, color: '#0f5c8f' },
      { name: 'Cache write', tokens: latest.cacheCreationInputTokens, color: '#7c3aed' },
      { name: 'Output tokens', tokens: latest.outputTokens, color: '#2f7d32' },
    ]
    const contextCategories: TranscriptContextEstimate['categories'] =
      totalTokens === providerTokens
        ? usageCategories
        : [{ name: 'Estimated context', tokens: totalTokens, color: '#8f3217' }]
    const categories: TranscriptContextEstimate['categories'] = [
      ...contextCategories,
      { name: 'Free space', tokens: Math.max(0, rawMaxTokens - totalTokens), color: '#a1a1aa', isDeferred: true },
    ].filter((category) => category.tokens > 0)

    const filledSquares = Math.max(0, Math.min(100, Math.round((totalTokens / Math.max(1, rawMaxTokens)) * 100)))
    const gridRows = Array.from({ length: 10 }, (_, row) =>
      Array.from({ length: 10 }, (_, col) => {
        const index = row * 10 + col
        const isFilled = index < filledSquares
        return {
          color: isFilled ? '#8f3217' : '#a1a1aa',
          isFilled,
          categoryName: isFilled ? 'Input context' : 'Free space',
          tokens: Math.round(rawMaxTokens / 100),
          percentage: 1,
          squareFullness: isFilled ? 1 : 0,
        }
      }),
    )

    return {
      categories,
      totalTokens,
      maxTokens: rawMaxTokens,
      rawMaxTokens,
      percentage,
      gridRows,
      model: latest.model,
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      apiUsage: {
        input_tokens: latest.inputTokens,
        output_tokens: latest.outputTokens,
        cache_creation_input_tokens: latest.cacheCreationInputTokens,
        cache_read_input_tokens: latest.cacheReadInputTokens,
      },
    }
  }

  async getTranscriptContextEstimate(sessionId: string): Promise<TranscriptContextEstimate | null> {
    return (await this.getInspectionTranscriptSnapshot(sessionId))?.contextEstimate ?? null
  }

  async getTranscriptUsage(sessionId: string): Promise<TranscriptUsageSnapshot | null> {
    return (await this.getInspectionTranscriptSnapshot(sessionId))?.usage ?? null
  }

  /**
   * Resume point for the inspection fold, or a fresh state.
   *
   * Only resumes when the file has grown from the cached size. A shrink means
   * the transcript was rewritten/replaced, so any cached aggregate is wrong and
   * we re-fold from zero.
   */
  private async takeInspectionFoldSeed(
    filePath: string,
  ): Promise<{ offset: number; fold: InspectionFoldState }> {
    const cached = this.inspectionFoldCache.get(filePath)
    if (!cached) return { offset: 0, fold: createInspectionFoldState() }

    let size: number
    try {
      size = (await fs.stat(filePath)).size
    } catch {
      this.inspectionFoldCache.delete(filePath)
      return { offset: 0, fold: createInspectionFoldState() }
    }

    // Shrunk below what we already folded: the file was truncated or replaced,
    // so the append-only assumption no longer holds and the aggregate is stale.
    if (size < cached.offset) {
      this.inspectionFoldCache.delete(filePath)
      return { offset: 0, fold: createInspectionFoldState() }
    }

    // Clone: the caller mutates models entries (contextWindow) after folding.
    return { offset: cached.offset, fold: cloneInspectionFoldState(cached.fold) }
  }

  private storeInspectionFoldState(
    filePath: string,
    offset: number,
    fold: InspectionFoldState,
  ): void {
    this.inspectionFoldCache.delete(filePath)
    this.inspectionFoldCache.set(filePath, {
      offset,
      fold: cloneInspectionFoldState(fold),
    })
    while (this.inspectionFoldCache.size > this.inspectionFoldCacheMaxEntries) {
      const oldest = this.inspectionFoldCache.keys().next().value
      if (oldest === undefined) break
      this.inspectionFoldCache.delete(oldest)
    }
  }

  async getInspectionTranscriptSnapshot(sessionId: string): Promise<SessionInspectionTranscriptSnapshot | null> {
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    // Re-ported from upstream: metadata, context and usage each ask for the same
    // snapshot, and the desktop polls all three together. Without this the fold below
    // runs once per reader instead of once per transcript revision.
    const stat = await fs.stat(found.filePath, { bigint: true })
    // Provider settings and the cached account catalog can change without a transcript append.
    const [providers, openAIRuntimeEnv, grokRuntimeEnv] = await Promise.all([
      this.providerService.listProviders().catch(() => null),
      this.providerService.getProviderRuntimeEnv(OPENAI_OFFICIAL_PROVIDER_ID, { cachedCatalogOnly: true }).catch(() => null),
      this.providerService.getProviderRuntimeEnv(GROK_OFFICIAL_PROVIDER_ID, { cachedCatalogOnly: true }).catch(() => null),
    ])
    const contextRevision = createHash('sha256').update(JSON.stringify({
      activeId: providers?.activeId,
      openAIRuntimeEnv,
      grokRuntimeEnv,
      providers: providers?.providers.map(provider => ({
        id: provider.id,
        models: provider.models,
        modelContextWindows: provider.modelContextWindows,
        model1mSupport: provider.model1mSupport,
        autoCompactWindow: provider.autoCompactWindow,
        autoCompactPercent: provider.autoCompactPercent,
      })),
      env: [
        MODEL_CONTEXT_WINDOWS_ENV_KEY, 'CLAUDE_CODE_DISABLE_1M_CONTEXT',
        'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
        'USER_TYPE', 'ANTHROPIC_BASE_URL',
        'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_AZURE_OPENAI',
        'CC_HAHA_ANTIGRAVITY_APP_DATA_DIR',
      ].map(name => process.env[name] ?? null),
    })).digest('hex')
    const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${contextRevision}`
    // Keyed by transcript, not by signature: an append changes the signature, so a
    // signature-keyed map missed on every poll of an active conversation and its
    // entries crowded out every other open session. The signature is checked on
    // hit instead, and a miss still resumes from the fold's byte offset.
    const cached = this.inspectionSnapshots.get(found.filePath)
    if (cached?.signature === signature) {
      this.inspectionSnapshots.delete(found.filePath)
      this.inspectionSnapshots.set(found.filePath, cached)
      return cached.request
    }
    const request = (async () => {
      const snapshot = await this.readInspectionSnapshotForSession(sessionId, found.filePath, {
        openAI: openAIRuntimeEnv,
        grok: grokRuntimeEnv,
      })
      if (snapshot && Buffer.byteLength(JSON.stringify(snapshot)) > 1024 * 1024) {
        throw new ApiError(413, 'Transcript inspection exceeds its display budget', 'HISTORY_INSPECTION_LIMIT')
      }
      return snapshot
    })()
    this.inspectionSnapshots.set(found.filePath, { signature, request })
    while (this.inspectionSnapshots.size > this.inspectionSnapshotsMaxEntries) {
      const oldest = this.inspectionSnapshots.keys().next().value
      if (oldest === undefined) break
      this.inspectionSnapshots.delete(oldest)
    }
    try { return await request }
    catch (error) {
      if (this.inspectionSnapshots.get(found.filePath)?.request === request) {
        this.inspectionSnapshots.delete(found.filePath)
      }
      throw error
    }
  }

  private async readInspectionSnapshotForSession(
    sessionId: string,
    filePath: string,
    officialRuntimeEnvs: {
      openAI: Record<string, string> | null
      grok: Record<string, string> | null
    },
  ): Promise<SessionInspectionTranscriptSnapshot | null> {
    // The fold retains the state needed to read only the appended records on the next poll.
    const seed = await this.takeInspectionFoldSeed(filePath)
    const startOffset = seed.offset

    let latestWorkDir: string | null = seed.fold.latestWorkDir
    let latestCwd: string | null = seed.fold.latestCwd
    let repository: PreparedSessionWorkspace['repository'] | undefined = seed.fold.repository
    let worktreeSession: PersistedWorktreeSession | null | undefined = seed.fold.worktreeSession
    let agentProfile: 'standard' | 'lean' = seed.fold.agentProfile ?? 'standard'
    let permissionMode: string | undefined = seed.fold.permissionMode
    let runtimeProviderId: string | null | undefined = seed.fold.runtimeProviderId
    let runtimeModelId: string | undefined = seed.fold.runtimeModelId
    let nativeSessionId: string | undefined = seed.fold.nativeSessionId
    let effortLevel: string | undefined = seed.fold.effortLevel
    let openAIFastMode: boolean | undefined = seed.fold.openAIFastMode
    let customTitle: string | null = seed.fold.customTitle
    let transcriptMessageCount = seed.fold.transcriptMessageCount
    const metadata: TranscriptMetadataSnapshot = seed.fold.metadata
    let additionalDirectories: string[] = seed.fold.additionalDirectories ?? []

    const models = seed.fold.models
    const modelRuntimeHints = seed.fold.modelRuntimeHints
    // Tracks the session-meta values in force as the fold walks the transcript, so each
    // usage record is attributed to the runtime that produced it.
    let currentRuntimeHint: ProviderContextWindowHint = {
      ...(runtimeProviderId !== undefined ? { runtimeProviderId } : {}),
      ...(runtimeModelId ? { runtimeModelId } : {}),
    }
    let totalCostUSD = seed.fold.totalCostUSD
    let totalInputTokens = seed.fold.totalInputTokens
    let totalOutputTokens = seed.fold.totalOutputTokens
    let totalCacheReadInputTokens = seed.fold.totalCacheReadInputTokens
    let totalCacheCreationInputTokens = seed.fold.totalCacheCreationInputTokens
    let totalWebSearchRequests = seed.fold.totalWebSearchRequests
    let hasUnknownModelCost = seed.fold.hasUnknownModelCost
    let firstUsageAt: number | null = seed.fold.firstUsageAt
    let lastUsageAt: number | null = seed.fold.lastUsageAt

    const contextState = seed.fold.contextState
    const usageLedger = seed.fold.usageLedger

    const { consumed: consumedOffset } = await this.streamJsonlFileFrom(filePath, startOffset, (entry) => {
      // Inspection reduces original records, so a record above the semantic read limit
      // cannot be folded in without reporting a partial total as authoritative.
      if (Buffer.byteLength(JSON.stringify(entry)) > HISTORY_SEMANTIC_RECORD_BYTES) {
        throw new ApiError(413, 'Transcript inspection contains records above the semantic read limit', 'HISTORY_INSPECTION_LIMIT')
      }
      if (typeof entry.message?.model === 'string') {
        metadata.model = entry.message.model
      }
      if (typeof entry.cwd === 'string') {
        metadata.cwd = entry.cwd
        latestCwd = normalizeDriveRootPathForPlatform(entry.cwd)
      }
      if (typeof entry.version === 'string') {
        metadata.version = entry.version
      }

      if (entry.type === 'session-meta') {
        if (entry.agentProfile === 'standard' || entry.agentProfile === 'lean') agentProfile = entry.agentProfile
        const record = entry as Record<string, unknown>
        if (record.additionalDirectories !== undefined) additionalDirectories = normalizeAdditionalDirectories(record.additionalDirectories)
        if (typeof record.workDir === 'string') {
          latestWorkDir = normalizeDriveRootPathForPlatform(record.workDir)
        }
        if (
          typeof entry.permissionMode === 'string' &&
          VALID_SESSION_PERMISSION_MODES.has(entry.permissionMode)
        ) {
          permissionMode = entry.permissionMode
        }
        if (record.runtimeProviderId === null || typeof record.runtimeProviderId === 'string') {
          runtimeProviderId = record.runtimeProviderId as string | null
        }
        if (typeof record.runtimeModelId === 'string') {
          runtimeModelId = record.runtimeModelId
        }
        const rawNativeId = typeof record.nativeSessionId === 'string'
          ? record.nativeSessionId
          : typeof record.antigravitySessionId === 'string'
            ? record.antigravitySessionId
            : undefined
        if (rawNativeId && rawNativeId.trim()) {
          nativeSessionId = rawNativeId.trim()
        }
        effortLevel = resolveSessionEffortLevel(record, effortLevel)
        if (typeof record.openAIFastMode === 'boolean') openAIFastMode = record.openAIFastMode
      }

      const candidateRepository = (entry as Record<string, unknown>)?.repository
      if (candidateRepository && typeof candidateRepository === 'object') {
        repository = candidateRepository as PreparedSessionWorkspace['repository']
      }

      if (entry.type === 'worktree-state') {
        if (entry.worktreeSession === null) {
          worktreeSession = null
        } else if (
          entry.worktreeSession &&
          typeof entry.worktreeSession === 'object' &&
          typeof entry.worktreeSession.worktreePath === 'string' &&
          typeof entry.worktreeSession.worktreeName === 'string'
        ) {
          worktreeSession = entry.worktreeSession
        }
      }

      if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') {
        customTitle = entry.customTitle
      }

      if (
        !entry.isMeta &&
        !!resolveEntryMessageRole(entry) &&
        (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system')
      ) {
        transcriptMessageCount += 1
      }

      accumulateTranscriptContext(contextState, entry)

      currentRuntimeHint = this.applyRuntimeContextMetadata(currentRuntimeHint, entry)

      const usage = entry.message?.usage
      const model = entry.message?.model
      if (!usage || typeof model !== 'string') return

      const inputTokens = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0
      const outputTokens = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0
      const cacheReadInputTokens = typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0
      const cacheCreationInputTokens = typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0
      const webSearchRequests = typeof usage.server_tool_use?.web_search_requests === 'number'
        ? usage.server_tool_use.web_search_requests
        : 0

      // Fork-inherited lines are skipped, and the usage objects of a multi-block reply are folded
      // into one running total so only the part not yet counted is billed.
      const increment = claimUsageRecord(entry, usageLedger, {
        inputTokens,
        outputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
        webSearchRequests,
      })
      if (!increment || increment.isEmpty) return

      const canonical = getCanonicalName(model)
      if (!Object.prototype.hasOwnProperty.call(MODEL_COSTS, canonical)) {
        hasUnknownModelCost = true
      }

      const priceTokens = (tokens: Required<PricedTokens>) =>
        calculateUSDCost(model, {
          input_tokens: tokens.inputTokens,
          output_tokens: tokens.outputTokens,
          cache_read_input_tokens: tokens.cacheReadInputTokens,
          cache_creation_input_tokens: tokens.cacheCreationInputTokens,
          server_tool_use: { web_search_requests: tokens.webSearchRequests },
          speed: usage.speed,
        } as Parameters<typeof calculateUSDCost>[1])
      // Billed as cost(running total) - cost(already counted) so a prompt-length tier is decided by
      // the whole reply rather than by whichever fragment arrived last.
      const costUSD =
        priceTokens(increment.total) -
        (increment.previous ? priceTokens(increment.previous) : 0)
      const {
        inputTokens: addedInput,
        outputTokens: addedOutput,
        cacheReadInputTokens: addedCacheRead,
        cacheCreationInputTokens: addedCacheCreation,
        webSearchRequests: addedWebSearch,
      } = increment.delta

      let modelUsage = models.get(model)
      if (!modelUsage) {
        modelUsage = {
          model,
          displayName: canonical,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: 0,
          costDisplay: '$0.0000',
          contextWindow: 0,
          maxOutputTokens: getModelMaxOutputTokens(model).default,
        }
        models.set(model, modelUsage)
        modelRuntimeHints.set(model, { ...currentRuntimeHint })
      }

      modelUsage.inputTokens += addedInput
      modelUsage.outputTokens += addedOutput
      modelUsage.cacheReadInputTokens += addedCacheRead
      modelUsage.cacheCreationInputTokens += addedCacheCreation
      modelUsage.webSearchRequests += addedWebSearch
      modelUsage.costUSD += costUSD
      modelUsage.costDisplay = this.formatCost(modelUsage.costUSD)

      totalCostUSD += costUSD
      totalInputTokens += addedInput
      totalOutputTokens += addedOutput
      totalCacheReadInputTokens += addedCacheRead
      totalCacheCreationInputTokens += addedCacheCreation
      totalWebSearchRequests += addedWebSearch

      if (entry.timestamp) {
        const time = Date.parse(entry.timestamp)
        if (!Number.isNaN(time)) {
          firstUsageAt = firstUsageAt === null ? time : Math.min(firstUsageAt, time)
          lastUsageAt = lastUsageAt === null ? time : Math.max(lastUsageAt, time)
        }
      }
    })

    // Snapshot the fold before the contextWindow lookup below mutates `models`.
    this.storeInspectionFoldState(filePath, consumedOffset, {
      latestWorkDir,
      latestCwd,
      repository,
      worktreeSession,
      additionalDirectories,
      agentProfile,
      permissionMode,
      runtimeProviderId,
      runtimeModelId,
      nativeSessionId,
      effortLevel,
      openAIFastMode,
      customTitle,
      transcriptMessageCount,
      metadata,
      models,
      modelRuntimeHints,
      totalCostUSD,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadInputTokens,
      totalCacheCreationInputTokens,
      totalWebSearchRequests,
      hasUnknownModelCost,
      firstUsageAt,
      lastUsageAt,
      contextState,
      usageLedger,
    })

    const workDir = latestWorkDir || latestCwd || this.desanitizePath(path.basename(path.dirname(filePath))) || process.cwd()
    const launchInfo: SessionLaunchInfo = {
      additionalDirectories,
      filePath: filePath,
      projectDir: path.basename(path.dirname(filePath)),
      workDir,
      repository,
      worktreeSession,
      transcriptMessageCount,
      customTitle,
      agentProfile,
      permissionMode,
      ...(runtimeProviderId !== undefined ? { runtimeProviderId } : {}),
      ...(runtimeModelId ? { runtimeModelId } : {}),
      ...(nativeSessionId ? { nativeSessionId } : {}),
      ...(effortLevel ? { effortLevel } : {}),
      ...(openAIFastMode !== undefined ? { openAIFastMode } : {}),
    }

    for (const modelUsage of models.values()) {
      // Resolve against the runtime that recorded the usage, falling back to the session's
      // latest runtime for a model whose hint predates the transcript's metadata entries.
      modelUsage.contextWindow = await this.getSessionModelContextWindow(
        sessionId,
        modelUsage.model,
        modelRuntimeHints.get(modelUsage.model) ?? launchInfo,
        officialRuntimeEnvs,
      )
    }

    let usage: TranscriptUsageSnapshot | null = models.size === 0
      ? null
      : {
          source: 'transcript' as const,
          totalCostUSD,
          costDisplay: this.formatCost(totalCostUSD),
          hasUnknownModelCost,
          totalAPIDuration: 0,
          // Generation timings live only in the CLI process (and the resume snapshot it
          // writes to project config); a transcript has no per-response span to rebuild
          // them from, so callers must treat 0 as "unknown" rather than "instant".
          totalDecodeDuration: 0,
          totalTtftDuration: 0,
          totalDuration:
            firstUsageAt !== null && lastUsageAt !== null
              ? Math.max(0, lastUsageAt - firstUsageAt)
              : 0,
          totalLinesAdded: 0,
          totalLinesRemoved: 0,
          totalInputTokens,
          totalOutputTokens,
          totalCacheReadInputTokens,
          totalCacheCreationInputTokens,
          totalWebSearchRequests,
          models: Array.from(models.values()),
        }

    // Antigravity ACP persists assistant messages without per-step API usage in the
    // cc-haha transcript (turning off raw character estimation prevents pre-compact
    // bloat and 200K clamping). Read-only fallback to Antigravity's native transcript
    // restores the latest parent-session LLM step and cumulative totals.
    const antigravityNativeUsage = runtimeProviderId === ANTIGRAVITY_PROVIDER_ID &&
      nativeSessionId &&
      !contextState.latestUsage
      ? await readAntigravityTranscriptUsageSummary(nativeSessionId).catch(() => null)
      : null

    let contextEstimate: TranscriptContextEstimate | null = null
    if (antigravityNativeUsage) {
      const isConcreteAntigravityModel = (value: string | undefined): value is string =>
        Boolean(value && value.trim() && value !== ANTIGRAVITY_DEFAULT_MODEL && value !== 'Antigravity')
      const resolvedModel =
        (isConcreteAntigravityModel(runtimeModelId) ? runtimeModelId : undefined)
        ?? (isConcreteAntigravityModel(metadata.model) ? metadata.model : undefined)
        ?? antigravityNativeUsage.latestStep.model
        ?? runtimeModelId
        ?? metadata.model
        ?? 'Antigravity'
      const rawMaxTokens = await this.getSessionModelContextWindow(
        sessionId,
        resolvedModel,
        launchInfo,
        officialRuntimeEnvs,
      )
      contextEstimate = this.buildTranscriptContextEstimate(
        rawMaxTokens,
        {
          model: resolvedModel,
          inputTokens: antigravityNativeUsage.latestStep.inputTokens,
          outputTokens: antigravityNativeUsage.latestStep.outputTokens,
          cacheReadInputTokens: antigravityNativeUsage.latestStep.cacheReadInputTokens,
          cacheCreationInputTokens: antigravityNativeUsage.latestStep.cacheCreationInputTokens,
        },
        contextState.estimatedTokensFromMessages,
        0,
        contextState.transcriptHasMediaInput,
      )
      if (!usage) {
        const totals = antigravityNativeUsage.totals
        usage = {
          source: 'transcript',
          totalCostUSD: 0,
          costDisplay: '$0.00',
          hasUnknownModelCost: true,
          totalAPIDuration: 0,
          totalDecodeDuration: 0,
          totalTtftDuration: 0,
          totalDuration: totals.totalDuration,
          totalLinesAdded: 0,
          totalLinesRemoved: 0,
          totalInputTokens: totals.inputTokens,
          totalOutputTokens: totals.outputTokens,
          totalCacheReadInputTokens: totals.cacheReadInputTokens,
          totalCacheCreationInputTokens: totals.cacheCreationInputTokens,
          totalWebSearchRequests: 0,
          models: [{
            model: resolvedModel,
            displayName: resolvedModel,
            inputTokens: totals.inputTokens,
            outputTokens: totals.outputTokens,
            cacheReadInputTokens: totals.cacheReadInputTokens,
            cacheCreationInputTokens: totals.cacheCreationInputTokens,
            webSearchRequests: 0,
            costUSD: 0,
            costDisplay: '$0.00',
            contextWindow: rawMaxTokens,
            maxOutputTokens: getModelMaxOutputTokens(resolvedModel).default,
          }],
        }
      }
    } else {
      const latestContextUsage = resolveTranscriptContextUsage(contextState)
      contextEstimate = latestContextUsage
        ? this.buildTranscriptContextEstimate(
            await this.getSessionModelContextWindow(sessionId, latestContextUsage.model, launchInfo, officialRuntimeEnvs),
            latestContextUsage,
            contextState.estimatedTokensFromMessages,
            contextState.estimatedTokensAfterUsage + contextState.unreportedOutputTokens,
            contextState.transcriptHasMediaInput,
          )
        : null
    }

    return {
      launchInfo,
      metadata,
      usage,
      contextEstimate,
    }
  }

  // --------------------------------------------------------------------------
  // Public API
  // --------------------------------------------------------------------------

  /** Browse one logical project's history independently of the recent list. */
  listProjectHistory(options: ProjectHistoryOptions): Promise<ProjectHistoryPage> {
    return this.projectHistory.list(options)
  }

  private projectHistoryRevision(): string {
    this.syncSharedMutationEpoch()
    const scope = this.getConfigDir()
    this.prepareSessionListCaches(scope)
    const indexed = this.getUsableIndexMode() === 'on'
    const status = indexed ? this.localIndexGateway.getPublicStatus() : null
    const degradedPlan = indexed ? null : this.getDegradedListPlan()
    return JSON.stringify([scope, this.sessionListCacheGeneration,
      readSessionArchives(scope).revision, readProjectIdentity(scope).revision,
      indexed && (status?.state === 'ready' || status?.state === 'building')
        ? status.lastUpdatedAt
        : degradedPlan
          ? ['degraded', degradedPlan.revision]
          : 'files'])
  }

  private async loadProjectHistoryRows(): Promise<ProjectHistoryRow[]> {
    const scope = this.getConfigDir()
    let indexedRows: IndexedSessionRow[] | null = null
    const indexed = this.getUsableIndexMode() === 'on'
    const degradedPlan = indexed ? null : this.getDegradedListPlan()
    if (indexed || degradedPlan) {
      const status = this.localIndexGateway.getPublicStatus()
      // A building index is usable here: its rows are already project-grouped, which is
      // exactly what this page needs, and waiting for `ready` would scan every transcript.
      if (degradedPlan || status.state === 'ready' || status.state === 'building') {
        try {
          indexedRows = []
          // No await between index pages: a coordinator projection cannot shift
          // the order while this synchronous metadata snapshot is collected.
          for (let offset = 0; ; offset += 500) {
            const page = this.localIndexGateway.listSessions({ limit: 500, offset })
            if (degradedPlan ? !this.degradedListRemainsServable() : !this.indexStatusRemainsUsable()) {
              throw new Error('Index unavailable')
            }
            indexedRows.push(...degradedPlan
              ? page.sessions.filter(row => !degradedPlan.excludedPaths.has(path.resolve(row.transcriptPath)))
              : page.sessions)
            if (offset + page.sessions.length >= page.total) break
            if (page.sessions.length === 0) break
          }
          if (degradedPlan) indexedRows.push(...await this.readExcludedTranscriptRows(degradedPlan, scope))
        } catch {
          this.markIndexReadFailure()
          indexedRows = null
        }
      }
    }
    if (indexedRows === null) {
      // Same rule as listSessions: never scan every JSONL just to fill history.
      if (this.getUsableIndexMode() === 'on') return []
      indexedRows = []
      // Files remain authoritative in off/shadow mode. Summaries are
      // streamed and shared with the existing list cache; messages never load.
      for (const file of await this.discoverSessionFiles(undefined, scope)) {
        try {
          const stat = await fs.stat(file.filePath)
          const summary = await this.getCachedSessionListSummary(file.filePath, file.projectDir, stat, scope)
          if (!summary.isTeamWorker) indexedRows.push({ ...summary, id: file.sessionId, projectPath: file.projectDir, transcriptPath: file.filePath })
        } catch { /* Ignore unreadable transcripts, like the normal list. */ }
      }
    }

    const roots = new Map<string, string | null>()
    const rows: ProjectHistoryRow[] = []
    for (const row of indexedRows) {
      // Thousands of sessions normally share a handful of workspaces. Resolve
      // each candidate once, preserving the same worktree/git boundary as list.
      const candidate = row.worktreeSession?.originalCwd || row.repository?.repoRoot || row.workDir || this.desanitizePath(row.projectPath)
      const key = JSON.stringify([candidate, row.workDir, row.repository?.requestedWorkDir])
      let root = roots.get(key)
      if (!roots.has(key)) {
        root = await this.resolveProjectRootFromSessionMetadata({
          worktreeSession: row.worktreeSession, repository: row.repository,
          workDir: row.workDir, fallbackProjectDir: row.projectPath,
        })
        roots.set(key, root)
      }
      rows.push({ ...row, logicalProjectRoot: root || row.workDir || row.projectPath || 'unknown' })
    }
    return rows
  }

  /** List all sessions, optionally filtered by physical project path. */
  async listSessions(options?: SessionListOptions): Promise<{ sessions: SessionListItem[]; total: number }> {
    const scope = this.getConfigDir()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const archiveRevision = readSessionArchives(scope).revision
      const identityRevision = readProjectIdentity(scope).revision
      const result = await this.listSessionsOnce(options)
      // A storage switch belongs to subsequent requests. Repeating this scan
      // after a switch would replace its original scope with another config's sessions.
      if (scope !== this.getConfigDir() || (archiveRevision === readSessionArchives(scope).revision && identityRevision === readProjectIdentity(scope).revision)) return result
    }
    throw new ApiError(409, 'Session projects or archives changed during loading; retry', 'SESSION_LIST_CHANGED')
  }

  private async listSessionsOnce(options?: SessionListOptions): Promise<{ sessions: SessionListItem[]; total: number }> {
    this.syncSharedMutationEpoch()
    const routingMutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    const hasInvalidPagination = [options?.limit, options?.offset]
      .some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    if (hasInvalidPagination) return this.listSessionsFromFiles(options)

    const indexMode = this.getUsableIndexMode()
    if (indexMode === null) {
      const degradedPlan = this.getDegradedListPlan()
      if (degradedPlan) {
        const degraded = await this.tryListSessionsFromDegradedIndex(options, degradedPlan)
        if (degraded) return degraded
      }
      return this.listSessionsFromFiles(options)
    }

    if (indexMode === 'shadow') {
      const fileResult = await this.listSessionsFromFiles(options)
      if (
        routingMutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch
      ) {
        return this.listSessionsFromFiles(options)
      }
      let status: LocalIndexStatus
      try {
        status = this.localIndexGateway.getPublicStatus()
      } catch {
        this.markIndexReadFailure()
        return fileResult
      }
      if (status.state !== 'ready') return fileResult
      const indexedResult = await this.tryListSessionsFromIndex(options, true)
      if (
        routingMutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch
      ) {
        return this.listSessionsFromFiles(options)
      }
      if (indexedResult) {
        this.recordShadowComparisonIfNeeded(
          this.compareSessionLists(fileResult, indexedResult),
        )
      }
      return fileResult
    }

    return await this.tryListSessionsFromIndex(options) ?? this.listSessionsFromFiles(options)
  }

  private readArchiveFilteredIndexPage(options: SessionListOptions): { sessions: IndexedSessionRow[]; total: number } {
    const archiveIds = readSessionArchives(this.getConfigDir()).ids
    if (archiveIds.size === 0) return options.archived
      ? { sessions: [], total: 0 }
      : this.localIndexGateway.listSessions(options)
    const offset = options.offset ?? 0
    const limit = options.limit ?? 50
    const sessions: IndexedSessionRow[] = []
    let total = 0
    // Filter cheap index metadata before paginating. Only the returned page is
    // hydrated; archiving cannot turn a 20-row request into a transcript scan.
    for (let pageOffset = 0; ; pageOffset += 500) {
      const page = this.localIndexGateway.listSessions({ project: options.project, offset: pageOffset, limit: 500 })
      for (const row of page.sessions) {
        if (archiveIds.has(row.id) !== Boolean(options.archived)) continue
        if (total >= offset && sessions.length < limit) sessions.push(row)
        total += 1
      }
      if (page.sessions.length === 0 || pageOffset + page.sessions.length >= page.total) break
    }
    return { sessions, total }
  }

  isSessionArchived(sessionId: string): boolean {
    return readSessionArchives(this.getConfigDir()).ids.has(sessionId)
  }

  listArchivedSessionIds(): string[] {
    return [...readSessionArchives(this.getConfigDir()).ids]
  }

  async setSessionArchived(sessionId: string, archived: boolean, assertIdle: () => void = () => {}): Promise<void> {
    const scope = this.getConfigDir()
    await withSessionArchiveLock(scope, async () => {
      const found = await this.findSessionFile(sessionId)
      if (!found) throw ApiError.notFound(`Session not found: ${sessionId}`)
      if (scope !== this.getConfigDir()) throw ApiError.conflict('Session storage changed; retry')
      // No asynchronous boundary between the final check and the atomic state
      // write. Cleanup cannot remove the file checked under the same lock.
      if (archived) assertIdle()
      writeSessionArchive(scope, sessionId, archived)
      this.invalidateSessionListCache()
    })
  }

  listPinnedSessionIds(): string[] {
    return [...readPinnedSessionIds(this.getConfigDir()).orderedIds]
  }

  async setSessionPinned(
    sessionId: string,
    pinned: boolean,
    options?: { replaceSessionId?: string },
  ): Promise<string[]> {
    const scope = this.getConfigDir()
    const preferencesService = new DesktopUiPreferencesService(scope)
    const pinnedSessionIds = await preferencesService.setSessionPinned(sessionId, pinned, {
      replaceSessionId: options?.replaceSessionId,
      beforeWrite: async () => {
        if (!pinned) return
        const found = await this.findSessionFile(sessionId)
        if (!found) {
          throw ApiError.notFound(`Session not found: ${sessionId}`)
        }
        if (scope !== this.getConfigDir()) {
          throw ApiError.conflict('Session storage changed; retry')
        }
      },
    })
    this.invalidateSessionListCache()
    return pinnedSessionIds
  }

  private async listSessionsFromFiles(options?: SessionListOptions): Promise<{ sessions: SessionListItem[]; total: number }> {
    this.syncSharedMutationEpoch()
    const scope = this.getConfigDir()
    this.prepareSessionListCaches(scope)
    const cacheKey = this.sessionListCacheKey(options, scope)
    const cached = this.sessionListCache.get(cacheKey)
    if (cached) {
      this.touchSessionListCacheEntry(cacheKey, cached)
      return this.cloneSessionListResult(cached.result)
    }

    const cacheGeneration = this.sessionListCacheGeneration
    const sharedMutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    const requestKey = `${cacheGeneration}:${sharedMutationEpoch}:${cacheKey}`
    const inFlight = this.sessionListRequests.get(requestKey)
    if (inFlight) {
      return this.cloneSessionListResult(await inFlight)
    }

    const request = this.loadSessionList(
      options,
      cacheKey,
      cacheGeneration,
      sharedMutationEpoch,
      scope,
    )
    this.sessionListRequests.set(requestKey, request)
    try {
      return this.cloneSessionListResult(await request)
    } finally {
      if (this.sessionListRequests.get(requestKey) === request) {
        this.sessionListRequests.delete(requestKey)
      }
    }
  }

  private async tryListSessionsFromIndex(options?: SessionListOptions, requireReady = false): Promise<{ sessions: SessionListItem[]; total: number } | null> {
    const indexedMutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    try {
      const indexedPage = this.readArchiveFilteredIndexPage({
        ...(options?.project
          ? {
              project: this.sanitizePath(
                normalizeDriveRootPathForPlatform(options.project),
              ),
            }
          : {}),
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        ...(options?.offset !== undefined ? { offset: options.offset } : {}),
        archived: options?.archived,
      })
      if (!this.indexStatusRemainsUsable()) {
        this.markIndexReadFailure()
        return null
      }

      const status = this.localIndexGateway.getPublicStatus()
      if (requireReady && status.state !== 'ready') return null
      // An empty page while building is not authoritative, but it must not fall through to
      // a full JSONL scan either: the sidebar already renders an empty building page as
      // loading, and scanning every transcript there is the cost this route exists to avoid.
      if (indexedPage.sessions.length === 0) {
        // A usable index owns empty pages too (including an exhausted offset,
        // a zero limit or a project without matches). Scanning history cannot
        // fill those pages and makes a cold empty query parse every transcript.
        return { sessions: [], total: indexedPage.total }
      }
      // A partial page while building is served as-is rather than merged with a file scan:
      // the rows that are indexed are correct, and the sidebar fills in as the build
      // progresses. Falling back here would re-read every transcript on each poll.

      const pathExists = this.createCachedPathExists(targetPath =>
        this.pathExistsForSessionList(targetPath))
      const projectsRoot = indexedPage.sessions.length > 0
        ? await fs.realpath(this.getProjectsDir())
        : null
      // Drop a single stale or unreadable row rather than abandoning the whole page and
      // scanning every transcript: one bad row must not cost the index route its win.
      // Hydrate concurrently: each row triggers several awaited fs calls (realpath,
      // stat, pathExists) that were previously serialized per row, so a 50-row page
      // paid 150-200 sequential disk hits. pathExists is already a Promise-caching
      // memoizer built for concurrent use, and per-row try/catch preserves the
      // drop-one-row semantics. Promise.all preserves the index page's order.
      const sessions = (await Promise.all(
        indexedPage.sessions.map(async (row): Promise<SessionListItem | null> => {
          try {
            await this.validateIndexedTranscriptPath(
              row.transcriptPath,
              row.projectPath,
              row.id,
              projectsRoot!,
            )
            return await this.hydrateIndexedSession(row, pathExists, this.isSessionArchived(row.id))
          } catch {
            return null
          }
        }),
      )).filter((session): session is SessionListItem => session !== null)
      if (
        indexedMutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch
      ) {
        return null
      }
      if (sessions.length === 0) {
        return status.state === 'building'
          ? { sessions: [], total: indexedPage.total }
          : null
      }
      return { sessions, total: indexedPage.total }
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  /**
   * The index page for a degraded snapshot: every index row except the
   * excluded transcripts, plus those transcripts summarized from disk, merged
   * in the index's own order before paginating.
   */
  private async tryListSessionsFromDegradedIndex(
    options: SessionListOptions | undefined,
    plan: DegradedListPlan,
  ): Promise<{ sessions: SessionListItem[]; total: number } | null> {
    const mutationEpoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    const scope = this.getConfigDir()
    this.prepareSessionListCaches(scope)
    const project = options?.project
      ? this.sanitizePath(normalizeDriveRootPathForPlatform(options.project))
      : undefined
    try {
      const rows: IndexedSessionRow[] = []
      for (let offset = 0; ; offset += 500) {
        const page = this.localIndexGateway.listSessions({
          ...(project !== undefined ? { project } : {}),
          limit: 500,
          offset,
        })
        if (!this.degradedListRemainsServable()) {
          this.markIndexReadFailure()
          return null
        }
        rows.push(...page.sessions.filter(row => !plan.excludedPaths.has(path.resolve(row.transcriptPath))))
        if (offset + page.sessions.length >= page.total || page.sessions.length === 0) break
      }
      rows.push(...await this.readExcludedTranscriptRows(plan, scope, project))
      if (rows.length === 0) return null
      const archiveIds = readSessionArchives(scope).ids
      const visibleRows = rows.filter(row => archiveIds.has(row.id) === Boolean(options?.archived))
      visibleRows.sort(compareIndexedListRows)

      // Same defaults as the index and file lists.
      const offset = options?.offset ?? 0
      const limit = options?.limit ?? 50
      const sessions: SessionListItem[] = []
      const pathExists = this.createCachedPathExists()
      const projectsRoot = await fs.realpath(this.getProjectsDir())
      for (const row of visibleRows.slice(offset, offset + limit)) {
        try {
          await this.validateIndexedTranscriptPath(row.transcriptPath, row.projectPath, row.id, projectsRoot)
          sessions.push(await this.hydrateIndexedSession(row, pathExists, Boolean(options?.archived)))
        } catch {
          // Drop a single stale/unreadable row, like the healthy index list.
        }
      }
      if (mutationEpoch !== getSharedSessionMutationState(this.localIndexGateway).epoch) return null
      if (sessions.length === 0 && visibleRows.length > 0) return null
      return { sessions, total: visibleRows.length }
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  /**
   * A source the index has not read to the end (it is past the source-size
   * ceiling) keeps the runtime of its last projected session-meta. Desktop
   * applies list runtimes to open sessions, so a stale value here silently
   * switches the session back to an old provider/model. Returns the best
   * runtime known right now and queues a background fold of the unread tail
   * onto the row; never reads the transcript itself. A pending source can sit
   * hundreds of MB behind (a cold cache after a restart, several oversized
   * transcripts at once), and folding that tail is this file's only disk
   * read -- doing it inline here blocked the whole sidebar list for tens of
   * seconds per request. See docs/FORK_CUSTOMIZATIONS.md (oversized-transcript
   * runtime overlay entry, 2026-12-19 update).
   */
  private overlayUnindexedRuntime(row: IndexedSessionRow): IndexedSessionRow {
    const progress = this.localIndexGateway.getSourceProgress?.(row.transcriptPath)
    if (!progress || progress.state !== 'pending') return row
    const filePath = row.transcriptPath
    const base: RuntimeOverlay = {
      runtimeProviderId: row.runtimeProviderId,
      runtimeModelId: row.runtimeModelId,
      effortLevel: row.effortLevel,
      thinkingEnabled: row.thinkingEnabled,
      openAIFastMode: row.openAIFastMode,
    }
    const cached = this.unindexedRuntimeCache.get(filePath)
    const overlay = cached && cached.indexedBytes === progress.indexedBytes ? cached.overlay : base
    this.queueUnindexedRuntimeRefresh(filePath, base)
    return { ...row, ...overlay }
  }

  /** Queues `filePath` for `refreshUnindexedRuntimeOverlay`, de-duped; cheap enough to call on every hydrate. */
  private queueUnindexedRuntimeRefresh(filePath: string, base: RuntimeOverlay): void {
    const alreadyQueuedOrRunning = this.overlayRefreshBase.has(filePath)
    this.overlayRefreshBase.set(filePath, base)
    if (alreadyQueuedOrRunning) return
    this.overlayRefreshQueue.push(filePath)
    void this.drainOverlayRefreshQueue()
  }

  /**
   * Strictly serial: one transcript at a time, yielding a full tick between
   * files, so a burst of oversized pending sources (several at once after a
   * cold start) never monopolizes the event loop back-to-back the way the
   * inline version used to.
   */
  private async drainOverlayRefreshQueue(): Promise<void> {
    if (this.overlayRefreshRunning) return
    this.overlayRefreshRunning = true
    try {
      let filePath: string | undefined
      while ((filePath = this.overlayRefreshQueue.shift()) !== undefined) {
        const base = this.overlayRefreshBase.get(filePath)
        this.overlayRefreshBase.delete(filePath)
        if (base) await this.refreshUnindexedRuntimeOverlay(filePath, base)
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    } finally {
      this.overlayRefreshRunning = false
    }
  }

  /** Folds the unread tail into `unindexedRuntimeCache`; only ever called off the request path. */
  private async refreshUnindexedRuntimeOverlay(filePath: string, base: RuntimeOverlay): Promise<void> {
    try {
      const progress = this.localIndexGateway.getSourceProgress?.(filePath)
      if (!progress || progress.state !== 'pending') {
        this.unindexedRuntimeCache.delete(filePath)
        return
      }
      const cached = this.unindexedRuntimeCache.get(filePath)
      const handle = await fs.open(filePath, 'r')
      try {
        const stat = await handle.stat()
        const identity = `${stat.dev}:${stat.ino}`
        if (stat.size <= progress.indexedBytes) {
          this.unindexedRuntimeCache.set(filePath, { identity, indexedBytes: progress.indexedBytes, end: progress.indexedBytes, overlay: base })
          return
        }
        const resume = cached &&
          cached.identity === identity &&
          cached.indexedBytes === progress.indexedBytes &&
          cached.end <= stat.size
        const floor = resume ? cached.end : progress.indexedBytes
        if (resume && floor === stat.size) return
        const folded = await foldTrailingRuntime(handle, floor, stat.size, resume ? cached.overlay : base)
        this.unindexedRuntimeCache.set(filePath, { identity, indexedBytes: progress.indexedBytes, end: folded.end, overlay: folded.overlay })
      } finally {
        await handle.close()
      }
    } catch {
      // Transient read/open failure, or the transcript changed mid-fold: leave the
      // cache untouched and let the next hydrate of this path queue a fresh attempt.
    }
  }

  /**
   * Test-only: resolves once every queued/in-flight overlay refresh has
   * settled. Production code never awaits this -- the whole point of the
   * queue is that a request never waits on it.
   */
  private async overlayRefreshSettled(): Promise<void> {
    while (this.overlayRefreshRunning || this.overlayRefreshQueue.length > 0 || this.overlayRefreshBase.size > 0) {
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }

  private async hydrateIndexedSession(
    indexedRow: IndexedSessionRow,
    pathExists = (targetPath: string | null) => this.pathExists(targetPath),
    archived = this.isSessionArchived(indexedRow.id),
  ): Promise<SessionListItem> {
    const row = this.overlayUnindexedRuntime(indexedRow)
    const workDir = row.workDir
    const projectRoot = await this.resolveProjectRootFromSessionMetadata({
      worktreeSession: row.worktreeSession,
      repository: row.repository,
      workDir,
      fallbackProjectDir: row.projectPath,
    })
    const { workDirExists, workspaceState } = await this.resolveWorkspaceAvailability({
      workDir,
      projectRoot,
      worktreeSession: row.worktreeSession,
      repository: row.repository,
      pathExists,
    })
    return {
      id: row.id,
      ...(archived ? { archived: true } : {}),
      title: row.title,
      createdAt: row.createdAt,
      modifiedAt: row.modifiedAt,
      messageCount: row.messageCount,
      projectPath: row.projectPath,
      filePath: row.transcriptPath,
      projectRoot,
      workDir,
      workDirExists,
      workspaceState,
      agentProfile: row.agentProfile ?? 'standard',
      permissionMode: row.permissionMode,
      ...(row.runtimeProviderId !== undefined
        ? { runtimeProviderId: row.runtimeProviderId }
        : {}),
      ...(row.runtimeModelId ? { runtimeModelId: row.runtimeModelId } : {}),
      ...(row.effortLevel ? { effortLevel: row.effortLevel } : {}),
      ...(row.thinkingEnabled !== undefined
        ? { thinkingEnabled: row.thinkingEnabled }
        : {}),
      ...(row.openAIFastMode !== undefined ? { openAIFastMode: row.openAIFastMode } : {}),
    }
  }

  private compareSessionLists(
    fileResult: { sessions: SessionListItem[]; total: number },
    indexedResult: { sessions: SessionListItem[]; total: number },
  ): SessionListShadowComparison {
    const fieldHashes: SessionListShadowComparison['fieldHashes'] = []
    const fields: Array<keyof SessionListItem> = [
      'id',
      'title',
      'createdAt',
      'modifiedAt',
      'messageCount',
      'projectPath',
      'filePath',
      'projectRoot',
      'workDir',
      'workDirExists',
      'workspaceState',
      'agentProfile',
      'permissionMode',
      'runtimeProviderId',
      'runtimeModelId',
      'effortLevel',
      'thinkingEnabled',
      'openAIFastMode',
    ]
    const hash = (value: unknown): string => createHash('sha256')
      .update(JSON.stringify(value) ?? 'undefined')
      .digest('hex')
    const rowCount = Math.max(fileResult.sessions.length, indexedResult.sessions.length)
    let differenceCount = fileResult.total === indexedResult.total ? 0 : 1
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
      for (const field of fields) {
        const fileSession = fileResult.sessions[rowIndex]
        const indexedSession = indexedResult.sessions[rowIndex]
        const fileField = {
          present: fileSession !== undefined && Object.hasOwn(fileSession, field),
          value: fileSession?.[field],
        }
        const indexedField = {
          present: indexedSession !== undefined && Object.hasOwn(indexedSession, field),
          value: indexedSession?.[field],
        }
        if (JSON.stringify(fileField) === JSON.stringify(indexedField)) continue
        differenceCount += 1
        if (fieldHashes.length < 16) {
          fieldHashes.push({
            field: `session_${rowIndex}.${field}`,
            fileHash: hash(fileField),
            indexedHash: hash(indexedField),
          })
        }
      }
    }
    return {
      matched: differenceCount === 0,
      fileTotal: fileResult.total,
      indexedTotal: indexedResult.total,
      fileCount: fileResult.sessions.length,
      indexedCount: indexedResult.sessions.length,
      differenceCount,
      fieldHashes,
    }
  }

  private recordShadowComparisonIfNeeded(comparison: SessionListShadowComparison): void {
    const signature = createHash('sha256')
      .update(JSON.stringify(comparison))
      .digest('hex')
    if (signature === this.lastShadowComparisonSignature) return
    const now = this.now()
    if (now - this.lastShadowComparisonRecordedAt < this.shadowComparisonMinIntervalMs) return
    this.lastShadowComparisonSignature = signature
    this.lastShadowComparisonRecordedAt = now
    this.recordShadowComparison(comparison)
  }

  private async loadSessionList(
    options: SessionListOptions | undefined,
    cacheKey: string,
    cacheGeneration: number,
    sharedMutationEpoch: number,
    scope: string,
  ): Promise<{ sessions: SessionListItem[]; total: number }> {
    const archiveIds = readSessionArchives(scope).ids
    const sessionFiles = (await this.discoverSessionFiles(options?.project, scope))
      .filter(file => archiveIds.has(file.sessionId) === Boolean(options?.archived))
    if (!options?.project && this.activeSessionListCacheScope === scope) {
      const discoveredPaths = new Set(sessionFiles.map(file => file.filePath))
      for (const filePath of this.sessionListSummaryCache.keys()) {
        if (!discoveredPaths.has(filePath)) this.sessionListSummaryCache.delete(filePath)
      }
    }
    const filesWithStats = (await Promise.all(sessionFiles.map(async (sessionFile) => {
      try {
        return {
          ...sessionFile,
          stat: await fs.stat(sessionFile.filePath),
        }
      } catch {
        return null
      }
    }))).filter((item): item is NonNullable<typeof item> => item !== null)

    const summarizedFiles: Array<{
      filePath: string
      projectDir: string
      sessionId: string
      stat: Stats
      summary: SessionListSummary
    }> = []
    for (const item of filesWithStats) {
      try {
        const summary = await this.getCachedSessionListSummary(item.filePath, item.projectDir, item.stat, scope)
        if (!summary.isTeamWorker) summarizedFiles.push({ ...item, summary })
      } catch {
        // Skip unreadable files
      }
    }

    summarizedFiles.sort((a, b) => {
      const modifiedAtDifference =
        Date.parse(b.summary.modifiedAt) - Date.parse(a.summary.modifiedAt)
      if (modifiedAtDifference !== 0) return modifiedAtDifference
      const sessionIdDifference = a.sessionId.localeCompare(b.sessionId)
      return sessionIdDifference || a.filePath.localeCompare(b.filePath)
    })

    const total = summarizedFiles.length
    const offset = options?.offset ?? 0
    const limit = options?.limit ?? 50
    const paginatedFiles = summarizedFiles.slice(offset, offset + limit)

    // Build session list items with metadata from file stats & a streaming
    // transcript summary. Keep this sequential so large JSONL files are not
    // loaded into memory concurrently by the sidebar's frequent refresh.
    const items: SessionListItem[] = []
    const pathExists = this.createCachedPathExists()
    for (const { filePath, projectDir, sessionId, summary } of paginatedFiles) {
      try {
        const workDir = summary.workDir
        const projectRoot = await this.resolveProjectRootFromSessionMetadata({
          worktreeSession: summary.worktreeSession,
          repository: summary.repository,
          workDir,
          fallbackProjectDir: projectDir,
        })
        const { workDirExists, workspaceState } = await this.resolveWorkspaceAvailability({
          workDir,
          projectRoot,
          worktreeSession: summary.worktreeSession,
          repository: summary.repository,
          pathExists,
        })

        items.push({
          id: sessionId,
          ...(archiveIds.has(sessionId) ? { archived: true } : {}),
          title: summary.title,
          createdAt: summary.createdAt,
          modifiedAt: summary.modifiedAt,
          messageCount: summary.messageCount,
          projectPath: projectDir,
          filePath,
          projectRoot,
          workDir,
          workDirExists,
          workspaceState,
          agentProfile: summary.agentProfile ?? 'standard',
          permissionMode: summary.permissionMode,
          ...(summary.runtimeProviderId !== undefined
            ? { runtimeProviderId: summary.runtimeProviderId }
            : {}),
          ...(summary.runtimeModelId ? { runtimeModelId: summary.runtimeModelId } : {}),
          ...(summary.effortLevel ? { effortLevel: summary.effortLevel } : {}),
          ...(summary.thinkingEnabled !== undefined
            ? { thinkingEnabled: summary.thinkingEnabled }
            : {}),
          ...(summary.openAIFastMode !== undefined ? { openAIFastMode: summary.openAIFastMode } : {}),
        })
      } catch {
        // Skip unreadable files
      }
    }

    const result = { sessions: items, total }
    if (
      cacheGeneration === this.sessionListCacheGeneration &&
      sharedMutationEpoch === getSharedSessionMutationState(this.localIndexGateway).epoch &&
      this.activeSessionListCacheScope === scope
    ) {
      this.sessionListCache.set(cacheKey, {
        expiresAt: this.now() + this.sessionListCacheTtlMs,
        result: this.cloneSessionListResult(result),
      })
      this.enforceSessionListCacheCapacity()
    }
    return result
  }

  /** Resolve one session's list metadata without materializing its messages. */
  async getSessionSummary(sessionId: string): Promise<SessionListItem | null> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      return side && !side.closed ? sideChatSummary(side) : null
    }
    this.syncSharedMutationEpoch()
    const scope = this.getConfigDir()
    this.prepareSessionListCaches(scope)
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    try {
      const { filePath, projectDir } = found
      const stat = await fs.stat(filePath)
      const summary = await this.getCachedSessionListSummary(filePath, projectDir, stat, scope)
      return await this.hydrateIndexedSession({
        ...summary,
        id: sessionId,
        projectPath: projectDir,
        transcriptPath: filePath,
      })
    } catch (error) {
      if (isENOENT(error)) return null
      throw error
    }
  }

  /**
   * Get full session detail including all messages.
   */
  async getSession(sessionId: string, options?: SessionMessagesOptions): Promise<SessionDetail | null> {
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    const { filePath, projectDir } = found
    const stat = await fs.stat(filePath)
    const entries = await this.readJsonlFile(filePath)

    const rootMessages = this.entriesToMessages(entries)
    const messages = options?.includeSubagents === false
      ? rootMessages
      : (await this.appendSubagentToolMessages(projectDir, sessionId, rootMessages)).messages
    const title = this.extractTitle(entries)
    const workDir = this.resolveWorkDirFromEntries(entries, projectDir)
    const agentProfile = entries.filter(e => e.type === 'session-meta' && (e.agentProfile === 'standard' || e.agentProfile === 'lean')).at(-1)?.agentProfile ?? 'standard'
    const permissionMode = this.resolvePermissionModeFromEntries(entries)
    const launchInfo = await this.getSessionLaunchInfo(sessionId)
    const projectRoot = await this.resolveProjectRootFromEntries(entries, workDir, projectDir)
    const worktreeSession = this.resolveWorktreeSessionFromEntries(entries)
    const repository = this.resolveRepositoryFromEntries(entries)
    const { workDirExists, workspaceState } = await this.resolveWorkspaceAvailability({
      workDir,
      projectRoot,
      worktreeSession,
      repository,
    })

    let createdAt = stat.birthtime.toISOString()
    for (const e of entries) {
      if (e.timestamp) {
        createdAt = e.timestamp
        break
      }
    }

    return {
      id: sessionId,
      title,
      ...(this.isSessionArchived(sessionId) ? { archived: true } : {}),
      createdAt,
      modifiedAt: this.resolveTranscriptModifiedAtFromEntries(entries) ?? stat.mtime.toISOString(),
      messageCount: messages.length,
      projectPath: projectDir,
      filePath,
      projectRoot,
      workDir,
      workDirExists,
      workspaceState,
      agentProfile,
      permissionMode,
      ...(launchInfo?.runtimeProviderId !== undefined
        ? { runtimeProviderId: launchInfo.runtimeProviderId }
        : {}),
      ...(launchInfo?.runtimeModelId ? { runtimeModelId: launchInfo.runtimeModelId } : {}),
      ...(launchInfo?.effortLevel ? { effortLevel: launchInfo.effortLevel } : {}),
      ...(launchInfo?.thinkingEnabled !== undefined
        ? { thinkingEnabled: launchInfo.thinkingEnabled }
        : {}),
      messages,
    }
  }

  /**
   * Get only the messages for a session (lighter than full detail).
   */
  async getSessionMessages(
    sessionId: string,
    options?: SessionMessagesOptions,
  ): Promise<MessageEntry[]> {
    return (await this.getSessionMessagesWithEvidence(sessionId, options)).messages
  }

  /**
   * Whole-transcript history plus notifications, coalescing overlapping callers.
   */
  async getSessionHistory(sessionId: string): Promise<{
    messages: MessageEntry[]
    taskNotifications: SessionTaskNotification[]
  }> {
    const key = this.memorySessionKey(sessionId)
    const existing = this.sessionHistoryRequests.get(key)
    if (existing) return existing
    const request = (async () => {
      const found = await this.findSessionFile(sessionId)
      if (!found) {
        if (this.memoryLaunchInfo.has(key) || this.knownSessionKeys.has(key)) {
          return { messages: [], taskNotifications: [] }
        }
        throw ApiError.notFound(`Session not found: ${sessionId}`)
      }
      const entries = await this.readJsonlFile(found.filePath)
      return {
        messages: this.entriesToMessages(entries),
        taskNotifications: this.taskNotificationsFromEntries(entries),
      }
    })()
    this.sessionHistoryRequests.set(key, request)
    try {
      return await request
    } finally {
      if (this.sessionHistoryRequests.get(key) === request) {
        this.sessionHistoryRequests.delete(key)
      }
    }
  }

  /**
   * Read HTTP history and notifications together without merging child payloads.
   *
   * Re-ported from upstream: the desktop history API pages the transcript rather than
   * loading it whole, so the fork's `getSessionMessages` path cannot serve it.
   */
  async getSessionHistoryRecovery(sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SessionHistoryRecovery> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      if (!side || side.closed) throw ApiError.notFound('Side chat expired')
      return { sourceVersion: 'ephemeral', status: 'ready', messages: [], taskNotifications: [], tokenUsage: null, omittedRecords: 0 }
    }
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      const key = this.memorySessionKey(sessionId)
      if (this.memoryLaunchInfo.has(key) || this.knownSessionKeys.has(key)) {
        return { sourceVersion: 'memory', status: 'ready', messages: [], taskNotifications: [], tokenUsage: null, omittedRecords: 0 }
      }
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }
    if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
    const stat = await fs.stat(found.filePath, { bigint: true })
    const version = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
    const cacheKey = this.memorySessionKey(sessionId)
    const cached = this.historyRecoveryCache.get(cacheKey)
    if (cached?.signature === version) {
      // Refresh recency so the cap evicts the least recently used session.
      this.historyRecoveryCache.delete(cacheKey)
      this.historyRecoveryCache.set(cacheKey, cached)
      return cached.request
    }
    const inFlight = this.historyRecoveryRequests.get(cacheKey)
    if (inFlight) {
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
      return inFlight
    }
    const request = this.recoverSessionHistoryIntoCache(found.filePath, cacheKey)
    this.historyRecoveryRequests.set(cacheKey, request)
    try {
      return await request
    } finally {
      if (this.historyRecoveryRequests.get(cacheKey) === request) {
        this.historyRecoveryRequests.delete(cacheKey)
      }
    }
  }

  /**
   * Run one recovery pass and put it in the snapshot cache. The pass reads the
   * transcript without the caller's abort signal: a shared in-flight request
   * must not die because the one caller that triggered it was cancelled —
   * concurrent callers hold the same promise, and the result stays cached.
   */
  private async recoverSessionHistoryIntoCache(filePath: string, cacheKey: string): Promise<SessionHistoryRecovery> {
    const recovery = await recoverBoundedSessionHistory({
      filePath,
      toMessage: (entry, owner) => {
        const raw = entry as RawEntry
        const goal = this.goalLocalCommandEntryToMessage(raw)
        if (goal) return goal
        if (!this.isVisibleTranscriptMessageEntry(raw)) return null
        return this.entryToMessage(raw, owner)
      },
      notifications: entry => this.taskNotificationsFromEntries([entry as RawEntry]),
    })
    this.historyRecoveryCache.delete(cacheKey)
    this.historyRecoveryCache.set(cacheKey, { signature: recovery.sourceVersion, request: Promise.resolve(recovery) })
    while (this.historyRecoveryCache.size > this.historyRecoveryCacheMaxEntries) {
      const oldest = this.historyRecoveryCache.keys().next().value
      if (oldest === undefined) break
      this.historyRecoveryCache.delete(oldest)
    }
    return recovery
  }

  /**
   * Paged transcript read for the desktop history API (re-ported from upstream).
   */
  async getSessionHistoryPage(sessionId: string, options: {
    cursor?: string; limit?: number; signal?: AbortSignal; full?: boolean; projectContext?: boolean
    /** Replace tool-result image bytes with references and page by the projected size. */
    mediaRefs?: boolean
  } = {}): Promise<{
    messages: MessageEntry[]
    taskNotifications: SessionTaskNotification[]
    page: HistoryPageInfo
  }> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      if (!side || side.closed) throw ApiError.notFound('Side chat expired')
      return { messages: [], taskNotifications: [], page: { nextCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'ephemeral', scannedBytes: 0, omittedOversizedEntries: 0 } }
    }
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      const key = this.memorySessionKey(sessionId)
      if (this.memoryLaunchInfo.has(key) || this.knownSessionKeys.has(key)) {
        return { messages: [], taskNotifications: [], page: { nextCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'memory', scannedBytes: 0, omittedOversizedEntries: 0 } }
      }
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }
    const mediaRefs = options.mediaRefs === true && !options.full
    const result = await readBoundedHistoryPage(found.filePath, mediaRefs ? {
      ...options,
      measure: measureEntryWithMediaRefs,
      ...(options.limit !== undefined ? { budget: { records: options.limit, rows: options.limit, bytes: 2 * 1024 * 1024 } } : {}),
    } : options)
    // A referenced-session read only needs the records on this page. Building the
    // ownership index scans the transcript from the start, which is what stalls the
    // shared server while a model pages backward.
    const projection = options.projectContext === false
      ? { entries: result.entries.map(item => item.entry as RawEntry), contextScanBytes: 0 }
      : await this.projectHistoryPageEntries(found.filePath, result, options.signal)
    const entries = result.entries.map(item => item.entry as RawEntry)
    const messages = this.entriesToMessages(projection.entries)
    const response = {
      messages: mediaRefs ? messages.map(message => projectMessageMedia(message, sessionId)) : messages,
      taskNotifications: this.taskNotificationsFromEntries(entries),
      page: { ...result.page, contextScanBytes: projection.contextScanBytes },
    }
    // The full-history path is already bounded by the reader's own byte budget, so
    // only the single-record page path needs the "one oversized record" envelope check.
    if (!options.full && Buffer.byteLength(JSON.stringify(response)) > 2 * HISTORY_SEMANTIC_RECORD_BYTES + HISTORY_PAGE_BYTES) {
      throw new ApiError(413, 'History page exceeded its response budget', 'HISTORY_PAGE_TOO_LARGE')
    }
    return response
  }

  private async projectHistoryPageEntries(filePath: string, result: Awaited<ReturnType<typeof readBoundedHistoryPage>>, signal?: AbortSignal, includeUnownedSidechains = false): Promise<{ entries: RawEntry[]; contextScanBytes: number }> {
    const context = await readHistoryContexts({
      filePath,
      sourceVersion: result.page.sourceVersion,
      offsets: result.entries.map(item => item.byteStart),
      signal,
      includeUnownedSidechains,
      agentToolId: raw => this.extractAgentToolUseId(raw as RawEntry),
    })
    const visibleEntries = result.entries.flatMap(item => {
      const state = context.contexts.get(item.byteStart)!
      if (state.hidden && !this.isGoalLocalCommandEntry(item.entry as RawEntry)) return []
      return [{ ...item.entry, ...(state.owner ? { parent_tool_use_id: state.owner } : {}) } as RawEntry]
    })
    return { entries: visibleEntries, contextScanBytes: context.scannedBytes }
  }

  /**
   * Project-grouped sidebar previews (re-ported from upstream).
   */
  listProjectPreviews(perProjectLimit?: number): Promise<ProjectSessionPreviews> {
    return this.projectHistory.listPreviews(perProjectLimit)
  }

  /**
   * Metadata-only index row for a session, or null when the index cannot serve it.
   */
  getIndexedSessionMetaById(sessionId: string): {
    title: string
    modifiedAt: string
    projectPath: string
    workDir: string | null
  } | null {
    if (this.getUsableIndexMode() !== 'on') return null
    try {
      const row = this.localIndexGateway.getSession?.(sessionId) ?? null
      if (!row || !this.indexStatusRemainsUsable()) return null
      return {
        title: row.title,
        modifiedAt: row.modifiedAt,
        projectPath: row.projectPath,
        workDir: row.workDir,
      }
    } catch {
      this.markIndexReadFailure()
      return null
    }
  }

  /** Metadata-only suggestions for the composer, served from the index when it is usable. */
  getSessionSuggestionMetadata(sessionIds: string[]): Array<{ id: string; title: string; workDir: string | null; projectPath: string; modifiedAt: string }> {
    this.syncSharedMutationEpoch()
    if (this.getUsableIndexMode() !== 'on') return []
    try {
      const rows = this.localIndexGateway.getSessionSuggestionMetadata?.(sessionIds.slice(0, 100)) ?? []
      if (!this.indexStatusRemainsUsable()) return []
      return rows.map(({ id, title, workDir, projectPath, modifiedAt }) => ({ id, title, workDir, projectPath, modifiedAt }))
    } catch { this.markIndexReadFailure(); return [] }
  }

  /** Metadata-only reference lookup: no per-result transcript or workspace hydration. */
  async searchSessionMetadata(query: string, options: { limit?: number; offset?: number; signal?: AbortSignal; deadlineMs?: number } = {}): Promise<{ sessions: Array<{ id: string; title: string; workDir: string | null; projectPath: string; modifiedAt: string }>; total: number; truncated?: boolean }> {
    options.signal?.throwIfAborted()
    this.syncSharedMutationEpoch()
    const limit = Math.min(100, Math.max(1, options.limit ?? 30))
    const offset = Math.max(0, options.offset ?? 0)
    const epoch = getSharedSessionMutationState(this.localIndexGateway).epoch
    if (this.getUsableIndexMode() === 'on') {
      try {
        const result = this.localIndexGateway.searchSessionMetadata?.(query, { limit, offset })
        if (result && epoch === getSharedSessionMutationState(this.localIndexGateway).epoch && this.indexStatusRemainsUsable()) {
          return { sessions: result.sessions.map(({ id, title, workDir, projectPath, modifiedAt }) => ({ id, title, workDir, projectPath, modifiedAt })), total: result.total }
        }
      } catch {
        this.markIndexReadFailure()
      }
    }
    // Scan the metadata projection once, rank before limiting, and reuse its
    // summary cache. Do not hydrate every workspace or repeatedly page lists.
    const scope = this.getConfigDir()
    this.prepareSessionListCaches(scope)
    const rows: Array<{ id: string; title: string; workDir: string | null; projectPath: string; modifiedAt: string }> = []
    let truncated = false
    for (const file of await this.discoverSessionFiles(undefined, scope)) {
      options.signal?.throwIfAborted()
      // The picker shares this process with every other request. Stop walking
      // transcripts once its budget is spent and return the rows already read.
      if (options.deadlineMs !== undefined && Date.now() > options.deadlineMs) { truncated = true; break }
      try {
        const summary = await this.getCachedSessionListSummary(file.filePath, file.projectDir, await fs.stat(file.filePath), scope)
        rows.push({ id: file.sessionId, title: summary.title, workDir: summary.workDir, projectPath: file.projectDir, modifiedAt: summary.modifiedAt })
      } catch { /* Match sidebar behavior for unreadable transcripts. */ }
    }
    const needle = query.trim().toLowerCase()
    const rank = (row: typeof rows[number]) => {
      if (!needle) return 0
      const names = [row.title.toLowerCase(), row.id.toLowerCase()]
      return names.includes(needle) ? 3 : names.some(value => value.startsWith(needle)) ? 2 : names.some(value => value.includes(needle)) ? 1 : 0
    }
    const matches = rows.filter(row => [row.title, row.id, row.workDir ?? '', row.projectPath].some(value => value.toLowerCase().includes(needle)))
    matches.sort((a, b) => rank(b) - rank(a) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) || a.id.localeCompare(b.id) || a.projectPath.localeCompare(b.projectPath))
    return { sessions: matches.slice(offset, offset + limit), total: matches.length, ...(truncated ? { truncated } : {}) }
  }

  /**
   * Read only the addressed Agent call and result. Ordinary transcript bodies are
   * parsed one bounded record at a time and never retained by card lookup.
   */

  async getSessionMessagesWithEvidence(
    sessionId: string,
    options?: SessionMessagesOptions,
  ): Promise<SessionMessagesWithEvidence> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      if (!side || side.closed) throw ApiError.notFound('Side chat expired')
      // Temporary history lives in the child process, not in a transcript.
      // Missing durable evidence must disable rewind rather than report a lost session.
      return { messages: [], transcriptEvidenceComplete: false }
    }
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      // Retention-zero sessions intentionally have no transcript. The desktop
      // still asks for turn checkpoints after each live reply; lack of saved
      // evidence is not a missing session, nor proof of an empty history.
      if (this.memoryLaunchInfo.has(this.memorySessionKey(sessionId)) ||
        this.knownSessionKeys.has(this.memorySessionKey(sessionId))) {
        return { messages: [], transcriptEvidenceComplete: false }
      }
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }

    const omission = options?.omitToolOutputs
    const rootTranscript = await this.readJsonlFileWithDiagnostics(found.filePath, { omission })
    const rootMessages = this.entriesToMessages(rootTranscript.entries)
    const rootEvidenceComplete = rootTranscript.exists && rootTranscript.parseComplete
    // HTTP callers read each Agent run from `/subagents/by-tool` instead: merging the
    // child transcripts here is what pushes a large session past the browser's
    // string limit.
    if (options?.includeSubagents === false) {
      return { messages: rootMessages, transcriptEvidenceComplete: rootEvidenceComplete }
    }
    const subagentResult = await this.appendSubagentToolMessages(
      found.projectDir,
      sessionId,
      rootMessages,
      omission,
    )
    return {
      messages: subagentResult.messages,
      transcriptEvidenceComplete: rootEvidenceComplete &&
        subagentResult.subagentEvidenceComplete,
    }
  }

  async getSubagentTranscriptMessages(
    sessionId: string,
    agentId: string,
  ): Promise<MessageEntry[]> {
    return (await this.getSubagentTranscript(sessionId, agentId)).messages
  }

  /** Read only the addressed Agent call and result. Ordinary transcript bodies
   * are parsed one bounded record at a time and never retained by card lookup. */
  async getSubagentRunLookup(
    sessionId: string,
    toolRef: string,
    agentId?: string,
    signal?: AbortSignal,
  ): Promise<SubagentTranscript> {
    signal?.throwIfAborted()
    const found = await this.findSessionFile(sessionId)
    if (!found) throw ApiError.notFound(`Session not found: ${sessionId}`)
    const filePath = agentId ? this.subagentTranscriptPath(found.projectDir, sessionId, agentId) : found.filePath
    const leaf = toolRef.slice(toolRef.lastIndexOf('/') + 1)
    const ids = new Set([toolRef, leaf])
    const stat = await fs.stat(filePath, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) return { messages: [], taskNotifications: [], historyComplete: true }
    const version = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
    const key = JSON.stringify([filePath, toolRef])
    const cached = this.subagentLookupCache.get(key)
    if (cached?.version === version) return cached.transcript
    return withHistoryReadBudget(signal, async () => {
      const entries: RawEntry[] = []
      const taskNotifications = new Map<string, SessionTaskNotification>()
      const antigravitySpawnsByKey = new Map<string, string[]>()
      let antigravitySpawnOrdinal: number | undefined
      let bytes = 0
      let incomplete = false
      const scan = await streamBoundedHistory(filePath, raw => {
        const entry = raw as RawEntry
        const message = raw.message as { role?: string; content?: unknown } | undefined
        if (Array.isArray(message?.content)) {
          for (const block of message.content as any[]) {
            if (block?.type !== 'tool_use' || typeof block.id !== 'string') continue
            const isAgyTool = block.name === 'invoke_subagent' || block.name === 'Antigravity: Run invoke_subagent'
            const input = block.input && typeof block.input === 'object' && !Array.isArray(block.input)
              ? block.input as Record<string, unknown>
              : null
            const inputTypeName = typeof input?.TypeName === 'string' && input.TypeName.length > 0
              ? input.TypeName
              : typeof input?.typeName === 'string' && input.typeName.length > 0
                ? input.typeName
                : ''
            const inputRole = typeof input?.Role === 'string' && input.Role.length > 0
              ? input.Role
              : typeof input?.role === 'string' && input.role.length > 0
                ? input.role
                : ''
            const isAgyAgent = block.name === 'Agent' && (input?.antigravityToolName === 'invoke_subagent' || Boolean(inputTypeName))
            if (!isAgyTool && !isAgyAgent) continue
            const spawnKey = `${inputTypeName}\u0000${inputRole}`
            let seenIds = antigravitySpawnsByKey.get(spawnKey)
            if (!seenIds) {
              seenIds = []
              antigravitySpawnsByKey.set(spawnKey, seenIds)
            }
            if (ids.has(block.id) && antigravitySpawnOrdinal === undefined) {
              antigravitySpawnOrdinal = seenIds.includes(block.id) ? seenIds.indexOf(block.id) : seenIds.length
            }
            if (!seenIds.includes(block.id)) {
              seenIds.push(block.id)
            }
          }
        }
        const content = Array.isArray(message?.content) ? message.content.filter((block: any) =>
          block?.type === 'tool_use' ? ids.has(block.id) : block?.type === 'tool_result' && ids.has(block.tool_use_id)) : []
        const notices = this.taskNotificationsFromEntries([entry]).filter(notice => ids.has(notice.toolUseId))
        const selected = content.length
          ? displayPreview({ ...entry, message: { ...message, content } }) : undefined
        if (selected?.bodyTruncated) incomplete = true
        const selectedBytes = (selected ? Buffer.byteLength(JSON.stringify(selected)) : 0) +
          (notices.length ? Buffer.byteLength(JSON.stringify(notices)) : 0)
        if (bytes + selectedBytes > 2 * 1024 * 1024 || entries.length + taskNotifications.size + (selected ? 1 : 0) + notices.length > 2048) {
          incomplete = true
          return
        }
        bytes += selectedBytes
        if (selected) entries.push(selected as RawEntry)
        // A terminal event can appear as the desktop's persisted notification
        // and again when the CLI queues/drains it. Match full-history replay's
        // owner/tool identity so these copies do not look like competing runs.
        for (const notice of notices) {
          taskNotifications.set(sessionTaskNotificationIdentity(notice), notice)
        }
      }, signal, { maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES })
      // A skipped record may be unrelated to this Agent. Preserve the evidence
      // we did read without claiming that absence proves a missing run.
      const serializedSpawns = antigravitySpawnsByKey.size > 0
        ? Object.fromEntries(antigravitySpawnsByKey.entries())
        : undefined
      const transcript: SubagentTranscript = {
        messages: this.entriesToMessages(entries),
        taskNotifications: [...taskNotifications.values()],
        historyComplete: !incomplete && scan.omittedRecords === 0,
        ...(antigravitySpawnOrdinal !== undefined ? { antigravitySpawnOrdinal } : {}),
        ...(serializedSpawns ? { antigravitySpawnsByKey: serializedSpawns } : {}),
      }
      this.subagentLookupCache.delete(key)
      this.subagentLookupCache.set(key, { version, transcript })
      while (this.subagentLookupCache.size > 4) this.subagentLookupCache.delete(this.subagentLookupCache.keys().next().value!)
      return transcript
    }, 'metadata')
  }

  async getSubagentTranscript(
    sessionId: string,
    agentId: string,
    options: { bounded?: boolean; toolUseId?: string; signal?: AbortSignal } = {},
  ): Promise<SubagentTranscript> {
    options.signal?.throwIfAborted()
    if (options.toolUseId) return this.getSubagentRunLookup(sessionId, options.toolUseId, agentId, options.signal)
    const found = await this.findSessionFile(sessionId)
    if (!found) throw ApiError.notFound(`Session not found: ${sessionId}`)
    const filePath = this.subagentTranscriptPath(found.projectDir, sessionId, agentId)
    if (options.bounded) {
      try {
        // A byte-bounded small transcript can preserve the full Activity view,
        // including more than 1000 tiny records. Large files use the tail page.
        if ((await fs.stat(filePath)).size <= 1536 * 1024) {
          return await withHistoryReadBudget(options.signal, async () => {
            const entries: RawEntry[] = []
            let retainedBytes = 0
            const scan = await streamBoundedHistory(filePath, entry => {
              retainedBytes += Buffer.byteLength(JSON.stringify(entry))
              if (retainedBytes > 2 * 1024 * 1024) throw new ApiError(413, 'Agent transcript changed beyond its viewing budget', 'SUBAGENT_RECORD_LIMIT')
              if (entries.length >= 10_000) throw new ApiError(413, 'Agent transcript exceeds its record budget', 'SUBAGENT_RECORD_LIMIT')
              entries.push(entry as RawEntry)
            }, options.signal, { maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES })
            return { messages: this.entriesToMessages(entries), taskNotifications: this.taskNotificationsFromEntries(entries), historyComplete: scan.omittedRecords === 0 }
          })
        }
        const result = await readBoundedHistoryPage(filePath, { signal: options.signal })
        const projection = await this.projectHistoryPageEntries(filePath, result, options.signal, true)
        const entries = result.entries.map(item => item.entry as RawEntry)
        return {
          messages: this.entriesToMessages(projection.entries),
          taskNotifications: this.taskNotificationsFromEntries(entries),
          historyComplete: result.page.historyComplete,
        }
      } catch (error) {
        if (isENOENT(error)) return { messages: [], taskNotifications: [], historyComplete: true }
        throw error
      }
    }
    const entries = await this.readJsonlFile(filePath)
    return { messages: this.entriesToMessages(entries), taskNotifications: this.taskNotificationsFromEntries(entries) }
  }

  /**
   * Read one Agent sidecar, bounded to its viewing budget.
   *
   * The file is read through a fixed-size buffer rather than `fs.readFile` so a
   * pathologically large sidecar is rejected instead of materialized.
   */
  private async readSubagentMetadata(filePath: string): Promise<Record<string, unknown>> {
    const handle = await fs.open(filePath, 'r')
    try {
      const buffer = Buffer.alloc(64 * 1024 + 1)
      let length = 0
      while (length < buffer.length) {
        const read = await handle.read(buffer, length, buffer.length - length, length)
        if (!read.bytesRead) break
        length += read.bytesRead
      }
      if (length > 64 * 1024) throw new ApiError(413, 'Agent metadata exceeds its viewing budget', 'SUBAGENT_METADATA_LIMIT')
      return JSON.parse(buffer.subarray(0, length).toString('utf8')) as Record<string, unknown>
    } finally { await handle.close() }
  }

  /**
   * A subagent's launch metadata sidecar. What it carries only describes the
   * run, so an absent, unreadable or oversized sidecar reads as none rather
   * than failing the run view.
   */
  async getSubagentMetadata(sessionId: string, agentId: string): Promise<Record<string, unknown> | null> {
    const found = await this.findSessionFile(sessionId)
    if (!found) return null
    const transcriptPath = this.subagentTranscriptPath(found.projectDir, sessionId, agentId)
    try {
      return await this.readSubagentMetadata(transcriptPath.replace(/\.jsonl$/, '.meta.json'))
    } catch {
      return null
    }
  }

  /**
   * Resolve which subagent transcript belongs to an Agent tool call.
   *
   * The sidecar metadata is written before the agent's query loop starts, so this resolves
   * while the run is still in flight. The parent transcript's `tool_result` — the other way
   * to recover an agent id — only lands once the agent has finished, which left live runs
   * pointing at no transcript at all.
   * `expectedOwnerAgentId` is the physical parent transcript id; null denotes a root-owned
   * tool call.
   */
  async findSubagentAgentIdByToolUseId(
    sessionId: string,
    toolUseId: string,
    expectedOwnerAgentId: string | null,
    signal?: AbortSignal,
  ): Promise<string | null> {
    signal?.throwIfAborted()
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }

    const subagentsDir = path.join(
      this.getProjectsDir(),
      found.projectDir,
      sessionId,
      'subagents',
    )
    const files = await fs.readdir(subagentsDir).catch(() => [])
    if (files.length > 4096) throw new ApiError(413, 'Agent directory exceeds its viewing budget', 'SUBAGENT_METADATA_LIMIT')
    const candidates: Array<{ agentId: string; ownerAgentId?: string }> = []
    let metadataComplete = true

    for (const metadataFile of files.filter((file) => file.endsWith('.meta.json'))) {
      signal?.throwIfAborted()
      try {
        const metadata = await this.readSubagentMetadata(path.join(subagentsDir, metadataFile))
        if (metadata.toolUseId !== toolUseId) continue
        const ownerAgentId = typeof metadata.ownerAgentId === 'string' && metadata.ownerAgentId
          ? metadata.ownerAgentId
          : undefined
        candidates.push({
          agentId: metadataFile.replace(/^agent-/, '').replace(/\.meta\.json$/, ''),
          ...(ownerAgentId ? { ownerAgentId } : {}),
        })
      } catch (error) {
        // A budget rejection is about the session, not this one file: propagating it
        // keeps the caller from reporting a complete answer built on skipped metadata.
        if (error instanceof ApiError) throw error
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        // A half-written sidecar must not hide the other candidates.
        metadataComplete = false
      }
    }

    const exact = candidates.filter(candidate => expectedOwnerAgentId === null
      ? candidate.ownerAgentId === undefined
      : candidate.ownerAgentId === expectedOwnerAgentId)
    if (exact.length === 1) return exact[0]!.agentId
    if (exact.length > 1) return null

    // Metadata written before ownerAgentId existed can still resolve a nested
    // call, but only when the raw leaf identifies one sidecar in the complete
    // session. Picking the first of several legacy candidates recreates the
    // cross-parent collision this owner join is meant to prevent.
    if (
      expectedOwnerAgentId !== null &&
      metadataComplete &&
      candidates.length === 1 &&
      candidates[0]!.ownerAgentId === undefined
    ) {
      return candidates[0]!.agentId
    }

    return null
  }

  async getSubagentTranscriptFragmentsByAgentType(
    sessionId: string,
    agentType: string,
    options: { bounded?: boolean; toolUseId?: string; signal?: AbortSignal } = {},
  ): Promise<SubagentTranscriptFragment[]> {
    options.signal?.throwIfAborted()
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }

    const subagentsDir = path.join(
      this.getProjectsDir(),
      found.projectDir,
      sessionId,
      'subagents',
    )
    const files = await fs.readdir(subagentsDir).catch(() => [])
    if (files.length > 4096) throw new ApiError(413, 'Agent directory exceeds its viewing budget', 'SUBAGENT_METADATA_LIMIT')
    const fragments: SubagentTranscriptFragment[] = []

    for (const metadataFile of files.filter((file) => file.endsWith('.meta.json'))) {
      options.signal?.throwIfAborted()
      try {
        const metadata = await this.readSubagentMetadata(path.join(subagentsDir, metadataFile))
        if (metadata.agentType !== agentType) continue

        const transcriptFile = metadataFile.replace(/\.meta\.json$/, '.jsonl')
        const transcriptPath = path.join(subagentsDir, transcriptFile)
        const [entries, stat] = await Promise.all([
          this.readJsonlFile(transcriptPath),
          fs.stat(transcriptPath),
        ])
        fragments.push({
          agentId: transcriptFile.replace(/^agent-/, '').replace(/\.jsonl$/, ''),
          messages: this.entriesToMessages(entries),
          taskNotifications: this.taskNotificationsFromEntries(entries),
          modifiedAt: stat.mtimeMs,
        })
        if (options.bounded && (fragments.length > 16 || Buffer.byteLength(JSON.stringify(fragments)) > 4 * 1024 * 1024)) throw new ApiError(413, 'Agent fragments exceed their viewing budget', 'SUBAGENT_FRAGMENTS_LIMIT')
      } catch (error) {
        if (error instanceof ApiError) throw error
        if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
        // A partially persisted fragment must not hide the other resumable runs.
      }
    }

    return fragments.sort((left, right) => (
      left.modifiedAt - right.modifiedAt || left.agentId.localeCompare(right.agentId)
    ))
  }

  /**
   * Cheap change-detection token for a session's transcript set.
   *
   * Callers (trace polling, every 1500ms) only compare this for equality — the
   * value is opaque. So identity comes from (mtimeMs, size) of the parent
   * transcript plus every subagent transcript, which is a few stat() calls
   * instead of parsing the whole JSONL. The old implementation streamed the
   * full parent file plus one extra full stream per linked subagent; on a
   * 488MB transcript that single call cost ~1.6s, exceeding the poll interval
   * and pinning a core.
   *
   * Any append changes size (and mtime), so this stays sensitive to new
   * messages. It is deliberately a superset of the old signal: it also covers
   * subagent files not yet linked by a tool_result in the parent.
   */
  async getSessionMessagesSignature(sessionId: string): Promise<string | null> {
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    const parts: string[] = []
    try {
      const stat = await fs.stat(found.filePath)
      parts.push(`${stat.mtimeMs}:${stat.size}`)
    } catch {
      // Transcript vanished between discovery and stat — treat as empty rather
      // than throwing, so trace polling degrades instead of erroring.
      parts.push('missing')
    }

    const subagentsDir = path.join(
      this.getProjectsDir(),
      found.projectDir,
      sessionId,
      'subagents',
    )
    let subagentFiles: string[] = []
    try {
      subagentFiles = (await fs.readdir(subagentsDir))
        .filter(name => name.endsWith('.jsonl'))
        .sort()
    } catch {
      // No subagents directory is the common case.
    }

    for (const name of subagentFiles) {
      try {
        const stat = await fs.stat(path.join(subagentsDir, name))
        parts.push(`${name}:${stat.mtimeMs}:${stat.size}`)
      } catch {
        // Skip files that disappeared mid-scan.
      }
    }

    return parts.join('|')
  }

  /**
   * Create a new session file for the given working directory.
   */
  async createSession(
    workDir?: string,
    repositoryOptions?: CreateSessionRepositoryOptions,
    permissionMode?: string,
    agentProfile: 'standard' | 'lean' = 'standard',
    runtimeOptions?: {
      launchProviderId?: string
      providerId?: string
      modelId?: string
      effortLevel?: string
    },
  ): Promise<{ sessionId: string; workDir: string; agentProfile: 'standard' | 'lean' }> {
    if (agentProfile === 'lean' && permissionMode === 'plan') throw new Error('Plan mode is unavailable in lean sessions. Choose another permission mode.')
    const effectiveProviderId = runtimeOptions?.providerId ?? runtimeOptions?.launchProviderId
    if (effectiveProviderId === ANTIGRAVITY_PROVIDER_ID && agentProfile === 'lean') {
      throw new ApiError(400, 'Antigravity is unavailable in lean sessions.', 'ANTIGRAVITY_UNSUPPORTED')
    }
    // Default to user home directory when no workDir specified
    const persist = this.shouldPersistSession()
    const resolvedWorkDir = workDir || os.homedir()
    const sessionId = crypto.randomUUID()

    // Resolve to absolute path. NOTE: path.resolve() uses process.cwd() to
    // expand relative paths — in bundled sidecar mode the server's cwd is
    // typically '/'. Callers (IM adapters) already send absolute realPath,
    // but we log here so cwd regressions are caught early.
    const preparedWorkspace = await resolveSessionWorkspaceLaunch(
      resolvedWorkDir,
      repositoryOptions,
      sessionId,
    )
    const absWorkDir = preparedWorkspace.workDir
    const { additionalDirectories: configuredDirectories } = await new DesktopUiPreferencesService().getProjectDirectories(preparedWorkspace.repository?.requestedWorkDir || absWorkDir)
    const additionalDirectories = await validateProjectAdditionalDirectories(absWorkDir, configuredDirectories)
    registerCanonicalFilesystemAccessRoot(absWorkDir)
    console.log(
      `[SessionService] createSession: requested workDir=${JSON.stringify(
        workDir,
      )}, resolved=${absWorkDir}, repository=${JSON.stringify(
        preparedWorkspace.repository ?? null,
      )} (process.cwd()=${process.cwd()})`,
    )

    const sanitized = this.sanitizePath(absWorkDir)
    const dirPath = path.join(this.getProjectsDir(), sanitized)

    // Ensure the project directory exists
    if (persist && this.shouldPersistSession()) await fs.mkdir(dirPath, { recursive: true })

    const filePath = path.join(dirPath, `${sessionId}.jsonl`)
    const now = new Date().toISOString()

    // Write an initial file-history-snapshot entry (matches CLI behavior)
    const initialEntry = {
      type: 'file-history-snapshot',
      messageId: crypto.randomUUID(),
      snapshot: {
        messageId: crypto.randomUUID(),
        trackedFileBackups: {},
        timestamp: now,
      },
      isSnapshotUpdate: false,
    }

    const initialRuntimeMeta = runtimeOptions?.providerId === ANTIGRAVITY_PROVIDER_ID
      ? {
          runtimeProviderId: ANTIGRAVITY_PROVIDER_ID,
          ...(runtimeOptions.modelId ? { runtimeModelId: runtimeOptions.modelId } : {}),
          ...(runtimeOptions.effortLevel && VALID_SESSION_EFFORT_LEVELS.has(runtimeOptions.effortLevel)
            ? { effortLevel: runtimeOptions.effortLevel }
            : {}),
        }
      : {}

    // Store actual workDir for later retrieval
    const metaEntry = {
      type: 'session-meta',
      isMeta: true,
      additionalDirectories,
      workDir: absWorkDir,
      agentProfile,
      repository: preparedWorkspace.repository,
      ...(permissionMode && VALID_SESSION_PERMISSION_MODES.has(permissionMode)
        ? { permissionMode }
        : {}),
      ...initialRuntimeMeta,
      timestamp: now,
    }

    if (!persist || !this.shouldPersistSession()) this.memoryLaunchInfo.set(this.memorySessionKey(sessionId), {
      filePath, projectDir: sanitized, workDir: absWorkDir, additionalDirectories,
      repository: preparedWorkspace.repository, transcriptMessageCount: 0,
      customTitle: null,
      agentProfile,
      ...(permissionMode && VALID_SESSION_PERMISSION_MODES.has(permissionMode)
        ? { permissionMode } : {}),
      ...initialRuntimeMeta,
    })
    if (persist && this.shouldPersistSession()) {
      await fs.writeFile(filePath, JSON.stringify(initialEntry) + '\n' + JSON.stringify(metaEntry) + '\n', 'utf-8')
    }
    this.knownSessionKeys.add(this.memorySessionKey(sessionId))
    this.invalidateReadCache(filePath)
    this.invalidateSessionListCache()

    return { sessionId, workDir: absWorkDir, agentProfile }
  }

  /**
   * Delete a session's JSONL file(s).
   */
  async createProviderTransitionSession(input: {
    sourceSessionId: string
    transitionId: string
    selectionHash: string
    runtimeProviderId: string | null
    runtimeModelId: string
    effortLevel?: string
    thinkingEnabled?: boolean
  }): Promise<{ sessionId: string; workDir: string; created: boolean }> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.transitionId)) {
      throw ApiError.badRequest('transitionId must be a valid UUID')
    }
    const source = await this.getSessionLaunchInfo(input.sourceSessionId)
    if (!source) throw ApiError.notFound(`Session not found: ${input.sourceSessionId}`)

    const targetDir = path.dirname(source.filePath)
    const targetFilePath = path.join(targetDir, `${input.transitionId}.jsonl`)
    const existing = await this.getSessionLaunchInfo(input.transitionId)
    if (existing) {
      const transition = existing.providerTransition
      if (
        transition?.sourceSessionId === input.sourceSessionId &&
        transition.selectionHash === input.selectionHash
      ) {
        return { sessionId: input.transitionId, workDir: existing.workDir, created: false }
      }
      throw new ApiError(409, 'Provider transition id already belongs to a different request.', 'PROVIDER_TRANSITION_CONFLICT')
    }

    const now = new Date().toISOString()
    const initialEntry = {
      type: 'file-history-snapshot',
      messageId: crypto.randomUUID(),
      snapshot: {
        messageId: crypto.randomUUID(),
        trackedFileBackups: {},
        timestamp: now,
      },
      isSnapshotUpdate: false,
    }
    const metaEntry = {
      type: 'session-meta',
      isMeta: true,
      workDir: source.workDir,
      repository: source.repository,
      ...(source.permissionMode ? { permissionMode: source.permissionMode } : {}),
      runtimeProviderId: input.runtimeProviderId,
      runtimeModelId: input.runtimeModelId,
      ...(input.effortLevel ? { effortLevel: input.effortLevel } : {}),
      ...(input.thinkingEnabled !== undefined
        ? { thinkingEnabled: input.thinkingEnabled }
        : {}),
      providerTransition: {
        sourceSessionId: input.sourceSessionId,
        selectionHash: input.selectionHash,
      },
      timestamp: now,
    }

    await fs.mkdir(targetDir, { recursive: true })
    try {
      await fs.writeFile(
        targetFilePath,
        `${JSON.stringify(initialEntry)}\n${JSON.stringify(metaEntry)}\n`,
        { encoding: 'utf-8', flag: 'wx' },
      )
      this.invalidateReadCache(targetFilePath)
      this.invalidateSessionListCache()
      return { sessionId: input.transitionId, workDir: source.workDir, created: true }
    } catch (error) {
      const record = error as NodeJS.ErrnoException
      if (record.code !== 'EEXIST') throw error
      const raced = await this.getSessionLaunchInfo(input.transitionId)
      if (
        raced?.providerTransition?.sourceSessionId === input.sourceSessionId &&
        raced.providerTransition.selectionHash === input.selectionHash
      ) {
        return { sessionId: input.transitionId, workDir: raced.workDir, created: false }
      }
      throw new ApiError(409, 'Provider transition id already belongs to a different request.', 'PROVIDER_TRANSITION_CONFLICT')
    }
  }

  async deleteSession(sessionId: string, options?: { prunePins?: boolean }): Promise<void> {
    await this.withSessionMetadataMutation(sessionId, async () => {
      const matches = await this.findSessionFiles(sessionId)
      const memKey = this.memorySessionKey(sessionId)
      if (matches.length === 0 && !this.memoryLaunchInfo.has(memKey) &&
        !this.knownSessionKeys.has(memKey)) {
        throw ApiError.notFound(`Session not found: ${sessionId}`)
      }

      for (const match of matches) {
        try {
          await fs.unlink(match.filePath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
        }
        this.sessionListSummaryCache.delete(match.filePath)
      }
      this.knownSessionKeys.delete(memKey)
      this.memoryLaunchInfo.delete(memKey)
      this.privateTitles.delete(memKey)
      this.antigravityAppendTargets.delete(memKey)
      this.invalidateSessionListCache()
    })
    if (options?.prunePins !== false) {
      await new DesktopUiPreferencesService(this.getConfigDir())
        .prunePinnedSessions([sessionId])
        .catch(() => undefined)
    }
  }

  async deleteSessions(sessionIds: string[]): Promise<DeleteSessionsResult> {
    const successes: string[] = []
    const failures: DeleteSessionFailure[] = []

    const results = await Promise.all(sessionIds.map(async (sessionId) => {
      try {
        await this.deleteSession(sessionId, { prunePins: false })
        return { type: 'success' as const, sessionId }
      } catch (error) {
        return {
          type: 'failure' as const,
          sessionId,
          message: error instanceof Error ? error.message : 'Unknown delete failure',
          code: error instanceof ApiError ? error.code : undefined,
        }
      }
    }))

    for (const result of results) {
      if (result.type === 'success') {
        successes.push(result.sessionId)
      } else {
        failures.push({
          sessionId: result.sessionId,
          message: result.message,
          code: result.code,
        })
      }
    }

    if (successes.length > 0) {
      await new DesktopUiPreferencesService(this.getConfigDir())
        .prunePinnedSessions(successes)
        .catch(() => undefined)
    }

    return { successes, failures }
  }

  /**
   * Rename a session by appending a custom-title entry to its JSONL file.
   */
  async renameSession(sessionId: string, title: string): Promise<void> {
    if (!title || typeof title !== 'string') {
      throw ApiError.badRequest('title is required')
    }

    const persist = this.shouldPersistSession()
    const info = await this.getSessionLaunchInfo(sessionId)
    if (!info) throw ApiError.notFound(`Session not found: ${sessionId}`)
    if (!persist || !this.shouldPersistSession() || this.memoryLaunchInfo.has(this.memorySessionKey(sessionId))) {
      this.memoryLaunchInfo.set(this.memorySessionKey(sessionId), { ...info, customTitle: title })
    }
    if (!persist || !this.shouldPersistSession()) {
      this.rememberPrivateTitle(sessionId, title)
      return
    }
    const found = await this.findSessionFile(sessionId)
    if (!found || !this.canPersistTitle(sessionId, title)) return

    const entry = {
      type: 'custom-title',
      customTitle: title,
      timestamp: new Date().toISOString(),
    }

    await this.appendJsonlEntry(found.filePath, entry)
    this.syncIndexedSessionTitle(sessionId, title)
    this.invalidateSessionListCache()
  }

  /**
   * Append an AI-generated title entry to a session's JSONL file.
   */
  async appendAiTitle(sessionId: string, title: string, persist = this.shouldPersistSession()): Promise<void> {
    if (isSideChatId(sessionId)) return
    if (!persist || !this.shouldPersistSession()) {
      this.rememberPrivateTitle(sessionId, title)
      return
    }
    const found = await this.findSessionFile(sessionId)
    if (!found || !this.canPersistTitle(sessionId, title)) return

    await this.appendJsonlEntry(found.filePath, {
      type: 'ai-title',
      aiTitle: title,
      timestamp: new Date().toISOString(),
    })
    this.syncIndexedSessionTitle(sessionId, title)
    this.invalidateSessionListCache()
  }

  async getCustomTitle(sessionId: string): Promise<string | null> {
    if (isSideChatId(sessionId)) return getSideChat(sessionId)?.launchInfo.customTitle ?? null
    const memory = this.memoryLaunchInfo.get(this.memorySessionKey(sessionId))
    if (memory?.customTitle) return memory.customTitle
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    return (await this.getMetadataProjection(found.filePath, found.projectDir)).customTitle
  }

  async getSessionTitleMetadata(sessionId: string): Promise<{
    customTitle: string | null
    goalTitle: string | null
    aiTitle: string | null
  }> {
    if (isSideChatId(sessionId)) {
      return {
        customTitle: getSideChat(sessionId)?.launchInfo.customTitle ?? null,
        goalTitle: null,
        aiTitle: null,
      }
    }
    const memory = this.memoryLaunchInfo.get(this.memorySessionKey(sessionId))
    if (memory?.customTitle) {
      return { customTitle: memory.customTitle, goalTitle: null, aiTitle: null }
    }
    const found = await this.findSessionFile(sessionId)
    if (!found) return { customTitle: null, goalTitle: null, aiTitle: null }

    const projection = await this.getMetadataProjection(found.filePath, found.projectDir)
    return {
      customTitle: projection.customTitle,
      goalTitle: projection.goalTitle,
      aiTitle: projection.aiTitle,
    }
  }

  /**
   * Get the actual working directory for a session.
   * First checks for stored session-meta entry, then falls back to desanitizePath.
   */
  async getSessionWorkDir(sessionId: string): Promise<string | null> {
    if (isSideChatId(sessionId)) return getSideChat(sessionId)?.launchInfo.workDir ?? null
    const memory = this.memoryLaunchInfo.get(this.memorySessionKey(sessionId))
    if (memory) return memory.workDir
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    const projection = await this.getMetadataProjection(found.filePath, found.projectDir)
    // A skipped oversized record must not fail the lookup: see the note on
    // `complete` in getMetadataProjection. `projection.launchInfo.workDir`
    // already falls back through the readable records and then the project
    // directory, so returning it is strictly better than refusing to answer.
    return projection.launchInfo.workDir
  }

  /**
   * Directory a resumed CLI has to start in. `--resume <id>` only looks in the
   * project folder of the CLI's startup directory, but a CLI that entered a
   * worktree mid-session (EnterWorktree) keeps writing to the folder it started
   * in while system/init, and so workDir, reports the worktree. Starting from a
   * directory the transcript recorded that maps to its folder lets the CLI find
   * the conversation and re-enter the worktree from its worktree-state record.
   */
  async resolveResumeLaunchDir(sessionId: string, workDir: string): Promise<string> {
    const found = await this.findSessionFile(sessionId)
    const transcript = found ? await statFileIdentity(found.filePath) : null
    if (!found || !transcript) return workDir
    // Compare file identity rather than folder names: case-insensitive volumes
    // can spell the same folder differently.
    const holdsTranscript = async (directory: string) => {
      const resolved = await fs.realpath(directory).catch(() => null)
      if (!resolved) return false
      const folder = this.sanitizePath(normalizeDriveRootPathForPlatform(resolved.normalize('NFC')))
      return isSameFileIdentity(transcript, await statFileIdentity(path.join(this.getProjectsDir(), folder, `${sessionId}.jsonl`)))
    }
    if (await holdsTranscript(workDir)) return workDir

    const recorded = new Set<string>()
    await this.streamJsonlFile(found.filePath, (entry) => {
      const record = entry as Record<string, unknown>
      if (typeof record.cwd === 'string') recorded.add(record.cwd)
      if (entry.type === 'session-meta' && typeof record.workDir === 'string') recorded.add(record.workDir)
    }).catch((error) => {
      // Oversized records are still read past; keep the directories seen.
      console.warn(`[SessionService] resolveResumeLaunchDir: transcript scan for ${sessionId} incomplete:`, error)
    })
    for (const directory of recorded) {
      if (directory !== workDir && await holdsTranscript(directory)) return directory
    }
    return workDir
  }

  async getSessionMessageCwd(
    sessionId: string,
    messageId: string,
  ): Promise<string | null> {
    const found = await this.findSessionFile(sessionId)
    if (!found) return null

    // The id appears in its JSON-escaped form on the line that records it.
    const encodedMessageId = JSON.stringify(messageId).slice(1, -1)
    const { entries } = await this.readJsonlFileWithDiagnostics(found.filePath, {
      mayContainEntry: (line) => line.includes(encodedMessageId),
    })
    const entry = entries.find((candidate) => candidate.uuid === messageId)
    return typeof entry?.cwd === 'string' && entry.cwd.trim() ? entry.cwd : null
  }

  async getSessionStatusMetadata(sessionId: string): Promise<Pick<SessionMetadataProjection, 'launchInfo' | 'transcriptMetadata'> | null> {
    const found = await this.findSessionFile(sessionId)
    if (!found) return null
    const { launchInfo, transcriptMetadata } = await this.getMetadataProjection(found.filePath, found.projectDir)
    return { launchInfo, transcriptMetadata }
  }

  /**
   * Inspect how a session should be launched.
   * Placeholder desktop-created sessions have zero transcript messages.
   */
  async getSessionLaunchInfo(sessionId: string): Promise<SessionLaunchInfo | null> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      return side && !side.closed ? { ...side.launchInfo, additionalDirectories: [...(side.launchInfo.additionalDirectories ?? [])] } : null
    }
    const memory = this.memoryLaunchInfo.get(this.memorySessionKey(sessionId))
    const found = await this.findSessionFile(sessionId)
    if (!found) return memory ? { ...memory, additionalDirectories: [...(memory.additionalDirectories ?? [])], transcriptMessageCount: 0 } : null

    const projection = await this.getMetadataProjection(found.filePath, found.projectDir)
    // Same reasoning as getSessionWorkDir: an oversized record (typically an
    // image in a tool_result) only means the fold skipped it, not that the
    // launch metadata is unusable. Throwing here failed every user message in
    // the session, because sending one needs this call.
    const projected = projection.launchInfo
    return { ...projected, ...memory, additionalDirectories: [...(memory?.additionalDirectories ?? projected.additionalDirectories ?? [])], transcriptMessageCount: projected.transcriptMessageCount }
  }

  async deleteSessionFile(sessionId: string): Promise<void> {
    await this.withSessionMetadataMutation(sessionId, async () => {
      const matches = await this.findSessionFiles(sessionId)
      if (matches.length === 0) return
      for (const match of matches) {
        try {
          await fs.unlink(match.filePath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
        }
        this.sessionListSummaryCache.delete(match.filePath)
        this.invalidateReadCache(match.filePath)
      }
      this.antigravityAppendTargets.delete(this.memorySessionKey(sessionId))
      this.invalidateSessionListCache()
    })
  }

  async clearSessionTranscript(
    sessionId: string,
    fallbackWorkDir?: string,
    preservedPermissionMode?: string,
    preservedCustomTitle?: string | null,
  ): Promise<void> {
    if (isSideChatId(sessionId)) throw ApiError.conflict('Open a new side chat to clear temporary history')
    this.antigravityAppendTargets.delete(this.memorySessionKey(sessionId))
    const persist = this.shouldPersistSession()
    const nextEpoch = (this.taskNotificationMutationEpochs.get(sessionId) ?? 0) + 1
    this.taskNotificationMutationEpochs.set(sessionId, nextEpoch)
    this.clearingTaskNotificationSessions.add(sessionId)
    const pendingWrites = [...(this.pendingTaskNotificationWrites.get(sessionId) ?? [])]
    for (const pending of pendingWrites) pending.controller.abort()

    try {
      await Promise.allSettled(pendingWrites.map((pending) => pending.promise))

      if (!persist || !this.shouldPersistSession()) {
        const storedInfo = await this.getSessionLaunchInfo(sessionId)
        const workDir = fallbackWorkDir && normalizeDriveRootPathForPlatform(fallbackWorkDir)
        const projectDir = workDir && this.sanitizePath(workDir)
        const info = storedInfo ?? (workDir && projectDir ? {
          filePath: path.join(this.getProjectsDir(), projectDir, `${sessionId}.jsonl`),
          projectDir, workDir, transcriptMessageCount: 0, customTitle: null,
        } : null)
        if (info) {
          const {
            nativeSessionId: _detachedNativeSessionId,
            antigravityForkSeedPending: _detachedForkSeedPending,
            ...restInfo
          } = info
          this.memoryLaunchInfo.set(this.memorySessionKey(sessionId), {
            ...restInfo,
            transcriptMessageCount: 0,
            customTitle: preservedCustomTitle?.trim() || null,
            ...(preservedPermissionMode && VALID_SESSION_PERMISSION_MODES.has(preservedPermissionMode)
              ? { permissionMode: preservedPermissionMode } : {}),
          })
        }
        return
      }
      let found = await this.findSessionFile(sessionId)
      if (!found && fallbackWorkDir) {
        const resolvedPath = path.resolve(normalizeDriveRootPathForPlatform(fallbackWorkDir))
        const absWorkDir = await fs.realpath(resolvedPath).catch(() => resolvedPath)
        const dirPath = path.join(this.getProjectsDir(), this.sanitizePath(absWorkDir))
        await fs.mkdir(dirPath, { recursive: true })
        found = {
          filePath: path.join(dirPath, `${sessionId}.jsonl`),
          projectDir: this.sanitizePath(absWorkDir),
        }
      }
      if (!found) {
        throw ApiError.notFound(`Session not found: ${sessionId}`)
      }

      // Only the newest metadata survives a clear. Walk the transcript one
      // record at a time so a large session is not parsed into one array.
      const preserved = { workDir: undefined as string | undefined, cwd: undefined as string | undefined,
        repository: undefined as PreparedSessionWorkspace['repository'] | undefined,
        agentProfile: 'standard' as 'standard' | 'lean',
        extra: {} as Record<string, unknown>,
        permissionMode: undefined as string | undefined,
        prePlanPermissionMode: undefined as string | undefined,
        runtime: {} as { runtimeProviderId?: string | null, runtimeModelId?: string, effortLevel?: string, openAIFastMode?: boolean } }
      let detachesAntigravity = false
      await streamBoundedHistory(found.filePath, entry => {
        const record = entry as RawEntry
        if (record.type === 'session-meta') {
          // Unknown extension fields merge as patches. The runtime selection does
          // not: a complete selection without effortLevel means auto, so it is
          // reduced exactly like the launch metadata projection instead.
          // /clear 清空界面历史，也必须与原 Antigravity 对话及待接力状态解绑。
          const { runtimeProviderId, runtimeModelId, effortLevel: _effortLevel, openAIFastMode, nativeSessionId, antigravitySessionId, antigravityForkSeedPending: _antigravityForkSeedPending, ...extension } = entry
          detachesAntigravity ||= typeof nativeSessionId === 'string' || typeof antigravitySessionId === 'string' || _antigravityForkSeedPending === true
          Object.assign(preserved.extra, extension)
          if (runtimeProviderId === null || typeof runtimeProviderId === 'string') preserved.runtime.runtimeProviderId = runtimeProviderId
          if (typeof runtimeModelId === 'string') preserved.runtime.runtimeModelId = runtimeModelId
          preserved.runtime.effortLevel = resolveSessionEffortLevel(entry, preserved.runtime.effortLevel)
          if (typeof openAIFastMode === 'boolean') preserved.runtime.openAIFastMode = openAIFastMode
          if (record.agentProfile === 'standard' || record.agentProfile === 'lean') preserved.agentProfile = record.agentProfile
          if (typeof (record as Record<string, unknown>).workDir === 'string') preserved.workDir = (record as Record<string, unknown>).workDir as string
          if (typeof record.permissionMode === 'string' && VALID_SESSION_PERMISSION_MODES.has(record.permissionMode)) preserved.permissionMode = record.permissionMode
          // The fork keeps the plan-mode restore tombstone across a clear.
          const prePlan = this.resolvePrePlanPermissionModeFromEntries([entry])
          if (prePlan !== undefined || (record as Record<string, unknown>).prePlanPermissionMode === null) preserved.prePlanPermissionMode = prePlan
        }
        if (typeof record.cwd === 'string' && record.cwd.trim()) preserved.cwd = record.cwd
        const repository = (record as Record<string, unknown>).repository
        if (repository && typeof repository === 'object') preserved.repository = repository as PreparedSessionWorkspace['repository']
      }, undefined, { maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES }).catch(error => {
        if (!isENOENT(error)) throw error
      })
      const workDir = (preserved.workDir && normalizeDriveRootPathForPlatform(preserved.workDir))
        || (preserved.cwd && normalizeDriveRootPathForPlatform(preserved.cwd))
        || this.desanitizePath(found.projectDir) || fallbackWorkDir || process.cwd()
      const repository = preserved.repository
      const permissionMode = (
        preservedPermissionMode &&
        VALID_SESSION_PERMISSION_MODES.has(preservedPermissionMode)
      )
        ? preservedPermissionMode
        : preserved.permissionMode
      const prePlanPermissionMode = permissionMode === 'plan'
        ? preserved.prePlanPermissionMode
        : undefined
      const { runtime } = preserved
      const now = new Date().toISOString()

      const initialEntry = {
        type: 'file-history-snapshot',
        messageId: crypto.randomUUID(),
        snapshot: {
          messageId: crypto.randomUUID(),
          trackedFileBackups: {},
          timestamp: now,
        },
        isSnapshotUpdate: false,
      }

      const metaEntry = {
        ...preserved.extra,
        agentProfile: preserved.agentProfile,
        type: 'session-meta',
        isMeta: true,
        workDir,
        repository,
        ...(permissionMode ? { permissionMode } : {}),
        ...(prePlanPermissionMode ? { prePlanPermissionMode } : {}),
        ...(runtime.runtimeProviderId !== undefined ? { runtimeProviderId: runtime.runtimeProviderId } : {}),
        ...(runtime.runtimeModelId ? { runtimeModelId: runtime.runtimeModelId } : {}),
        ...(runtime.effortLevel ? { effortLevel: runtime.effortLevel } : {}),
        ...(runtime.openAIFastMode !== undefined ? { openAIFastMode: runtime.openAIFastMode } : {}),
        timestamp: now,
      }

      // A collaboration title belongs to the session, not to the transcript being cleared,
      // so re-write it alongside the fresh metadata rather than letting it disappear.
      const customTitleEntry = preservedCustomTitle?.trim()
        ? {
            type: 'custom-title',
            customTitle: preservedCustomTitle.trim(),
            timestamp: now,
          }
        : null

      if (!this.shouldPersistSession()) return
      this.memoryLaunchInfo.delete(this.memorySessionKey(sessionId))
      const replacement = [initialEntry, metaEntry, ...(customTitleEntry ? [customTitleEntry] : [])]
        .map(entry => JSON.stringify(entry))
        .join('\n') + '\n'
      if (detachesAntigravity) {
        // 替换文件而不是原地截断，确保已缓存的历史游标不会读到旧 ACP 回合。
        const tempFilePath = `${found.filePath}.clear-${crypto.randomUUID()}.tmp`
        try {
          await fs.writeFile(tempFilePath, replacement, { flag: 'wx', mode: 0o600 })
          if (!this.shouldPersistSession()) return
          await fs.rename(tempFilePath, found.filePath)
        } finally {
          await fs.rm(tempFilePath, { force: true })
        }
      } else {
        await fs.writeFile(found.filePath, replacement, 'utf-8')
      }
      if (customTitleEntry) {
        this.syncIndexedSessionTitle(sessionId, customTitleEntry.customTitle)
      }
      this.invalidateSessionListCache()
    } catch (error) {
      // Clear aborts old-generation appends so none can land after a successful
      // transcript replacement. If replacement itself fails, restore any
      // terminal notification that the barrier interrupted; otherwise a
      // previously persisted running Agent can reappear after restart.
      this.clearingTaskNotificationSessions.delete(sessionId)
      await Promise.allSettled(
        pendingWrites
          .filter((pending) => !pending.persisted)
          .map((pending) =>
            this.appendSessionTaskNotification(sessionId, pending.notification)),
      )
      throw error
    } finally {
      this.clearingTaskNotificationSessions.delete(sessionId)
    }
  }

  async appendAntigravityMessages(
    sessionId: string,
    nativeSessionId: string,
    messages: Record<string, unknown>[],
    isCurrent: () => boolean,
  ): Promise<void> {
    await this.withSessionMetadataMutation(sessionId, async () => {
      if (!this.shouldPersistSession() || !isCurrent()) {
        throw new Error('Antigravity session is no longer active')
      }
      const key = this.memorySessionKey(sessionId)
      const cached = this.antigravityAppendTargets.get(key)
      let filePath: string | undefined
      let workDir: string | undefined

      if (cached && cached.nativeSessionId === nativeSessionId) {
        try {
          const preStat = await fs.stat(cached.filePath, { bigint: true })
          if (
            preStat.dev === cached.dev
            && preStat.ino === cached.ino
            && preStat.size === cached.size
            && preStat.mtimeNs === cached.mtimeNs
          ) {
            filePath = cached.filePath
            workDir = cached.workDir
          }
        } catch {
          // File moved or removed; fall through to authoritative launch-info resolution.
        }
      }

      if (!filePath || !workDir) {
        const launchInfo = await this.getSessionLaunchInfo(sessionId)
        if (!this.shouldPersistSession() || !isCurrent() || launchInfo?.nativeSessionId !== nativeSessionId) {
          this.antigravityAppendTargets.delete(key)
          throw new Error('Antigravity session is no longer active')
        }
        filePath = launchInfo.filePath
        workDir = launchInfo.workDir
      }

      let postStat: Awaited<ReturnType<typeof fs.stat>>
      const handle = await fs.open(filePath, constants.O_WRONLY | constants.O_APPEND)
      try {
        if (!this.shouldPersistSession() || !isCurrent()) throw new Error('Antigravity session is no longer active')
        const fallbackTimestamp = new Date().toISOString()
        await handle.writeFile(messages.map(message => JSON.stringify({
          timestamp: fallbackTimestamp, ...message, sessionId, cwd: workDir,
        }) + '\n').join(''), 'utf-8')
        postStat = await handle.stat({ bigint: true })
      } finally {
        await handle.close()
      }

      const now = this.now()
      const hasStructuralEntry = messages.some(message => (
        message.type === 'user'
        || message.type === 'file-history-snapshot'
        || (message.type === 'system' && message.subtype === 'compact_boundary')
      ))
      const shouldInvalidateList =
        !cached
        || cached.filePath !== filePath
        || hasStructuralEntry
        || now - cached.lastListInvalidatedAt >= ANTIGRAVITY_LIST_INVALIDATE_THROTTLE_MS
      const lastListInvalidatedAt = shouldInvalidateList ? now : cached.lastListInvalidatedAt
      if (shouldInvalidateList) {
        this.invalidateSessionListCache()
      }

      this.antigravityAppendTargets.delete(key)
      this.antigravityAppendTargets.set(key, {
        nativeSessionId,
        filePath,
        workDir,
        dev: postStat.dev as bigint,
        ino: postStat.ino as bigint,
        size: postStat.size as bigint,
        mtimeNs: postStat.mtimeNs as bigint,
        lastListInvalidatedAt,
      })
      while (this.antigravityAppendTargets.size > MAX_ANTIGRAVITY_APPEND_TARGETS) {
        this.antigravityAppendTargets.delete(this.antigravityAppendTargets.keys().next().value!)
      }
    })
  }

  async appendSessionMetadata(
    sessionId: string,
    metadata: SessionMetadataPatch,
  ): Promise<void> {
    return this.withSessionMetadataMutation(sessionId, () => {
      this.antigravityAppendTargets.delete(this.memorySessionKey(sessionId))
      return this.appendSessionMetadataUnlocked(sessionId, metadata)
    })
  }

  private async appendSessionMetadataUnlocked(
    sessionId: string,
    metadata: SessionMetadataPatch,
  ): Promise<void> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      if (side && !side.closed) {
        Object.assign(side.launchInfo, metadata, {
          effortLevel: resolveSessionEffortLevel(metadata, side.launchInfo.effortLevel),
          openAIFastMode: typeof metadata.openAIFastMode === 'boolean' ? metadata.openAIFastMode : side.launchInfo.openAIFastMode,
        })
      }
      return
    }
    const persist = this.shouldPersistSession()
    const storedInfo = await this.getSessionLaunchInfo(sessionId)
    let additionalDirectories = normalizeAdditionalDirectories(metadata.additionalDirectories ?? storedInfo?.additionalDirectories)
    if (storedInfo?.agentProfile === 'lean' && metadata.permissionMode === 'plan') throw new Error('Plan mode is unavailable in lean sessions. Choose another permission mode.')
    if (storedInfo) this.knownSessionKeys.add(this.memorySessionKey(sessionId))
    const workDir = normalizeDriveRootPathForPlatform(metadata.workDir)
    const projectDir = this.sanitizePath(workDir)
    const previousInfo = storedInfo ?? (!persist ? {
      filePath: path.join(this.getProjectsDir(), projectDir, `${sessionId}.jsonl`),
      projectDir, workDir, transcriptMessageCount: 0, customTitle: null,
    } : null)
    if (previousInfo && (!persist || !this.shouldPersistSession() || this.memoryLaunchInfo.has(this.memorySessionKey(sessionId)))) {
      const normalizedWorkDir = normalizeDriveRootPathForPlatform(metadata.workDir)
      const projectDir = this.sanitizePath(normalizedWorkDir)
      this.memoryLaunchInfo.set(this.memorySessionKey(sessionId), {
        ...previousInfo,
        additionalDirectories,
        workDir: normalizedWorkDir, projectDir,
        filePath: path.join(this.getProjectsDir(), projectDir, `${sessionId}.jsonl`),
        ...(metadata.repository ? { repository: metadata.repository } : {}),
        ...(metadata.worktreeSession !== undefined ? { worktreeSession: metadata.worktreeSession } : {}),
        ...(metadata.customTitle ? { customTitle: metadata.customTitle } : {}),
        ...(metadata.permissionMode && VALID_SESSION_PERMISSION_MODES.has(metadata.permissionMode)
          ? { permissionMode: metadata.permissionMode } : {}),
        ...(metadata.runtimeProviderId !== undefined ? { runtimeProviderId: metadata.runtimeProviderId } : {}),
        ...(metadata.runtimeModelId ? { runtimeModelId: metadata.runtimeModelId } : {}),
        effortLevel: resolveSessionEffortLevel(metadata, previousInfo.effortLevel),
        openAIFastMode: typeof metadata.openAIFastMode === 'boolean' ? metadata.openAIFastMode : previousInfo.openAIFastMode,
        ...(typeof metadata.antigravityForkSeedPending === 'boolean'
          ? { antigravityForkSeedPending: metadata.antigravityForkSeedPending }
          : {}),
      })
    }
    if (!persist || !this.shouldPersistSession()) {
      if (metadata.customTitle) this.rememberPrivateTitle(sessionId, metadata.customTitle)
      return
    }
    const matches = await this.findSessionFiles(sessionId)
    if (matches.length === 0) return

    let repository = metadata.repository
    if (!repository) {
      for (const match of matches) {
        const candidate = (await this.getMetadataProjection(match.filePath, match.projectDir)).launchInfo.repository
        if (candidate) {
          repository = candidate
          break
        }
      }
    }

    const normalizedWorkDir = normalizeDriveRootPathForPlatform(metadata.workDir)
    const targetProjectDir = this.sanitizePath(normalizedWorkDir)
    const requestedFilePath = path.join(this.getProjectsDir(), targetProjectDir, `${sessionId}.jsonl`)
    // A session has one transcript. Startup can still name the directory it was launched
    // from after the CLI has moved into its worktree and written the conversation there;
    // metadata belongs on that file, not on a second copy. Re-ported from upstream.
    let targetFilePath = requestedFilePath
    for (const match of matches) {
      if (match.filePath === requestedFilePath) continue
      const entries = await this.readJsonlFile(match.filePath)
      if (this.hasConversationTranscript(entries)) {
        targetFilePath = match.filePath
        break
      }
    }

    // The CLI can create its worktree transcript before system/init arrives.
    // That conversation wins file selection, but its launch snapshot still lives
    // in the placeholder until this write transfers it before placeholder cleanup.
    const target = matches.find((match) => match.filePath === targetFilePath)
    const targetDirectories = target
      ? (await this.getMetadataProjection(target.filePath, target.projectDir)).launchInfo.additionalDirectories
      : undefined
    let scopeNeedsTransfer = metadata.additionalDirectories !== undefined && targetDirectories === undefined
    if (metadata.additionalDirectories === undefined) {
      if (targetDirectories !== undefined) {
        additionalDirectories = [...targetDirectories]
      } else {
        for (const match of matches) {
          const candidate = (await this.getMetadataProjection(match.filePath, match.projectDir)).launchInfo.additionalDirectories
          if (candidate !== undefined) {
            additionalDirectories = [...candidate]
            scopeNeedsTransfer = true
            break
          }
        }
      }
    }

    // Startup names the directory the session was launched from, so a collaboration title
    // can land on that placeholder. Once the conversation lives in another transcript, keep
    // the title with the file that survives placeholder cleanup instead of letting the only
    // copy be deleted.
    let customTitle = metadata.customTitle ?? null
    if (!customTitle) {
      const target = matches.find((match) => match.filePath === targetFilePath)
      const targetTitle = target
        ? (await this.getMetadataProjection(target.filePath, target.projectDir)).customTitle
        : null
      if (!targetTitle) {
        for (const match of matches) {
          if (match.filePath === targetFilePath) continue
          const title = (await this.getMetadataProjection(match.filePath, match.projectDir)).customTitle
          if (title) {
            customTitle = title
            break
          }
        }
      }
    }

    if (!scopeNeedsTransfer && !customTitle && !this.memoryLaunchInfo.has(this.memorySessionKey(sessionId))) {
      if (this.metadataMatchesLaunchInfo(previousInfo, {
        ...metadata,
        additionalDirectories,
        workDir: normalizedWorkDir,
        repository,
      })) {
        return
      }
    }

    await fs.mkdir(path.dirname(targetFilePath), { recursive: true })

    const now = new Date().toISOString()
    const entriesToAppend: Record<string, unknown>[] = [{
      type: 'session-meta',
      isMeta: true,
      workDir: normalizedWorkDir,
      additionalDirectories,
      agentProfile: storedInfo?.agentProfile ?? 'standard',
      repository,
      ...(metadata.permissionMode && VALID_SESSION_PERMISSION_MODES.has(metadata.permissionMode)
        ? { permissionMode: metadata.permissionMode }
        : {}),
      ...(metadata.prePlanPermissionMode !== undefined
        ? { prePlanPermissionMode: metadata.prePlanPermissionMode }
        : {}),
      ...(metadata.runtimeProviderId !== undefined
        ? { runtimeProviderId: metadata.runtimeProviderId }
        : {}),
      ...(metadata.runtimeModelId ? { runtimeModelId: metadata.runtimeModelId } : {}),
      ...(metadata.nativeSessionId ? { nativeSessionId: metadata.nativeSessionId } : {}),
      ...(typeof metadata.antigravityForkSeedPending === 'boolean'
        ? { antigravityForkSeedPending: metadata.antigravityForkSeedPending }
        : {}),
      ...(metadata.effortLevel && VALID_SESSION_EFFORT_LEVELS.has(metadata.effortLevel)
        ? { effortLevel: metadata.effortLevel }
        : {}),
      ...(typeof metadata.openAIFastMode === 'boolean' ? { openAIFastMode: metadata.openAIFastMode } : {}),
      timestamp: now,
    }]

    // `customTitle` may have been carried over from the transcript that holds the
    // conversation, so write it here rather than only the caller-supplied one.
    if (metadata.worktreeSession !== undefined) {
      entriesToAppend.push({
        type: 'worktree-state',
        sessionId,
        worktreeSession: metadata.worktreeSession,
        timestamp: now,
      })
    }

    const persistCustomTitle = Boolean(customTitle && this.canPersistTitle(sessionId, customTitle))
    if (persistCustomTitle && customTitle) {
      entriesToAppend.push({
        type: 'custom-title',
        customTitle,
        timestamp: now,
      })
    }

    await fs.appendFile(
      targetFilePath,
      entriesToAppend.map(entry => JSON.stringify(entry) + '\n').join(''),
      'utf-8',
    )
    // Fork: the read cache must not serve the pre-append bytes (appendJsonlEntry
    // invalidates on every write; this batched path matches that invariant).
    this.invalidateReadCache(targetFilePath)

    if (persistCustomTitle && customTitle) {
      this.syncIndexedSessionTitle(sessionId, customTitle)
    }
    if (metadata.removeOldPlaceholders) {
      await this.deletePlaceholderSessionFilesUnlocked(sessionId, normalizedWorkDir).catch(() => {})
    }
    this.invalidateSessionListCache()
  }

  async deletePlaceholderSessionFiles(
    sessionId: string,
    keepWorkDir: string,
  ): Promise<number> {
    return this.withSessionMetadataMutation(sessionId, () => this.deletePlaceholderSessionFilesUnlocked(sessionId, keepWorkDir))
  }

  private async deletePlaceholderSessionFilesUnlocked(
    sessionId: string,
    keepWorkDir: string,
  ): Promise<number> {
    if (!this.isValidSessionId(sessionId)) return 0

    const projectsDir = this.getProjectsDir()
    let projectDirs: import('node:fs').Dirent[]
    try {
      projectDirs = await fs.readdir(projectsDir, { withFileTypes: true })
    } catch (err) {
      if (isENOENT(err)) return 0
      throw err
    }

    const keepProjectDir = this.sanitizePath(normalizeDriveRootPathForPlatform(keepWorkDir))
    // Windows and default macOS volumes are case-insensitive: `D--repo` and
    // `d--repo` are one folder, and readdir reports whichever spelling created
    // it. Compare file identity so the CLI's own transcript, still metadata-only
    // when init arrives, is never mistaken for a stray placeholder.
    const keepFile = await statFileIdentity(path.join(projectsDir, keepProjectDir, `${sessionId}.jsonl`))
    let removed = 0
    for (const projectDir of projectDirs) {
      if (!projectDir.isDirectory()) continue
      if (projectDir.name === keepProjectDir) continue
      const filePath = path.join(projectsDir, projectDir.name, `${sessionId}.jsonl`)
      const entries = await this.readJsonlFile(filePath)
      if (entries.length === 0) continue

      // Keep the transcript that holds a conversation — including a collaboration
      // delivery persisted as isMeta — rather than only counting ordinary messages.
      if (this.hasConversationTranscript(entries)) continue
      if (keepFile && isSameFileIdentity(keepFile, await statFileIdentity(filePath))) continue

      await fs.rm(filePath, { force: true })
      this.invalidateReadCache(filePath)
      removed += 1
    }
    if (removed > 0) this.invalidateSessionListCache()
    return removed
  }

  async trimSessionMessagesFrom(
    sessionId: string,
    startMessageId: string,
  ): Promise<TrimSessionResult> {
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }

    const entries = await this.readJsonlFile(found.filePath)
    const activeMessages = this.entriesToMessages(entries)
    const startIndex = activeMessages.findIndex((message) => message.id === startMessageId)

    if (startIndex < 0) {
      throw ApiError.badRequest(`Message not found in active session chain: ${startMessageId}`)
    }

    const removedMessageIds = activeMessages
      .slice(startIndex)
      .map((message) => message.id)
    const remainingMessageIds = new Set(
      activeMessages
        .slice(0, startIndex)
        .map((message) => message.id),
    )
    // The visible messages are not the whole chain: entries the history view
    // hides (isMeta skill prompts, the "No response requested." sentinel a
    // resumed CLI writes) still sit in the parentUuid chain. Dropping them
    // strands every later message, and --resume then loses all history above
    // the gap. Keep everything the rewind target was built on.
    const entriesByUuid = new Map(
      entries.flatMap((entry) => typeof entry.uuid === 'string' ? [[entry.uuid, entry] as const] : []),
    )
    const parentOf = (entry: RawEntry | undefined) =>
      entry && entriesByUuid.get(entry.parentUuid ?? entry.logicalParentUuid ?? '')
    const visited = new Set<string>()
    for (
      let ancestor = parentOf(entriesByUuid.get(startMessageId));
      ancestor?.uuid && !visited.has(ancestor.uuid);
      ancestor = parentOf(ancestor)
    ) {
      visited.add(ancestor.uuid)
      remainingMessageIds.add(ancestor.uuid)
    }

    if (removedMessageIds.length === 0) {
      return { removedCount: 0, removedMessageIds: [] }
    }

    const removedIds = new Set(removedMessageIds)
    const kept = (entry: RawEntry): boolean => {
      if (typeof entry.uuid !== 'string') return true
      if (removedIds.has(entry.uuid)) return false
      if (
        resolveEntryMessageRole(entry) &&
        (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system')
      ) {
        return remainingMessageIds.has(entry.uuid)
      }
      return true
    }
    // Copy the original lines that survive. Re-serializing every retained entry
    // would hold the whole transcript as one string on the request thread.
    const transcriptStats = await fs.stat(found.filePath)
    const tempFilePath = `${found.filePath}.rewind-${crypto.randomUUID()}.tmp`
    const output = createWriteStream(tempFilePath, { mode: transcriptStats.mode })
    let failed = false
    const fail = (error: Error) => { if (!failed) { failed = true; output.destroy(error) } }
    try {
      await new Promise<void>((resolve, reject) => {
        output.on('error', reject)
        output.on('finish', resolve)
        void (async () => {
          const input = createReadStream(found.filePath, { encoding: 'utf8' })
          try {
            for await (const line of createInterface({ input, crlfDelay: Infinity })) {
              if (line.trim()) {
                try {
                  if (!kept(JSON.parse(line) as RawEntry)) continue
                } catch { /* Keep a line the transcript reader would also keep. */ }
              }
              if (!output.write(`${line}\n`)) await new Promise<void>(resume => output.once('drain', resume))
            }
            output.end()
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)))
          } finally {
            input.destroy()
          }
        })()
      })
      if (!this.shouldPersistSession()) return { removedCount: 0, removedMessageIds: [] }
      await fs.rename(tempFilePath, found.filePath)
    } finally {
      output.destroy()
      await fs.rm(tempFilePath, { force: true })
    }
    this.invalidateSessionListCache()

    return {
      removedCount: removedMessageIds.length,
      removedMessageIds,
    }
  }

  /**
   * Bounded readers only need each tracked path's earliest backup, but every
   * snapshot repeats all files tracked so far. Pass one fixes each message's
   * order and final record (updates replace a message's snapshot in place);
   * pass two keeps, per path, the backup from the earliest message whose final
   * snapshot holds it. Memory follows messages plus paths, not their product.
   * A rewind replaces the transcript by rename, which would shift the line
   * numbers pass one recorded; appends only add lines after them. A result
   * read across a replacement is discarded and read again.
   */
  private async reduceFileHistoryBaselines(filePath: string): Promise<RawEntry[]> {
    const identity = () => fs.stat(filePath).catch((error: NodeJS.ErrnoException) => {
      if (isENOENT(error)) return null
      throw error
    })
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await identity()
      if (!before) return []
      const baselines = await this.reduceFileHistoryBaselinesOnce(filePath)
      const after = await identity()
      if (after && after.dev === before.dev && after.ino === before.ino && after.size >= before.size) {
        return baselines
      }
    }
    throw new Error('Transcript kept changing while reading file history')
  }

  private async reduceFileHistoryBaselinesOnce(filePath: string): Promise<RawEntry[]> {
    const snapshotMessageIdOf = (entry: RawEntry) =>
      entry.type !== 'file-history-snapshot' || !entry.snapshot
        ? null
        : typeof entry.snapshot.messageId === 'string'
          ? entry.snapshot.messageId
          : typeof entry.messageId === 'string' ? entry.messageId : null
    const orderByMessageId = new Map<string, number>()
    const finalLineByMessageId = new Map<string, number>()
    await this.forEachSnapshotLine(filePath, (entry, lineNumber) => {
      const messageId = snapshotMessageIdOf(entry)
      if (!messageId) return
      if (!orderByMessageId.has(messageId)) orderByMessageId.set(messageId, orderByMessageId.size)
      finalLineByMessageId.set(messageId, lineNumber)
    })

    const earliest = new Map<string, { order: number; backup: unknown }>()
    await this.forEachSnapshotLine(filePath, (entry, lineNumber) => {
      const messageId = snapshotMessageIdOf(entry)
      if (!messageId || finalLineByMessageId.get(messageId) !== lineNumber) return
      const backups = entry.snapshot!.trackedFileBackups
      if (!backups || typeof backups !== 'object' || Array.isArray(backups)) return
      const order = orderByMessageId.get(messageId)!
      for (const [trackingPath, backup] of Object.entries(backups)) {
        const current = earliest.get(trackingPath)
        if (!current || order < current.order) earliest.set(trackingPath, { order, backup })
      }
      if (earliest.size > MAX_FILE_HISTORY_BASELINE_PATHS) {
        throw new ApiError(413, 'File history exceeds its viewing budget', 'HISTORY_WORKSPACE_LIMIT')
      }
    })
    const firstMessageId = orderByMessageId.keys().next().value
    if (earliest.size === 0 || firstMessageId === undefined) return []
    return [{
      type: 'file-history-snapshot',
      snapshot: {
        messageId: firstMessageId,
        trackedFileBackups: Object.fromEntries([...earliest].map(([trackingPath, { backup }]) => [trackingPath, backup])),
      },
    }]
  }

  /** Parses only lines that can hold a snapshot, numbering every line from the start. */
  private async forEachSnapshotLine(
    filePath: string,
    onEntry: (entry: RawEntry, lineNumber: number, line: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const stream = createReadStream(filePath, { encoding: 'utf8' })
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    let lineNumber = 0
    try {
      for await (const line of lines) {
        signal?.throwIfAborted()
        lineNumber++
        if (!line.includes('file-history-snapshot')) continue
        let entry: RawEntry
        try {
          entry = JSON.parse(line) as RawEntry
        } catch {
          continue
        }
        onEntry(entry, lineNumber, line)
      }
    } catch (err: unknown) {
      if (!isENOENT(err)) throw err
    } finally {
      lines.close()
      stream.destroy()
    }
  }

  async getSessionFileHistorySnapshots(
    sessionId: string,
    options: {
      bounded?: boolean
      /** Charge every snapshot kept, since each repeats all tracked files. */
      budget?: TranscriptReadBudget
    } = {},
  ): Promise<FileHistorySnapshot[]> {
    if (isSideChatId(sessionId)) {
      const side = getSideChat(sessionId)
      if (!side || side.closed) throw ApiError.notFound('Side chat expired')
      return []
    }
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }

    let entries: RawEntry[]
    if (options.bounded) {
      const stat = await fs.stat(found.filePath, { bigint: true })
      // The transcript is immutable between polls, but its interpreted token budget
    // also depends on editable provider settings and process-level overrides.
    const providers = await this.providerService.listProviders().catch(() => null)
    const contextRevision = createHash('sha256').update(JSON.stringify({
      activeId: providers?.activeId,
      providers: providers?.providers.map(provider => ({
        id: provider.id,
        models: provider.models,
        modelContextWindows: provider.modelContextWindows,
        model1mSupport: provider.model1mSupport,
        autoCompactWindow: provider.autoCompactWindow,
        autoCompactPercent: provider.autoCompactPercent,
      })),
      env: [
        MODEL_CONTEXT_WINDOWS_ENV_KEY, 'CLAUDE_CODE_DISABLE_1M_CONTEXT',
        'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
        'USER_TYPE', 'ANTHROPIC_BASE_URL',
        'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_AZURE_OPENAI',
      ].map(name => process.env[name] ?? null),
    })).digest('hex')
    const key = `${found.filePath}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${contextRevision}`
      let request = this.uiFileHistoryReads.get(key)
      if (!request) {
        request = withHistoryReadBudget(undefined, () => this.reduceFileHistoryBaselines(found.filePath), 'recovery')
        this.uiFileHistoryReads.set(key, request)
        while (this.uiFileHistoryReads.size > 8) this.uiFileHistoryReads.delete(this.uiFileHistoryReads.keys().next().value!)
      }
      try { entries = await request }
      catch (error) { this.uiFileHistoryReads.delete(key); throw error }
    } else if (options.budget) {
      // The index would materialize every snapshot before it could be charged.
      const budget = options.budget
      entries = []
      await this.forEachSnapshotLine(found.filePath, (entry, _lineNumber, line) => {
        if (entry.type !== 'file-history-snapshot') return
        chargeRetained(budget, line.length)
        entries.push(entry)
      }, budget.signal)
    } else {
      entries = await this.readTargetedJsonlEntries(found, ['file-history-snapshot']) ??
        (await this.readJsonlFileWithDiagnostics(found.filePath, {
          mayContainEntry: (line) => line.includes('file-history-snapshot'),
        })).entries
    }
    const snapshotsByMessageId = new Map<string, FileHistorySnapshot>()

    for (const entry of entries) {
      if (entry.type !== 'file-history-snapshot' || !entry.snapshot) continue

      const snapshotMessageId =
        typeof entry.snapshot.messageId === 'string'
          ? entry.snapshot.messageId
          : typeof entry.messageId === 'string'
            ? entry.messageId
            : null

      if (!snapshotMessageId) continue

      const beforeMapValid = !!entry.snapshot.trackedFileBackups && typeof entry.snapshot.trackedFileBackups === 'object' && !Array.isArray(entry.snapshot.trackedFileBackups)
      snapshotsByMessageId.set(snapshotMessageId, migrateFileHistorySnapshot({
        messageId: snapshotMessageId as FileHistorySnapshot['messageId'],
        trackedFileBackups: beforeMapValid ? entry.snapshot.trackedFileBackups as FileHistorySnapshot['trackedFileBackups'] : {},
        ...(!beforeMapValid ? { [malformedFileHistoryBefore]: true } : {}),
        // A corrupt completion marker must not become a legacy before-only
        // record that can silently fall through to another turn's boundary.
        ...(Object.prototype.hasOwnProperty.call(entry.snapshot, 'completedFileBackups') ? {
          completedFileBackups: entry.snapshot.completedFileBackups && typeof entry.snapshot.completedFileBackups === 'object' && !Array.isArray(entry.snapshot.completedFileBackups)
            ? entry.snapshot.completedFileBackups as FileHistorySnapshot['completedFileBackups']
            : {},
        } : {}),
        timestamp: new Date(
          entry.snapshot.timestamp || entry.timestamp || new Date().toISOString(),
        ),
      }))
    }

    return [...snapshotsByMessageId.values()]
  }

  async appendSessionTaskNotification(
    sessionId: string,
    notification: SessionTaskNotification,
  ): Promise<void> {
    const normalized = this.parsePersistedTaskNotification(
      notification,
      notification.timestamp ?? new Date(this.now()).toISOString(),
    )
    if (!normalized || !this.shouldPersistSession()) return
    if (this.clearingTaskNotificationSessions.has(sessionId)) return

    const epoch = this.taskNotificationMutationEpochs.get(sessionId) ?? 0
    const controller = new AbortController()
    const pending = {
      controller,
      promise: Promise.resolve(),
      notification: normalized,
      persisted: false,
    }
    const write = (async () => {
      const found = await this.findSessionFile(sessionId)
      if (
        !found ||
        controller.signal.aborted ||
        this.clearingTaskNotificationSessions.has(sessionId) ||
        (this.taskNotificationMutationEpochs.get(sessionId) ?? 0) !== epoch
      ) {
        return
      }

      await this.appendJsonlEntry(found.filePath, {
        type: PERSISTED_TASK_NOTIFICATION_ENTRY_TYPE,
        isMeta: true,
        taskNotification: normalized,
        timestamp: normalized.timestamp,
      }, controller.signal)
      pending.persisted = true
      this.invalidateSessionListCache()
    })()
    pending.promise = write

    let writes = this.pendingTaskNotificationWrites.get(sessionId)
    if (!writes) {
      writes = new Set()
      this.pendingTaskNotificationWrites.set(sessionId, writes)
    }
    writes.add(pending)
    try {
      await write
    } finally {
      writes.delete(pending)
      if (writes.size === 0) this.pendingTaskNotificationWrites.delete(sessionId)
    }
  }

  async getSessionTaskNotifications(
    sessionId: string,
  ): Promise<SessionTaskNotification[]> {
    const found = await this.findSessionFile(sessionId)
    if (!found) {
      throw ApiError.notFound(`Session not found: ${sessionId}`)
    }

    const entries = await this.readTargetedJsonlEntries(
      found,
      ['user', 'attachment', 'queue-operation', PERSISTED_TASK_NOTIFICATION_ENTRY_TYPE],
    ) ?? await this.readJsonlFile(found.filePath)
    return this.taskNotificationsFromEntries(entries)
  }

  private taskNotificationsFromEntries(
    entries: RawEntry[],
  ): SessionTaskNotification[] {
    const notifications = new Map<string, SessionTaskNotification>()
    for (const entry of entries) {
      const notification = entry.type === PERSISTED_TASK_NOTIFICATION_ENTRY_TYPE
        ? this.parsePersistedTaskNotification(entry.taskNotification, entry.timestamp)
        : resolveEntryMessageRole(entry) === 'user'
          ? this.parseTaskNotificationContent(entry.message?.content, entry.timestamp)
          : this.parseQueuedTaskNotification(entry)
      if (notification) {
        notifications.set(sessionTaskNotificationIdentity(notification), notification)
      }
    }
    return [...notifications.values()]
  }

  // --------------------------------------------------------------------------
  // Private helpers
  // --------------------------------------------------------------------------

  private turnLimitErrorEntryText(entry: RawEntry): string {
    const content = entry.message?.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content.flatMap(block => {
      if (!block || typeof block !== 'object') return []
      const record = block as { type?: unknown; text?: unknown }
      return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
    }).join('\n')
  }

  private isTurnLimitApiErrorEntry(entry: RawEntry): boolean {
    return (
      entry.type === 'assistant' &&
      entry.isApiErrorMessage === true &&
      this.turnLimitErrorEntryText(entry).includes('session_turn_limit_exceeded')
    )
  }

  /**
   * A turn-limit 400 is a normal trigger for the automatic /compact turn; the
   * desktop already rewrites it to a quiet notice while live. On transcript
   * reload, hide it only when the compaction it triggered actually produced a
   * boundary. If compaction failed, leave the error visible.
   */
  private hiddenTurnLimitErrors(entries: RawEntry[]): Set<RawEntry> {
    const hidden = new Set<RawEntry>()
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]!
      if (!this.isTurnLimitApiErrorEntry(entry)) continue
      for (let next = index + 1; next < entries.length; next++) {
        const candidate = entries[next]!
        if (candidate.type === 'system' && candidate.subtype === 'compact_boundary') {
          hidden.add(entry)
          break
        }
        if (
          candidate.type === 'system' &&
          candidate.subtype === 'local_command' &&
          typeof candidate.content === 'string' &&
          candidate.content.includes('Error during compaction')
        ) {
          break
        }
        if (candidate.type === 'assistant') break
        if (candidate.type === 'user' && candidate.isMeta !== true) {
          const content = candidate.message?.content
          if (candidate.isCompactSummary === true) continue
          if (
            shouldHideCommandMetadataContent(content) ||
            getCommandMetadataDisplayText(content) !== null
          ) continue
          break
        }
      }
    }
    return hidden
  }

  private entriesToMessages(entries: RawEntry[]): MessageEntry[] {
    const messages: MessageEntry[] = []
    const entriesByUuid = new Map<string, RawEntry>()
    const parentToolUseIdCache = new Map<string, string | undefined>()
    const hiddenTurnLimitErrors = this.hiddenTurnLimitErrors(entries)

    for (const entry of entries) {
      if (typeof entry.uuid === 'string' && entry.uuid.length > 0) {
        entriesByUuid.set(entry.uuid, entry)
      }
    }

    for (const entry of entries) {
      // Overlapping transcript writes can leave repeated UUIDs on disk. The
      // latest record already owns parent resolution above; project it once
      // too, so history cannot create duplicate desktop message/row identities.
      if (typeof entry.uuid === 'string' && entry.uuid && entriesByUuid.get(entry.uuid) !== entry) continue
      if (hiddenTurnLimitErrors.has(entry)) continue

      const goalLocalCommandMessage = this.goalLocalCommandEntryToMessage(entry)
      if (goalLocalCommandMessage) {
        messages.push(goalLocalCommandMessage)
        continue
      }

      // Only process transcript entries (user / assistant / system with messages)
      if (!resolveEntryMessageRole(entry)) continue

      // Checked before the isMeta skip: the batch of settled agents is isMeta.
      const backgroundContinue = this.backgroundContinueEntryToMessage(entry)
      if (backgroundContinue) {
        messages.push(backgroundContinue)
        continue
      }

      // Skip meta entries (CLI internal bookkeeping). Collaboration deliveries
      // are the exception: the isMeta prompt carries a real cross-session
      // message that must render as an ordinary user-position bubble.
      if (entry.isMeta && !parseSessionCollaborationEnvelope(entry.message?.content)) continue

      // Anything else hidden here is system plumbing. What the assistant does in
      // response to a projected notification is ordinary conversation, so it is
      // never dropped with it.
      if (this.shouldHideTranscriptEntry(entry)) continue

      // Skip non-transcript entry types
      const entryType = entry.type
      if (
        entryType !== 'user' &&
        entryType !== 'assistant' &&
        entryType !== 'system'
      ) {
        continue
      }

      const parentToolUseId = this.resolveParentToolUseId(
        entry,
        entriesByUuid,
        parentToolUseIdCache,
      )
      const msg = this.entryToMessage(entry, parentToolUseId)
      if (msg) {
        messages.push(msg)
      }
    }
    return messages
  }

  private async pathExists(targetPath: string | null): Promise<boolean> {
    if (!targetPath) return false

    try {
      const stat = await fs.stat(targetPath)
      return stat.isDirectory()
    } catch {
      return false
    }
  }

  private async pathExistsForSessionList(targetPath: string | null): Promise<boolean> {
    if (!targetPath) return false

    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.pathExists(targetPath),
        new Promise<boolean>(resolve => {
          timeout = setTimeout(() => resolve(false), SESSION_LIST_WORKSPACE_PROBE_TIMEOUT_MS)
        }),
      ])
    } finally {
      if (timeout) clearTimeout(timeout)
    }
  }

  private createCachedPathExists(
    pathExists = (targetPath: string | null) => this.pathExists(targetPath),
  ): (targetPath: string | null) => Promise<boolean> {
    const cache = new Map<string, Promise<boolean>>()
    return (targetPath) => {
      if (!targetPath) return Promise.resolve(false)
      const key = targetPath.normalize('NFC')
      const cached = cache.get(key)
      if (cached) return cached
      const pending = pathExists(targetPath)
      cache.set(key, pending)
      return pending
    }
  }

  private async resolveWorkspaceAvailability({
    workDir,
    projectRoot,
    worktreeSession,
    repository,
    pathExists = (targetPath: string | null) => this.pathExists(targetPath),
  }: {
    workDir: string | null
    projectRoot: string | null
    worktreeSession?: PersistedWorktreeSession | null
    repository?: PreparedSessionWorkspace['repository']
    pathExists?: (targetPath: string | null) => Promise<boolean>
  }): Promise<{ workDirExists: boolean; workspaceState: SessionWorkspaceState }> {
    const workDirExists = await pathExists(workDir)
    if (workDirExists) {
      return { workDirExists: true, workspaceState: 'available' }
    }

    const projectRootIsDifferent = !this.sameWorkspacePath(workDir, projectRoot)
    const projectRootExists = projectRootIsDifferent && await pathExists(projectRoot)
    const removedPersistedWorktree = projectRootExists && this.matchesPersistedWorktree({
      workDir,
      projectRoot,
      worktreeSession,
      repository,
    })

    return {
      workDirExists: false,
      workspaceState: removedPersistedWorktree ? 'worktree_removed' : 'missing',
    }
  }

  private matchesPersistedWorktree({
    workDir,
    projectRoot,
    worktreeSession,
    repository,
  }: {
    workDir: string | null
    projectRoot: string | null
    worktreeSession?: PersistedWorktreeSession | null
    repository?: PreparedSessionWorkspace['repository']
  }): boolean {
    if (!workDir || !projectRoot) return false
    if (this.sameWorkspacePath(workDir, worktreeSession?.worktreePath)) return true
    if (
      repository?.worktree &&
      this.sameWorkspacePath(workDir, repository.worktreePath)
    ) {
      return true
    }

    const normalizedWorkDir = this.normalizeWorkspacePath(workDir)
    const marker = '/.claude/worktrees/'
    const markerIndex = normalizedWorkDir.indexOf(marker)
    if (markerIndex <= 0) return false
    return this.sameWorkspacePath(
      normalizedWorkDir.slice(0, markerIndex),
      projectRoot,
    )
  }

  private sameWorkspacePath(
    left: string | null | undefined,
    right: string | null | undefined,
  ): boolean {
    if (!left || !right) return false
    return this.normalizeWorkspacePath(left) === this.normalizeWorkspacePath(right)
  }

  private normalizeWorkspacePath(targetPath: string): string {
    const normalized = normalizeDriveRootPathForPlatform(targetPath)
      .normalize('NFC')
      .replace(/\\/g, '/')
    return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
  }
}

// Singleton instance for shared use across API handlers
export const sessionService = new SessionService()
