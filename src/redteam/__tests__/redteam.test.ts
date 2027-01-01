import { describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { createLinkedTransportPair } from '../../services/mcp/InProcessTransport.js'
import {
  REDTEAM_EXEC_CONTEXT,
  createRedteamToolbox,
  redteamParametersToJsonSchema,
} from '../tools.js'
import { REDTEAM_SKILL_SEEDS } from '../redteamSkillData.js'
import { REDTEAM_ROLE_PROMPTS } from '../redteamRolePrompts.js'

/**
 * Windows keeps a bun:sqlite file locked for a beat after close() — retry the
 * temp-dir cleanup (same shape as conversations.test.ts's rmWithRetry).
 */
async function removeDirWithRetry(target: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rm(target, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 5) throw error
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)))
    }
  }
}

describe('red team toolbox (vendored dsh-purge tools)', () => {
  test('collects all 64 redteam_* tool specs from apply(ctx)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redteam-toolbox-'))
    try {
      const { specs } = createRedteamToolbox(root)
      expect(specs).toHaveLength(64)
      const names = specs.map((spec) => spec.name)
      expect(new Set(names).size).toBe(64)
      for (const name of names) expect(name.startsWith('redteam_')).toBe(true)
      for (const spec of specs) {
        expect(typeof spec.description).toBe('string')
        expect(spec.description.length).toBeGreaterThan(0)
        expect(typeof spec.execute).toBe('function')
      }
      // Spot-check the contract names the commander prompt relies on.
      expect(names).toContain('redteam_engagement_open')
      expect(names).toContain('redteam_preflight')
      expect(names).toContain('redteam_agent_slot')
      expect(names).toContain('redteam_score_report')
    } finally {
      await removeDirWithRetry(root)
    }
  })

  test('converts dsh parameter maps into JSON Schema (required list, arrays, nested objects)', () => {
    const root = path.join(os.tmpdir(), 'redteam-schema-check')
    const { specs } = createRedteamToolbox(root)
    const open = specs.find((spec) => spec.name === 'redteam_engagement_open')!
    const schema = redteamParametersToJsonSchema(open.parameters) as {
      type: string
      properties: Record<string, Record<string, unknown>>
      required?: string[]
    }
    expect(schema.type).toBe('object')
    expect(schema.required).toEqual(['target'])
    expect(schema.properties.target).toMatchObject({ type: 'string' })
    expect(schema.properties.scope).toMatchObject({ type: 'array', items: { type: 'string' } })
    // A nested object parameter keeps its `properties` shape.
    const add = specs.find((spec) => spec.name === 'redteam_asset_add')!
    const addSchema = redteamParametersToJsonSchema(add.parameters) as {
      properties: Record<string, Record<string, unknown>>
      required?: string[]
    }
    expect(addSchema.required).toContain('ip')
    const names = addSchema.properties.names as { items?: { properties?: Record<string, unknown> } }
    expect(names.items?.properties).toBeDefined()
  })

  test('schema conversion handles enums, booleans, arrays, invalid nodes and empty parameter lists', () => {
    expect(redteamParametersToJsonSchema(undefined)).toEqual({ type: 'object', properties: {} })
    const schema = redteamParametersToJsonSchema({
      action: { type: 'string', required: true, enum: ['status', 'acquire'], description: 'x' },
      flag: { type: 'boolean' },
      count: { type: 'number' },
      weird: null,
      list: { type: 'array', items: { type: 'string' } },
    }) as {
      type: string
      properties: Record<string, Record<string, unknown>>
      required?: string[]
    }
    expect(schema.required).toEqual(['action'])
    expect(schema.properties.action).toEqual({ type: 'string', description: 'x', enum: ['status', 'acquire'] })
    expect(schema.properties.flag).toEqual({ type: 'boolean' })
    expect(schema.properties.count).toEqual({ type: 'number' })
    expect(schema.properties.weird).toEqual({ type: 'string' })
    expect(schema.properties.list).toEqual({ type: 'array', items: { type: 'string' } })
  })

  test('tools write to the sqlite fact store through the synthetic session context', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redteam-toolbox-run-'))
    try {
      const { specs, store } = createRedteamToolbox(root)
      const run = async (name: string, args: Record<string, unknown>) => {
        const spec = specs.find((candidate) => candidate.name === name)!
        return JSON.parse(String(await spec.execute!(args, REDTEAM_EXEC_CONTEXT)))
      }
      const opened = await run('redteam_engagement_open', { target: '示例单位' })
      expect(opened.ok).toBe(true)
      expect(opened.engagement.name).toBe('示例单位')

      const added = await run('redteam_asset_add', { ip: '10.0.0.5', provenance: 'active' })
      expect(added.ok).toBe(true)

      const stats = await run('redteam_asset_stats', {})
      expect(stats.ok).toBe(true)
      expect(stats.stats?.assets ?? stats.counts?.assets).toBe(1)
      ;(store as unknown as { close?: () => void }).close?.()
    } finally {
      await removeDirWithRetry(root)
    }
  })

  test('redteam_poc_add only reads content from inside pocs/ (no arbitrary local file read)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redteam-poc-path-'))
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'redteam-outside-'))
    try {
      const secretFile = path.join(outside, 'secret.txt')
      await fs.writeFile(secretFile, 'TOP-SECRET', 'utf8')
      const { specs, store } = createRedteamToolbox(root)
      const add = specs.find((candidate) => candidate.name === 'redteam_poc_add')!
      const run = async (args: Record<string, unknown>) =>
        JSON.parse(String(await add.execute!(args, REDTEAM_EXEC_CONTEXT)))

      // Absolute path outside pocs/ is rejected (redteam_poc_get would otherwise
      // echo the file's contents back to the model).
      const absolute = await run({ title: '绝对路径', path: secretFile })
      expect(absolute.ok).toBe(false)
      expect(String(absolute.error)).toContain('outside allowed roots')

      // Relative traversal out of pocs/ is rejected too.
      const traversal = await run({ title: '相对穿越', path: path.join('..', '..', path.basename(outside), 'secret.txt') })
      expect(traversal.ok).toBe(false)

      // A file inside pocs/ still works (relative path).
      await fs.mkdir(path.join(root, 'pocs'), { recursive: true })
      await fs.writeFile(path.join(root, 'pocs', 'local-poc.sh'), 'echo inside', 'utf8')
      const inside = await run({ title: '本地 POC', path: 'local-poc.sh', kind: 'poc' })
      expect(inside.ok).toBe(true)
      expect(inside.created).toBe(true)
      ;(store as unknown as { close?: () => void }).close?.()
    } finally {
      await removeDirWithRetry(outside)
      await removeDirWithRetry(root)
    }
  })
})

describe('red team skill + role data', () => {
  test('carries 23 skills with MCP-prefixed tool names and cc-haha paths', () => {
    expect(REDTEAM_SKILL_SEEDS).toHaveLength(23)
    for (const seed of REDTEAM_SKILL_SEEDS) {
      expect(seed.name.length).toBeGreaterThan(0)
      expect(seed.content.length).toBeGreaterThan(0)
      expect(seed.content).not.toContain('$DSH_HOME')
      // No dsh-purge leftovers: preflight checks `~/...` paths against the
      // cc-haha data root, and "dsh web" is not a process that exists here.
      expect(seed.content).not.toContain('.dsh/')
      expect(seed.content).not.toContain('dsh web')
    }
    const nuclei = REDTEAM_SKILL_SEEDS.find((seed) => seed.name === 'nuclei-scan')!
    expect(nuclei.content).toContain('mcp__redteam__redteam_')
  })

  test('carries the five execution role prompts', () => {
    const roles = Object.keys(REDTEAM_ROLE_PROMPTS).sort()
    expect(roles).toEqual(['assess', 'exploit', 'internal', 'recon', 'vuln-scan'])
    for (const role of roles) {
      const prompt = REDTEAM_ROLE_PROMPTS[role as keyof typeof REDTEAM_ROLE_PROMPTS]
      expect(prompt.length).toBeGreaterThan(100)
      expect(prompt).not.toContain('$DSH_HOME')
    }
  })
})

describe('red team in-process MCP server', () => {
  test('lists 64 tools and dispatches a call through the linked transport pair', async () => {
    const tmpConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'redteam-mcp-'))
    const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = tmpConfigDir
    try {
      const { createRedteamMcpServerForCli } = await import('../mcpServer.js')
      const server = createRedteamMcpServerForCli()
      const [clientTransport, serverTransport] = createLinkedTransportPair()
      await server.connect(serverTransport)
      const client = new Client({ name: 'redteam-test', version: '0.0.1' })
      await client.connect(clientTransport)
      try {
        const listed = await client.listTools()
        expect(listed.tools).toHaveLength(64)
        const openTool = listed.tools.find((tool) => tool.name === 'redteam_engagement_open')!
        expect(openTool.inputSchema.type).toBe('object')

        const called = await client.callTool({
          name: 'redteam_engagement_open',
          arguments: { target: '测试单位' },
        }) as { content: Array<{ type: string; text?: string }>; isError?: boolean }
        expect(called.isError).not.toBe(true)
        expect(called.content[0]?.text).toContain('测试单位')

        const unknown = await client.callTool({ name: 'not_a_redteam_tool', arguments: {} }) as {
          content: Array<{ type: string; text?: string }>
          isError?: boolean
        }
        expect(unknown.isError).toBe(true)
        expect(unknown.content[0]?.text).toContain('Unknown red team tool')
      } finally {
        await client.close()
        await server.close()
        const { getSharedRedteamToolbox } = await import('../tools.js')
        ;(getSharedRedteamToolbox().store as unknown as { close?: () => void }).close?.()
      }
    } finally {
      if (originalConfigDir !== undefined) process.env.CLAUDE_CONFIG_DIR = originalConfigDir
      else delete process.env.CLAUDE_CONFIG_DIR
      await removeDirWithRetry(tmpConfigDir)
    }
  })
})
