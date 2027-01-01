import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Load-time migration of the per-session mode maps: the new unrestricted/redteam
 * flavors persist, the hidden legacy `re` value is dropped, and persisted
 * coordinator (编排模式) flags are cleared so a hidden mode cannot stay active.
 */
describe('sessionRuntimeStore persisted mode migration', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('loads solo/unrestricted/redteam pipeline flavors and drops legacy re and unknown values', async () => {
    localStorage.setItem('cc-haha-session-pipeline-mode', JSON.stringify({
      a: 'solo',
      b: 'unrestricted',
      c: 'redteam',
      d: 're',
      e: 'bogus',
    }))
    const { useSessionRuntimeStore } = await import('./sessionRuntimeStore')
    expect(useSessionRuntimeStore.getState().pipelineModes).toEqual({
      a: 'solo',
      b: 'unrestricted',
      c: 'redteam',
    })
  })

  it('drops persisted coordinator (hidden) flags and clears their storage key', async () => {
    localStorage.setItem('cc-haha-session-coordinator', JSON.stringify({ a: true }))
    const { useSessionRuntimeStore } = await import('./sessionRuntimeStore')
    expect(useSessionRuntimeStore.getState().coordinatorModes).toEqual({})
    expect(localStorage.getItem('cc-haha-session-coordinator')).toBeNull()
  })

  it('clears the coordinator storage key even when the stored value is malformed', async () => {
    localStorage.setItem('cc-haha-session-coordinator', '{not json')
    const { useSessionRuntimeStore } = await import('./sessionRuntimeStore')
    expect(useSessionRuntimeStore.getState().coordinatorModes).toEqual({})
    expect(localStorage.getItem('cc-haha-session-coordinator')).toBeNull()
  })

  it('migrates the legacy boolean solo map into the flavor map', async () => {
    localStorage.setItem('cc-haha-session-solo-pipeline', JSON.stringify({ a: true, b: false }))
    const { useSessionRuntimeStore } = await import('./sessionRuntimeStore')
    expect(useSessionRuntimeStore.getState().pipelineModes).toEqual({ a: 'solo' })
    expect(JSON.parse(localStorage.getItem('cc-haha-session-pipeline-mode') ?? '{}')).toEqual({ a: 'solo' })
  })
})
