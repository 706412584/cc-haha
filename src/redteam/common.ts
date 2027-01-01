import { normalizeNameForMCP } from '../services/mcp/normalization.js'

/** Name of the in-process red team MCP server (tools are `mcp__redteam__redteam_*`). */
export const REDTEAM_MCP_SERVER_NAME = 'redteam'

/** True for the red team MCP server (config name, after MCP normalization). */
export function isRedteamMCPServer(name: string): boolean {
  return normalizeNameForMCP(name) === REDTEAM_MCP_SERVER_NAME
}

/**
 * Whether the in-process red team MCP server should serve this config.
 *
 * Both conditions are required: the name AND the per-process env gate
 * (CC_HAHA_REDTEAM_MODE=1, set only on the CLI process the desktop server
 * spawns for a redteam session). Without the env check, any user/project MCP
 * server that happens to be named `redteam` would be hijacked in ordinary
 * sessions — and opening the shared toolbox creates the fact store as a side
 * effect.
 */
export function isRedteamMCPServerEnabled(name: string): boolean {
  return process.env.CC_HAHA_REDTEAM_MODE === '1' && isRedteamMCPServer(name)
}
