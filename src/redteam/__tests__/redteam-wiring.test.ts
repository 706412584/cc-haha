import { afterEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { isRedteamMCPServer, isRedteamMCPServerEnabled } from '../common.js'
import { REDTEAM_AGENTS } from '../../tools/AgentTool/built-in/redteamAgents.js'

const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
const originalRedteamMode = process.env.CC_HAHA_REDTEAM_MODE

afterEach(() => {
  if (originalConfigDir !== undefined) process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  else delete process.env.CLAUDE_CONFIG_DIR
  if (originalRedteamMode !== undefined) process.env.CC_HAHA_REDTEAM_MODE = originalRedteamMode
  else delete process.env.CC_HAHA_REDTEAM_MODE
})

describe('redteam MCP wiring', () => {
  test('setupRedteamMCP returns the 64 mcp__redteam__ names and a stdio server config', async () => {
    process.env.CLAUDE_CONFIG_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'redteam-setup-'))
    const { setupRedteamMCP } = await import('../setup.js')
    const setup = setupRedteamMCP()
    expect(setup.allowedTools).toHaveLength(64)
    expect(setup.allowedTools).toContain('mcp__redteam__redteam_engagement_open')
    for (const name of setup.allowedTools) expect(name.startsWith('mcp__redteam__redteam_')).toBe(true)
    expect(setup.mcpConfig.redteam).toMatchObject({ type: 'stdio', scope: 'dynamic' })
  })

  test('isRedteamMCPServer matches only the redteam server name', () => {
    expect(isRedteamMCPServer('redteam')).toBe(true)
    expect(isRedteamMCPServer('computer-use')).toBe(false)
  })

  test('in-process red team server is gated on CC_HAHA_REDTEAM_MODE=1 (a user server named redteam is not hijacked)', () => {
    // Ordinary session: a user/project MCP server named `redteam` must not hit
    // the in-process branch.
    delete process.env.CC_HAHA_REDTEAM_MODE
    expect(isRedteamMCPServerEnabled('redteam')).toBe(false)
    process.env.CC_HAHA_REDTEAM_MODE = 'true'
    expect(isRedteamMCPServerEnabled('redteam')).toBe(false)
    // Redteam session CLI: the injected config is intercepted.
    process.env.CC_HAHA_REDTEAM_MODE = '1'
    expect(isRedteamMCPServerEnabled('redteam')).toBe(true)
    expect(isRedteamMCPServerEnabled('computer-use')).toBe(false)
  })
})

describe('redteam built-in agents', () => {
  test('getBuiltInAgents adds the five redteam-* roles only while CC_HAHA_REDTEAM_MODE=1', async () => {
    const { getBuiltInAgents } = await import('../../tools/AgentTool/builtInAgents.js')
    delete process.env.CC_HAHA_REDTEAM_MODE
    expect(getBuiltInAgents().map((agent) => agent.agentType)).not.toContain('redteam-recon')

    // Same predicate as main.tsx / bundled skills: only the exact value '1'.
    process.env.CC_HAHA_REDTEAM_MODE = 'true'
    expect(getBuiltInAgents().map((agent) => agent.agentType)).not.toContain('redteam-recon')

    process.env.CC_HAHA_REDTEAM_MODE = '1'
    const types = getBuiltInAgents().map((agent) => agent.agentType)
    expect(types).toContain('redteam-recon')
    expect(types).toContain('redteam-internal')
  }, 30_000)

  test('exposes the five redteam-* execution roles with their role prompts', () => {
    const types = REDTEAM_AGENTS.map((agent) => agent.agentType)
    expect(types).toEqual([
      'redteam-recon',
      'redteam-assess',
      'redteam-vuln-scan',
      'redteam-exploit',
      'redteam-internal',
    ])
    for (const agent of REDTEAM_AGENTS) {
      expect(agent.source).toBe('built-in')
      expect(agent.tools).toEqual(['*'])
      expect(agent.whenToUse.length).toBeGreaterThan(0)
      expect(agent.getSystemPrompt({} as never).length).toBeGreaterThan(100)
    }
  })
})

describe('redteam bundled skills gate', () => {
  test('initBundledSkills registers the 23 red team skills only while CC_HAHA_REDTEAM_MODE=1', async () => {
    const { clearBundledSkills, getBundledSkills } = await import('../../skills/bundledSkills.js')
    const { initBundledSkills } = await import('../../skills/bundled/index.js')
    const { isRedteamModeEnabled } = await import('../../skills/bundled/redteam.js')

    // Off: the gate reports disabled and no redteam skill appears.
    delete process.env.CC_HAHA_REDTEAM_MODE
    expect(isRedteamModeEnabled()).toBe(false)
    clearBundledSkills()
    initBundledSkills()
    expect(getBundledSkills().some((skill) => skill.name === 'nuclei-scan')).toBe(false)

    // On: all 23 redteam skills register (names from the dsh-purge library).
    process.env.CC_HAHA_REDTEAM_MODE = '1'
    expect(isRedteamModeEnabled()).toBe(true)
    clearBundledSkills()
    initBundledSkills()
    const names = getBundledSkills().map((skill) => skill.name)
    expect(names).toContain('nuclei-scan')
    expect(names).toContain('fofa-recon')
    expect(names).toContain('gogo-intranet')
    const redteamSkills = getBundledSkills().filter((skill) =>
      ['nuclei-scan', 'fofa-recon', 'gogo-intranet', 'redteam-setup'].includes(skill.name),
    )
    expect(redteamSkills).toHaveLength(4)
    const blocks = await redteamSkills[0]!.getPromptForCommand('', {} as never)
    expect((blocks[0] as { text?: string }).text).toContain('mcp__redteam__redteam_')

    // Restore the registry for later tests in this process.
    delete process.env.CC_HAHA_REDTEAM_MODE
    clearBundledSkills()
    initBundledSkills()
  }, 30_000)
})
