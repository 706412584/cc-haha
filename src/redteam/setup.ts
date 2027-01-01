import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildMcpToolName } from '../services/mcp/mcpStringUtils.js'
import type { ScopedMcpServerConfig } from '../services/mcp/types.js'
import { isInBundledMode } from '../utils/bundledMode.js'
import { REDTEAM_MCP_SERVER_NAME } from './common.js'
import { getSharedRedteamToolbox } from './tools.js'

/**
 * Build the dynamic MCP config + allowed-tool list for the red team tools.
 *
 * Mirrors `setupComputerUseMCP`: `command/args` are never spawned — the MCP
 * client intercepts the `redteam` server name (only while
 * `CC_HAHA_REDTEAM_MODE === '1'`) and connects the in-process server instead;
 * the config only needs to exist with `type: 'stdio'` to hit that branch.
 * `command/args` are placeholders (they reference a `cli.js` that does not
 * exist) — do not assume they are executable; if the interception branch were
 * ever skipped, spawning them would fail with a confusing error.
 * Called from `main.tsx` when `CC_HAHA_REDTEAM_MODE=1`.
 */
export function setupRedteamMCP(): {
  mcpConfig: Record<string, ScopedMcpServerConfig>
  allowedTools: string[]
} {
  const { specs } = getSharedRedteamToolbox()
  const allowedTools = specs.map((spec) => buildMcpToolName(REDTEAM_MCP_SERVER_NAME, spec.name))

  const args = isInBundledMode()
    ? ['--redteam-mcp']
    : [join(fileURLToPath(import.meta.url), '..', 'cli.js'), '--redteam-mcp']

  return {
    mcpConfig: {
      [REDTEAM_MCP_SERVER_NAME]: {
        type: 'stdio',
        command: process.execPath,
        args,
        scope: 'dynamic',
      } as const,
    },
    allowedTools,
  }
}
