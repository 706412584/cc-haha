import { registerBundledSkill } from '../bundledSkills.js'
import { REDTEAM_SKILL_SEEDS } from '../../redteam/redteamSkillData.js'

/**
 * 红队模式: true only inside a CLI process the desktop server launched for a
 * redteam session (it sets CC_HAHA_REDTEAM_MODE=1 on that spawn). Skill names,
 * the redteam-* subagent roles and the mcp__redteam__* tools all gate on it.
 */
export function isRedteamModeEnabled(): boolean {
  return process.env.CC_HAHA_REDTEAM_MODE === '1'
}

/**
 * Register the 23 red-team skills (ported from dsh-purge's `skills/redteam/`).
 * Content is already adapted: redteam_* tool names carry the mcp__redteam__
 * prefix, $DSH_HOME paths point at ~/.claude/cc-haha.
 *
 * Only called when the env gate is on — the 143KB data module is never loaded
 * in ordinary sessions.
 */
export function registerRedteamSkills(): void {
  for (const seed of REDTEAM_SKILL_SEEDS) {
    registerBundledSkill({
      name: seed.name,
      description: seed.description,
      whenToUse: seed.whenToUse,
      getPromptForCommand: async () => [{ type: 'text', text: seed.content }],
    })
  }
}
