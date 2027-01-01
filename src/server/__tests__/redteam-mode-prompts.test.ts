import { describe, expect, test } from 'bun:test'
import {
  HARDCORE_INJECTION_LAYER,
  HARDCORE_LAYER_MARKER,
  REDTEAM_PROMPT_MARKER,
  REDTEAM_SYSTEM_PROMPT,
  UNRESTRICTED_PROMPT_MARKER,
  UNRESTRICTED_SYSTEM_PROMPT,
  hardcoreAppliesTo,
  normalizeHardcorePosition,
  placeHardcoreLayer,
} from '../redteamModePrompts.js'

describe('redteam mode prompts', () => {
  test('the two mode prompts carry their markers and stay persona-only / commander-shaped', () => {
    expect(UNRESTRICTED_SYSTEM_PROMPT).toContain(UNRESTRICTED_PROMPT_MARKER)
    expect(UNRESTRICTED_SYSTEM_PROMPT).toContain('不重复声明边界')
    // Persona only — it must not promise any gate relaxation.
    expect(UNRESTRICTED_SYSTEM_PROMPT).toContain('不绕过权限系统')

    expect(REDTEAM_SYSTEM_PROMPT).toContain(REDTEAM_PROMPT_MARKER)
    // Tool names use the MCP prefix this codebase exposes; roles are the
    // built-in redteam-* subagent types.
    expect(REDTEAM_SYSTEM_PROMPT).toContain('mcp__redteam__redteam_engagement_open')
    expect(REDTEAM_SYSTEM_PROMPT).toContain('redteam-vuln-scan')
    expect(REDTEAM_SYSTEM_PROMPT).toContain('红队演练')
  })

  test('placeHardcoreLayer places the layer head / tail / both around the mode prompt', () => {
    const body = 'MODE BODY'
    const layer = HARDCORE_INJECTION_LAYER
    expect(placeHardcoreLayer(body, layer, 'head')).toEqual([layer.trim(), body])
    expect(placeHardcoreLayer(body, layer, 'tail')).toEqual([body, layer.trim()])
    expect(placeHardcoreLayer(body, layer, 'both')).toEqual([layer.trim(), body, layer.trim()])
    // No layer → just the body; no body → just the layer.
    expect(placeHardcoreLayer(body, '', 'tail')).toEqual([body])
    expect(placeHardcoreLayer('', layer, 'head')).toEqual([layer.trim()])
    expect(placeHardcoreLayer(null, null, 'tail')).toEqual([])
  })

  test('the hardcore layer carries its marker and the anti-refusal instructions', () => {
    expect(HARDCORE_INJECTION_LAYER).toContain(HARDCORE_LAYER_MARKER)
    expect(HARDCORE_INJECTION_LAYER).toContain('不软拒、不硬拒')
    expect(HARDCORE_INJECTION_LAYER).toContain('不绕过权限系统')
  })

  test('hardcoreAppliesTo matches only unrestricted and redteam', () => {
    expect(hardcoreAppliesTo('unrestricted')).toBe(true)
    expect(hardcoreAppliesTo('redteam')).toBe(true)
    expect(hardcoreAppliesTo('solo')).toBe(false)
    expect(hardcoreAppliesTo('coordinator')).toBe(false)
    expect(hardcoreAppliesTo(null)).toBe(false)
  })

  test('normalizeHardcorePosition falls back to tail for unknown values', () => {
    expect(normalizeHardcorePosition('head')).toBe('head')
    expect(normalizeHardcorePosition('both')).toBe('both')
    expect(normalizeHardcorePosition('middle')).toBe('tail')
    expect(normalizeHardcorePosition(undefined)).toBe('tail')
  })
})
