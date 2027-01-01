/**
 * In-process MCP server exposing the 64 red team tools (`redteam_*`).
 *
 * Mirrors the computer-use MCP server path: `src/services/mcp/client.ts`
 * intercepts the `redteam` server name and connects this Server object over an
 * in-process transport instead of spawning a subprocess. The CLI only adds the
 * server to its dynamic MCP config when the process was launched for a redteam
 * session (`CC_HAHA_REDTEAM_MODE=1`), so other sessions never see these tools.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { REDTEAM_MCP_SERVER_NAME } from './common.js'
import {
  REDTEAM_EXEC_CONTEXT,
  getSharedRedteamToolbox,
  redteamParametersToJsonSchema,
} from './tools.js'

export function createRedteamMcpServerForCli(): Server {
  const { specs } = getSharedRedteamToolbox()

  const server = new Server(
    { name: REDTEAM_MCP_SERVER_NAME, version: '0.1.0' },
    { capabilities: { tools: {} } },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: specs.map((spec) => ({
      name: spec.name,
      description: spec.description,
      inputSchema: redteamParametersToJsonSchema(spec.parameters) as {
        type: 'object'
        properties?: Record<string, object>
      },
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name
    const spec = specs.find((candidate) => candidate.name === name)
    if (!spec || typeof spec.execute !== 'function') {
      return {
        content: [{ type: 'text', text: `Unknown red team tool: ${name}` }],
        isError: true,
      }
    }
    try {
      const result = await spec.execute(request.params.arguments ?? {}, REDTEAM_EXEC_CONTEXT)
      const text = typeof result === 'string' ? result : JSON.stringify(result)
      return { content: [{ type: 'text', text }] }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }, null, 2) }],
        isError: true,
      }
    }
  })

  return server
}
