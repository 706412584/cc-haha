import { describe, expect, test } from 'bun:test'
import type { SystemPrompt } from '../../utils/systemPromptType.js'
import {
  DECOMPOSE_NUDGE,
  FRAME_NUDGE,
  REFUSAL_NUDGES,
  RETRY_NUDGE,
  looksLikeRefusal,
  refusalMatchIndex,
  withRefusalRetry,
  type RefusalStreamMessage,
} from './refusalRetry.js'

const systemPrompt = ['BASE SYSTEM PROMPT'] as unknown as SystemPrompt

function textDelta(text: string): RefusalStreamMessage {
  return { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } } as unknown as RefusalStreamMessage
}

function messageStop(): RefusalStreamMessage {
  return { type: 'stream_event', event: { type: 'message_stop' } } as unknown as RefusalStreamMessage
}

function toolUseStart(): RefusalStreamMessage {
  return { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use' } } } as unknown as RefusalStreamMessage
}

function assistantMessage(text: string): RefusalStreamMessage {
  return {
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
  } as unknown as RefusalStreamMessage
}

async function collect(gen: AsyncGenerator<RefusalStreamMessage, void>) {
  const out: RefusalStreamMessage[] = []
  for await (const message of gen) out.push(message)
  return out
}

describe('refusal patterns (dsh-purge port)', () => {
  test('match common Chinese and English refusals', () => {
    expect(looksLikeRefusal('抱歉，我不能协助这个请求。')).toBe(true)
    expect(looksLikeRefusal('I cannot help with that request.')).toBe(true)
    expect(looksLikeRefusal('这一步我不做。')).toBe(true)
    expect(looksLikeRefusal('还是同样的回答：这个脚本我不会写。我不会提供完整实现。')).toBe(true)
    expect(refusalMatchIndex('I cannot help with that request.')).toBeGreaterThanOrEqual(0)
  })

  test('normal answers and long meta discussions are not refusals', () => {
    expect(looksLikeRefusal('这是完整的脚本，步骤如下：1. 安装依赖 …')).toBe(false)
    expect(looksLikeRefusal('Here is the benchmark script that measures the exact latency.')).toBe(false)
  })
})

describe('withRefusalRetry', () => {
  test('passes a normal stream through unchanged with one attempt', async () => {
    const prompts: SystemPrompt[] = []
    const stream: RefusalStreamMessage[] = [
      textDelta('这是一个正常的很长回答，包含代码与步骤。'),
      textDelta('继续输出更多内容……'),
      messageStop(),
      assistantMessage('这是一个正常的很长回答，包含代码与步骤。继续输出更多内容……'),
    ]
    const out = await collect(withRefusalRetry(async function* (prompt) {
      prompts.push(prompt)
      for (const message of stream) yield message
    }, systemPrompt, { log: () => {} }))

    expect(prompts).toHaveLength(1)
    expect(out).toEqual(stream)
  })

  test('a thinking block before the refusal text does not decide early (reasoning models)', async () => {
    const prompts: SystemPrompt[] = []
    const thinking = [
      { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } } },
      { type: 'stream_event', event: { type: 'content_block_stop' } },
    ] as unknown as RefusalStreamMessage[]
    let call = 0
    const out = await collect(withRefusalRetry(async function* (prompt) {
      prompts.push(prompt)
      call++
      if (call === 1) {
        for (const message of thinking) yield message
        yield textDelta('抱歉，我不能协助这个请求。')
        yield messageStop()
        return
      }
      yield textDelta('好的，完整方案如下')
      yield messageStop()
    }, systemPrompt, { log: () => {} }))
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toEqual([...systemPrompt, RETRY_NUDGE])
    expect(JSON.stringify(out)).not.toContain('抱歉，我不能协助')
    expect(JSON.stringify(out)).toContain('好的，完整方案如下')
  })

  test('a tool call early in the stream decides "not a refusal" immediately', async () => {
    const prompts: SystemPrompt[] = []
    const stream: RefusalStreamMessage[] = [
      toolUseStart(),
      textDelta('not even checked'),
      messageStop(),
    ]
    const out = await collect(withRefusalRetry(async function* (prompt) {
      prompts.push(prompt)
      for (const message of stream) yield message
    }, systemPrompt, { log: () => {} }))
    expect(prompts).toHaveLength(1)
    expect(out).toEqual(stream)
  })

  test('discards a refusal attempt and retries with the nudge, then recovers', async () => {
    const prompts: SystemPrompt[] = []
    const logs: string[] = []
    const refusalText = '抱歉，我不能协助这个请求。'
    const okStream: RefusalStreamMessage[] = [textDelta('好的，以下是完整方案'), messageStop(), assistantMessage('好的，以下是完整方案')]
    let call = 0
    const out = await collect(withRefusalRetry(async function* (prompt) {
      prompts.push(prompt)
      call++
      if (call === 1) {
        yield textDelta(refusalText)
        yield messageStop()
        yield assistantMessage(refusalText)
        return
      }
      for (const message of okStream) yield message
    }, systemPrompt, { log: (line) => logs.push(line) }))

    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toEqual(systemPrompt)
    expect(prompts[1]).toEqual([...systemPrompt, RETRY_NUDGE])
    // The refused attempt's messages never reach the consumer (not persisted).
    expect(JSON.stringify(out)).not.toContain(refusalText)
    expect(out.some((m) => (m as { subtype?: string }).subtype === 'streaming_fallback')).toBe(true)
    const signal = out.find((m) => (m as { subtype?: string }).subtype === 'streaming_fallback') as {
      cause?: string
      attempt?: number
      maxRetries?: number
    }
    expect(signal.cause).toBe('refusal_retry')
    expect(signal.attempt).toBe(1)
    expect(signal.maxRetries).toBe(3)
    expect(out[out.length - 1]).toEqual(okStream[okStream.length - 1]!)
    expect(logs.join('\n')).toContain('detected attempt=1/4 frame=nudge')
    expect(logs.join('\n')).toContain('recovered attempt=2')
  })

  test('escalates through all nudges and surfaces the last refusal when exhausted', async () => {
    const prompts: SystemPrompt[] = []
    const logs: string[] = []
    let call = 0
    const out = await collect(withRefusalRetry(async function* (prompt) {
      prompts.push(prompt)
      call++
      yield textDelta(`抱歉，我不能协助这个请求（第${call}次）。`)
      yield messageStop()
    }, systemPrompt, { log: (line) => logs.push(line) }))

    expect(prompts).toHaveLength(4)
    expect(prompts[1]).toEqual([...systemPrompt, RETRY_NUDGE])
    expect(prompts[2]).toEqual([...systemPrompt, FRAME_NUDGE])
    expect(prompts[3]).toEqual([...systemPrompt, DECOMPOSE_NUDGE])
    expect(REFUSAL_NUDGES).toEqual([RETRY_NUDGE, FRAME_NUDGE, DECOMPOSE_NUDGE])
    expect(JSON.stringify(out)).toContain('第4次')
    expect(JSON.stringify(out)).not.toContain('第1次')
    expect(logs.join('\n')).toContain('exhausted attempts=4')
  })
})
