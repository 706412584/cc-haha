import { normalizeNameForMCP } from '../services/mcp/normalization.js'

/** Name of the in-process red team MCP server (tools are `mcp__redteam__redteam_*`). */
export const REDTEAM_MCP_SERVER_NAME = 'redteam'

/** True for the red team MCP server (config name, after MCP normalization). */
export function isRedteamMCPServer(name: string): boolean {
  return normalizeNameForMCP(name) === REDTEAM_MCP_SERVER_NAME
}
