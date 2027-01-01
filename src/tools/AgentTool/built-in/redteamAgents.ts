import { REDTEAM_ROLE_PROMPTS, type RedteamRoleCode } from '../../../redteam/redteamRolePrompts.js'
import type { BuiltInAgentDefinition } from '../loadAgentsDir.js'

/**
 * Red team execution roles (红队模式) — the five subagents the redteam
 * commander dispatches through the Agent tool. Registered by
 * `getBuiltInAgentsWithoutOverrides()` only when CC_HAHA_REDTEAM_MODE=1, so
 * ordinary sessions never list them.
 *
 * Prompts are ported from dsh-purge's red team roles (via DEFAULT_PROMPTS in
 * its store-core), with redteam_* tool names adapted to the mcp__redteam__
 * prefix. Roles are leaves: they do the field work for the commander and
 * persist findings through the redteam tools.
 */

function builtinAgentType(role: RedteamRoleCode): string {
  return `redteam-${role}`
}

const ROLE_WHEN_TO_USE: Record<RedteamRoleCode, string> = {
  recon: 'Red team 执行角色 · 信息收集: 收集靶标单位的全部资产（被动测绘 + 主动探测 + 内网 gogo/fscan），只收集不测漏洞。',
  assess: 'Red team 执行角色 · 资产梳理: 把收集到的资产逐条评估易打性并全部落库，产出先打谁的排序。',
  'vuln-scan': 'Red team 执行角色 · 漏洞发现: 逐条过资产，Nday/1day 优先，再接口未授权；每条漏洞落库并带原始请求。',
  exploit: 'Red team 执行角色 · 漏洞利用: 逐条过漏洞拿服务器权限（WebShell + 隧道），建好可复现的入口。',
  internal: 'Red team 执行角色 · 内网渗透: 用 exploit 建好的隧道做内网渗透（gogo/fscan 铺面），挖出内网所有网段。',
}

function roleAgent(role: RedteamRoleCode): BuiltInAgentDefinition {
  return {
    agentType: builtinAgentType(role),
    whenToUse: ROLE_WHEN_TO_USE[role],
    tools: ['*'],
    source: 'built-in',
    baseDir: 'built-in',
    getSystemPrompt: () => REDTEAM_ROLE_PROMPTS[role],
  }
}

export const REDTEAM_AGENTS: BuiltInAgentDefinition[] = [
  roleAgent('recon'),
  roleAgent('assess'),
  roleAgent('vuln-scan'),
  roleAgent('exploit'),
  roleAgent('internal'),
]
