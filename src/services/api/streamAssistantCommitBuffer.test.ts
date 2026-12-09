import { describe, expect, test } from 'bun:test'
import { StreamAssistantCommitBuffer } from './streamAssistantCommitBuffer.js'

function assistant(uuid: string) {
  return {
    type: 'assistant' as const,
    uuid,
    message: { role: 'assistant' as const, content: [] },
  }
}

describe('StreamAssistantCommitBuffer', () => {
  test('holds side-effect-free blocks until the stream completes', () => {
    const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
    const thinking = assistant('thinking')
    const text = assistant('text')

    expect(buffer.add(thinking, 'thinking')).toEqual([])
    expect(buffer.add(text, 'text')).toEqual([])
    expect(buffer.flush()).toEqual([thinking, text])
  })

  test('commits buffered blocks with the first local tool boundary', () => {
    const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
    const thinking = assistant('thinking')
    const tool = assistant('tool')

    expect(buffer.add(thinking, 'thinking')).toEqual([])
    expect(buffer.add(tool, 'tool_use')).toEqual([thinking, tool])
    expect(buffer.add(assistant('after-tool'), 'text')).toEqual([
      expect.objectContaining({ uuid: 'after-tool' }),
    ])
    expect(buffer.flush()).toEqual([])
  })

  test('treats server tools as an irreversible boundary', () => {
    const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
    const serverTool = assistant('server-tool')

    expect(buffer.add(serverTool, 'server_tool_use')).toEqual([serverTool])
    expect(buffer.hasCrossedSideEffectBoundary()).toBe(true)
  })

  test('can defer tool blocks until the response stop reason is known', () => {
    const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>({
      deferToolUseCommit: true,
    })
    const thinking = assistant('thinking')
    const tool = assistant('tool')

    expect(buffer.add(thinking, 'thinking')).toEqual([])
    expect(buffer.add(tool, 'tool_use')).toEqual([])
    expect(buffer.hasCrossedSideEffectBoundary()).toBe(true)
    expect(buffer.flushWithoutToolUse()).toEqual([thinking])
    expect(buffer.flush()).toEqual([])
  })

  test('a deferred tool crosses the boundary without committing, so the attempt stays replayable', () => {
    const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>({
      deferToolUseCommit: true,
    })

    buffer.add(assistant('text'), 'text')
    buffer.add(assistant('tool'), 'tool_use')
    buffer.add(assistant('after-tool'), 'text')
    expect(buffer.hasCrossedSideEffectBoundary()).toBe(true)
    expect(buffer.hasCommitted()).toBe(false)

    expect(buffer.flush().map(message => message.uuid)).toEqual(['text', 'tool', 'after-tool'])
    expect(buffer.hasCommitted()).toBe(true)
  })

  test('commits as soon as anything is handed out', () => {
    const serverTool = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>({
      deferToolUseCommit: true,
    })
    serverTool.add(assistant('server-tool'), 'server_tool_use')
    expect(serverTool.hasCommitted()).toBe(true)

    const empty = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
    expect(empty.flush()).toEqual([])
    expect(empty.flushWithoutToolUse()).toEqual([])
    expect(empty.hasCommitted()).toBe(false)
  })

  describe('hasCommittedOnlyDisplayBlocks (Dec-09 display-only replay fix)', () => {
    test('nothing committed counts as display-only', () => {
      const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
      expect(buffer.hasCommittedOnlyDisplayBlocks()).toBe(true)
    })

    test('committed thinking/text stays display-only and retractable', () => {
      const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>({
        deferToolUseCommit: true,
      })
      // Partially streamed text/thinking — the mid-stream failure case the
      // fix targets: these were yielded, yet the attempt is re-playable.
      buffer.add(assistant('thinking'), 'thinking')
      buffer.add(assistant('text'), 'text')
      expect(buffer.hasCommittedOnlyDisplayBlocks()).toBe(true)

      // A later flushWithoutToolUse keeps the invariant.
      buffer.add(assistant('tool'), 'tool_use')
      expect(buffer.flushWithoutToolUse().map(m => m.uuid)).toEqual(['thinking', 'text'])
      expect(buffer.hasCommittedOnlyDisplayBlocks()).toBe(true)
    })

    test('a committed tool block breaks the display-only invariant', () => {
      const deferred = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>({
        deferToolUseCommit: true,
      })
      // server_tool_use commits immediately.
      deferred.add(assistant('server-tool'), 'server_tool_use')
      expect(deferred.hasCommittedOnlyDisplayBlocks()).toBe(false)

      const nonDeferred = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
      // Without deferral, the first local tool_use drains everything.
      nonDeferred.add(assistant('thinking'), 'thinking')
      nonDeferred.add(assistant('tool'), 'tool_use')
      expect(nonDeferred.hasCommitted()).toBe(true)
      expect(nonDeferred.hasCommittedOnlyDisplayBlocks()).toBe(false)
    })

    test('unknown block types fail CLOSED, not open (review finding)', () => {
      // The check is a whitelist of text/thinking — anything else (an
      // unclassified future block type, or the mismatch-repair 'unknown'
      // entries) must read as NOT retractable.
      const buffer = new StreamAssistantCommitBuffer<ReturnType<typeof assistant>>()
      // Directly exercise a hypothetical unrecorded type via the public API:
      // claude.ts records real types, so a novel type only arrives via future
      // code paths — treat it as non-retractable either way.
      buffer.add(assistant('novel'), 'redacted_document')
      buffer.add(assistant('text'), 'text')
      buffer.flush()
      expect(buffer.hasCommittedOnlyDisplayBlocks()).toBe(false)
    })
  })
})
