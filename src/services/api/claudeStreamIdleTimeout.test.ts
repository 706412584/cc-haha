import { describe, expect, test } from 'bun:test'
import { resolveStreamIdleTimeoutMs } from './claude.js'

describe('resolveStreamIdleTimeoutMs', () => {
  test('caps compact requests at the 90s idle budget', () => {
    expect(resolveStreamIdleTimeoutMs('compact', 240_000)).toBe(90_000)
    expect(resolveStreamIdleTimeoutMs('compact', 90_000)).toBe(90_000)
  })

  test('keeps the configured value for ordinary queries', () => {
    expect(resolveStreamIdleTimeoutMs('repl_main_thread', 240_000)).toBe(240_000)
    expect(resolveStreamIdleTimeoutMs('agent:sub-1', 240_000)).toBe(240_000)
    expect(resolveStreamIdleTimeoutMs(undefined, 240_000)).toBe(240_000)
  })

  test('a lower configured idle timeout still wins for compact', () => {
    expect(resolveStreamIdleTimeoutMs('compact', 30_000)).toBe(30_000)
  })
})
