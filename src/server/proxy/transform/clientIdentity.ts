/**
 * Client-identity system prompt prefixes, stripped from OpenAI-compatible
 * upstream instructions.
 *
 * Gateways such as api.xingchiapi.com and api.keyruo.com only allow their
 * OpenAI models for official interactive coding clients. As of 2026-12-25 they
 * also fingerprint the request body: an `instructions` field carrying Claude
 * Code's system-prompt identity gets `403 client_not_allowed` ("本站 OpenAI 模型
 * 仅支持最新官方交互式编程客户端使用，请升级客户端至最新版本后重试"). Raising the
 * Codex User-Agent does not help; the check reads the prompt itself. The
 * identity sentence only names the client, not the task, so dropping it keeps
 * the rest of the system prompt intact.
 */

import {
  CLAUDE_AGENT_SDK_CLAUDE_CODE_PRESET_PREFIX,
  CLAUDE_AGENT_SDK_SYSPROMPT_PREFIX,
  CLAUDE_CODE_SYSPROMPT_PREFIX,
} from '../../../constants/claudeCodeCompatibility.js'

const CLAUDE_CODE_IDENTITY_PREFIXES = [
  CLAUDE_CODE_SYSPROMPT_PREFIX,
  CLAUDE_AGENT_SDK_CLAUDE_CODE_PRESET_PREFIX,
  CLAUDE_AGENT_SDK_SYSPROMPT_PREFIX,
] as const

/**
 * True when outgoing request headers declare the Codex CLI identity: the
 * `originator: codex_cli_rs` header or a `User-Agent` naming `codex_cli_rs/...`
 * (the Codex identity template in clientIdentityTemplates.ts sets both).
 *
 * Gateways that whitelist Codex clients fingerprint the body as well, so the
 * Claude Code identity sentence may only be dropped when the request claims to
 * be Codex — other OpenAI-format upstreams keep the system prompt as sent.
 */
export function hasCodexClientIdentity(headers: Record<string, string>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (lower === 'originator' && value.trim().toLowerCase() === 'codex_cli_rs') return true
    if (lower === 'user-agent' && /(?:^|[,\s])codex_cli_rs\//i.test(value)) return true
  }
  return false
}

/**
 * Remove a leading Claude Code client-identity sentence from a system block.
 * An exact identity block becomes empty; when the sentence is followed by
 * more prompt text, only the leading separator is removed.
 */
export function stripClaudeCodeIdentityPrefix(text: string): string {
  for (const prefix of CLAUDE_CODE_IDENTITY_PREFIXES) {
    if (!text.startsWith(prefix)) continue
    const rest = text.slice(prefix.length)
    return rest.trim() ? rest.replace(/^\s+/, '') : ''
  }
  return text
}
