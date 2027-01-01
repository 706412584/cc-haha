/**
 * Wrapper that turns the vendored dsh-purge red team tool definitions into a
 * list of MCP-compatible tool specs.
 *
 * The vendored `vendor/tools.js` is a Cordis plugin whose `apply(ctx)` calls
 * `ctx.tools.register(...)` 64 times and reads `ctx.redteam` (the fact store),
 * `ctx.get('skills')` (skill listing for `redteam_preflight`) and
 * `ctx.get('subagents')` (live concurrency; absent here — the slot reservation
 * fallback still works). We provide a minimal stub ctx that collects the
 * registered specs and answer `skills` with the bundled redteam skill data.
 *
 * Session semantics: cc-haha runs one CLI process per session, so the store's
 * "root session" binding model collapses to a single synthetic session id —
 * every tool call in this process (main agent and its subagents) shares it.
 */

import { join } from 'node:path'
import { getCcHahaDir } from '../utils/envUtils.js'
import { apply } from './vendor/tools.js'
import { RedteamStore } from './vendor/store-core.js'
import { REDTEAM_SKILL_SEEDS } from './redteamSkillData.js'

/** A tool spec as registered by the vendored `apply(ctx)`. */
export type RedteamToolSpec = {
  name: string
  description: string
  /** dsh parameter map: `{ paramName: { type, required?, description?, enum?, items?, properties? } }`. */
  parameters?: Record<string, unknown>
  execute?: (args: Record<string, unknown>, exec: unknown) => Promise<unknown> | unknown
}

/** Synthetic tool-exec context: one session per CLI process (see module doc). */
export const REDTEAM_SESSION_ID = 'cc-haha-redteam-session'
export const REDTEAM_EXEC_CONTEXT = {
  agent: { session: { id: REDTEAM_SESSION_ID, header: {} } },
}

/** Minimal skill service shape `redteam_preflight` expects (`list()` / `get()`). */
function createSkillsStub() {
  const summaries = REDTEAM_SKILL_SEEDS.map((seed) => ({
    name: seed.name,
    description: seed.description,
    whenToUse: seed.whenToUse,
    content: seed.content,
    library: 'redteam',
  }))
  return {
    async list() {
      return summaries
    },
    async get(name: string) {
      const seed = REDTEAM_SKILL_SEEDS.find((item) => item.name === name)
      return seed ? { content: seed.content, path: undefined } : undefined
    },
  }
}

export type RedteamToolbox = {
  store: RedteamStore
  specs: RedteamToolSpec[]
}

/**
 * Build the fact store + collect the 64 tool specs by running the vendored
 * plugin's `apply(ctx)` against the stub ctx.
 */
export function createRedteamToolbox(root: string): RedteamToolbox {
  const store = new RedteamStore(root)
  const specs: RedteamToolSpec[] = []
  const skillsStub = createSkillsStub()
  const ctx = {
    redteam: store,
    tools: {
      register(spec: RedteamToolSpec) {
        specs.push(spec)
      },
    },
    effect<T>(fn: () => T): (() => void) | undefined {
      try {
        const result = fn()
        return typeof result === 'function' ? (result as () => void) : undefined
      } catch {
        return undefined
      }
    },
    on(): () => void {
      return () => {}
    },
    get(name: string): unknown {
      if (name === 'skills') return skillsStub
      return undefined
    },
    logger: console,
  }
  apply(ctx as never)
  return { store, specs }
}

let sharedToolbox: RedteamToolbox | null = null

/** The fact-store root: `$CLAUDE_CONFIG_DIR/cc-haha/redteam` (default ~/.claude/cc-haha/redteam). */
export function getRedteamRoot(): string {
  return join(getCcHahaDir(), 'redteam')
}

/**
 * Process-wide toolbox singleton. Both `setupRedteamMCP` (main.tsx, to build
 * the allowed-tools list) and the in-process MCP server (client.ts) share it,
 * so the store opens and the specs are collected once per CLI process.
 */
export function getSharedRedteamToolbox(): RedteamToolbox {
  if (!sharedToolbox) sharedToolbox = createRedteamToolbox(getRedteamRoot())
  return sharedToolbox
}

/** Convert one dsh schema node (leaf or nested object) into JSON Schema. */
function toJsonSchemaNode(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return { type: 'string' }
  const spec = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  if (typeof spec.type === 'string') out.type = spec.type
  if (typeof spec.description === 'string') out.description = spec.description
  if (Array.isArray(spec.enum)) out.enum = spec.enum
  if (spec.items !== undefined) out.items = toJsonSchemaNode(spec.items)
  if (spec.properties && typeof spec.properties === 'object' && !Array.isArray(spec.properties)) {
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const [key, value] of Object.entries(spec.properties as Record<string, unknown>)) {
      properties[key] = toJsonSchemaNode(value)
      if (value && typeof value === 'object' && (value as { required?: unknown }).required === true) {
        required.push(key)
      }
    }
    out.type = 'object'
    out.properties = properties
    if (required.length > 0) out.required = required
    if (typeof spec.additionalProperties === 'boolean') out.additionalProperties = spec.additionalProperties
  }
  return out
}

/**
 * Convert the dsh flat parameter map (`{ name: { type, required: true, ... } }`)
 * into a JSON Schema object for MCP `tools[].inputSchema`.
 */
export function redteamParametersToJsonSchema(
  parameters: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [key, value] of Object.entries(parameters ?? {})) {
    properties[key] = toJsonSchemaNode(value)
    if (value && typeof value === 'object' && (value as { required?: unknown }).required === true) {
      required.push(key)
    }
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}
