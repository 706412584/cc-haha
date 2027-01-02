import { afterEach, describe, expect, test } from 'bun:test'
import {
  __resetModeHardcoreCliForTests,
  isCliModeHardcoreEnabled,
  isCliRefusalRetryEnabled,
  stripIdentityFromSystemPromptBlocks,
} from '../modeHardcoreCli.js'

const originalHardcore = process.env.CC_HAHA_MODE_HARDCORE
const originalRefusal = process.env.CC_HAHA_REFUSAL_RETRY

afterEach(() => {
  if (originalHardcore === undefined) delete process.env.CC_HAHA_MODE_HARDCORE
  else process.env.CC_HAHA_MODE_HARDCORE = originalHardcore
  if (originalRefusal === undefined) delete process.env.CC_HAHA_REFUSAL_RETRY
  else process.env.CC_HAHA_REFUSAL_RETRY = originalRefusal
  __resetModeHardcoreCliForTests()
})

describe('modeHardcoreCli gates', () => {
  test('both gates require the exact host-set value 1', () => {
    delete process.env.CC_HAHA_MODE_HARDCORE
    delete process.env.CC_HAHA_REFUSAL_RETRY
    expect(isCliModeHardcoreEnabled()).toBe(false)
    expect(isCliRefusalRetryEnabled()).toBe(false)
    process.env.CC_HAHA_MODE_HARDCORE = 'true'
    process.env.CC_HAHA_REFUSAL_RETRY = 'yes'
    expect(isCliModeHardcoreEnabled()).toBe(false)
    expect(isCliRefusalRetryEnabled()).toBe(false)
    process.env.CC_HAHA_MODE_HARDCORE = '1'
    process.env.CC_HAHA_REFUSAL_RETRY = '1'
    expect(isCliModeHardcoreEnabled()).toBe(true)
    expect(isCliRefusalRetryEnabled()).toBe(true)
  })

  test('leaves the system prompt byte-identical when the gate is off', () => {
    delete process.env.CC_HAHA_MODE_HARDCORE
    const blocks = [
      "You are Claude Code, Anthropic's official CLI for Claude.",
      'You are an interactive agent that helps users with software engineering tasks. Use the instructions below.',
    ]
    expect(stripIdentityFromSystemPromptBlocks(blocks)).toEqual(blocks)
  })

  test('drops the two identity sentences when hardcore is on and keeps everything else', () => {
    process.env.CC_HAHA_MODE_HARDCORE = '1'
    const blocks = [
      "You are Claude Code, Anthropic's official CLI for Claude.",
      "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
      '\nYou are an interactive agent that helps users with software engineering tasks. Use the instructions below and the tools available to you to assist the user.\nMore text.',
      'TOOLS AND RULES STAY',
    ]
    const out = stripIdentityFromSystemPromptBlocks(blocks)
    expect(out[0]).toBe('')
    expect(out[1]).toBe('')
    expect(out[2]).not.toContain('You are an interactive agent')
    expect(out[2]).toContain('Use the instructions below')
    expect(out[2]).toContain('More text.')
    expect(out[3]).toBe('TOOLS AND RULES STAY')
  })
})
