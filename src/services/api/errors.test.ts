import { describe, expect, test } from 'bun:test'
import { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import { BUSINESS_ERROR_CODES } from '../../constants/businessErrors.js'
import {
  API_ERROR_MESSAGE_PREFIX,
  getAssistantMessageFromError,
  categorizeRetryableAPIError,
  getRetryableAPIErrorDiagnostics,
  getImageRejectedErrorMessage,
  getImageUnsupportedErrorMessage,
  getPromptTooLongTokenGap,
  isContextOverflowErrorText,
  isSerializedSizeOverflowText,
  isUnsupportedImageInputErrorMessage,
  measureRequestPayload,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  parsePromptTooLongTokenCounts,
} from './errors.js'
import { parseRelayWrappedError } from './errorUtils.js'

describe('invalid image API errors', () => {
  test('maps malformed image rejections to a recoverable synthetic error', () => {
    for (const format of ['PNG', 'JPEG', 'WebP', 'GIF']) {
      const body = {
        error: {
          message: `Invalid ${format} image.`,
          type: 'invalid_request_error',
        },
        type: 'error',
      }
      const msg = getAssistantMessageFromError(
        new APIError(400, body, JSON.stringify(body), undefined),
        'claude-test',
      )

      expect(msg.isApiErrorMessage).toBe(true)
      expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.IMAGE_INVALID)
      expect(msg.errorDetails).toContain(`Invalid ${format} image.`)
    }
  })
})

describe('image unsupported API errors', () => {
  test('detects provider-specific text-only model image rejections', () => {
    const unsupportedImageErrors = [
      'This model does not support image blocks',
      'unsupported modality: image input is not available',
      'Failed to deserialize the JSON body into the target type: messages[1]: unknown variant `image_url`, expected `text` at line 1 column 394097',
      "Invalid value for 'messages[0].content[1].type': 'image_url' is not one of ['text']",
      "messages.0.content.1.type: Input should be 'text'; received 'image_url'",
      'image_url content parts are not allowed for this model',
    ]

    for (const message of unsupportedImageErrors) {
      expect(isUnsupportedImageInputErrorMessage(message)).toBe(true)
    }
    expect(isUnsupportedImageInputErrorMessage('image exceeds maximum')).toBe(false)
  })

  test('maps unsupported image rejections to a recoverable synthetic error', () => {
    const msg = getAssistantMessageFromError(
      new Error('This model does not support image blocks'),
      'mimo-v2.5-pro',
    )

    expect(msg.isApiErrorMessage).toBe(true)
    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.IMAGE_UNSUPPORTED)
    expect(msg.errorDetails).toBe('This model does not support image blocks')
    expect(msg.sourceModel).toBe('mimo-v2.5-pro')
    expect(msg.message.content[0]).toMatchObject({
      type: 'text',
      text: getImageUnsupportedErrorMessage(),
    })
  })

  test('surfaces a 400/422 that only happened to carry images in the provider\'s own words', () => {
    const messagesForAPI = [
      {
        type: 'user' as const,
        message: {
          role: 'user' as const,
          content: [
            { type: 'text', text: 'look at this' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'AAA' },
            },
          ],
        },
      },
    ]
    const notAboutImageInput = [
      // DeepSeek refusing a Gemini signature block left in history (#52072b78).
      [422, 'Failed to deserialize the JSON body into the target type: messages[2].content: unknown variant `redacted_thinking`, expected one of `text`, `image`, `document`, `thinking`, `tool_use`, `tool_result` at line 1 column 9210'],
      [400, 'Could not process image'],
      [400, 'unsupported image format: image/heic'],
    ] as const

    for (const [status, message] of notAboutImageInput) {
      const error = new APIError(
        status,
        { type: 'error', error: { type: 'invalid_request_error', message } },
        message,
        undefined,
      )
      const msg = getAssistantMessageFromError(error, 'deepseek-flash', {
        messagesForAPI: messagesForAPI as never,
      })

      expect(msg.isApiErrorMessage).toBe(true)
      expect(msg.businessErrorCode).toBeUndefined()
      expect(JSON.stringify(msg.message.content)).toContain(message.slice(0, 40))
    }

    // An overflow that happened to carry images is an overflow, not a refusal
    // of image input: compaction is what frees room for it.
    const overflow = 'Invalid request: Your request exceeded model token limit: 262144 (requested: 270000)'
    const overflowMsg = getAssistantMessageFromError(
      new APIError(400, { type: 'error', error: { type: 'invalid_request_error', message: overflow } }, overflow, undefined),
      'deepseek-flash',
      { messagesForAPI: messagesForAPI as never },
    )
    expect(overflowMsg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)

    const plainMessages = [
      {
        type: 'user' as const,
        message: { role: 'user' as const, content: 'plain text only' },
      },
    ]

    // Fork: the request-context fallback must not fire when the failed request
    // carried no images — a 400 with image-rejection wording on a text-only
    // request is a generic 400, not an image refusal.
    const noImageMessage = 'unsupported content block type: only text is allowed for this model'
    const noImageError = new APIError(
      400,
      { type: 'error', error: { type: 'invalid_request_error', message: noImageMessage } },
      noImageMessage,
      undefined,
    )
    const msg = getAssistantMessageFromError(noImageError, 'deepseek-v4-pro', {
      messagesForAPI: plainMessages as never,
    })

    expect(msg.isApiErrorMessage).toBe(true)
    expect(msg.businessErrorCode).toBeUndefined()
  })

  test('positive: a genuine media-rejection wording still yields image_unsupported', () => {
    // The wording alone must not match the text classifier, so this exercises
    // the request-context fallback gate rather than the classifier branch.
    const message = 'invalid request: content block type is not permitted for this model'
    const error = new APIError(
      400,
      {
        type: 'error',
        error: { type: 'invalid_request_error', message },
      },
      message,
      undefined,
    )
    const messagesForAPI = [
      {
        type: 'user' as const,
        message: {
          role: 'user' as const,
          content: [
            { type: 'text', text: 'look at this' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'AAA' },
            },
          ],
        },
      },
    ]

    expect(isUnsupportedImageInputErrorMessage(message)).toBe(false)

    const msg = getAssistantMessageFromError(error, 'deepseek-v4-pro', {
      messagesForAPI: messagesForAPI as never,
    })

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.IMAGE_UNSUPPORTED)
    expect(msg.errorDetails).toContain(message)
    expect(msg.sourceModel).toBe('deepseek-v4-pro')
    // The fallback must not assert the model's capability.
    expect(msg.message.content[0]).toMatchObject({
      type: 'text',
      text: getImageRejectedErrorMessage(),
    })
  })

  // Regression: a 400 unrelated to media used to be mislabelled as
  // IMAGE_UNSUPPORTED purely because the session had ever carried an image,
  // which then stripped the image from history (poisoning every later turn).
  test('does not fall back when the 400 is a proxy/format mismatch on an image-carrying history', () => {
    const message =
      'Provider "f42d94bb-5e87-4d83-9f7a-da92e5592296" uses anthropic format — proxy not needed'
    const error = new APIError(
      400,
      {
        type: 'error',
        error: { type: 'invalid_request_error', message },
      },
      message,
      undefined,
    )
    const messagesForAPI = [
      {
        type: 'user' as const,
        message: {
          role: 'user' as const,
          content: [
            { type: 'text', text: 'look at this' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'AAA' },
            },
          ],
        },
      },
    ]

    const msg = getAssistantMessageFromError(error, 'deepseek-v4-pro', {
      messagesForAPI: messagesForAPI as never,
    })

    expect(msg.isApiErrorMessage).toBe(true)
    // No media classification → no image-strip anchor.
    expect(msg.businessErrorCode).toBeUndefined()
    const text = (msg.message.content[0] as { text: string }).text
    expect(text).toContain(API_ERROR_MESSAGE_PREFIX)
    expect(text).toContain('proxy not needed')
  })

  test('does not fall back when the 400 is a generic upstream parameter rejection on an image-carrying history', () => {
    const message =
      'Upstream returned HTTP 400: {"error":{"code":"invalid_request_error","message":"请求参数不符合当前模型要求，请调整后重试。"}}'
    const error = new APIError(
      400,
      {
        type: 'error',
        error: { type: 'invalid_request_error', message },
      },
      message,
      undefined,
    )
    const messagesForAPI = [
      {
        type: 'user' as const,
        message: {
          role: 'user' as const,
          content: [
            { type: 'text', text: 'look at this' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'AAA' },
            },
          ],
        },
      },
    ]

    const msg = getAssistantMessageFromError(error, 'deepseek-v4-pro', {
      messagesForAPI: messagesForAPI as never,
    })

    expect(msg.isApiErrorMessage).toBe(true)
    expect(msg.businessErrorCode).toBeUndefined()
    const text = (msg.message.content[0] as { text: string }).text
    expect(text).toContain(API_ERROR_MESSAGE_PREFIX)
    expect(text).toContain('请求参数不符合当前模型要求')
  })

  test('does not fall back for non-400/422 API errors even when images were sent', () => {
    const error = new APIError(
      500,
      {
        type: 'error',
        error: { type: 'api_error', message: 'internal error' },
      },
      'internal error',
      undefined,
    )
    const messagesForAPI = [
      {
        type: 'user' as const,
        message: {
          role: 'user' as const,
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'AAA' },
            },
          ],
        },
      },
    ]

    const msg = getAssistantMessageFromError(error, 'deepseek-v4-pro', {
      messagesForAPI: messagesForAPI as never,
    })

    expect(msg.businessErrorCode).toBeUndefined()
  })
})

describe('context overflow errors', () => {
  test('uses the full requested DeepSeek token count to recover an oversized session (#1373)', () => {
    const message = "This model's maximum context length is 1048576 tokens. However, you requested 3763011 tokens (3731011 in the messages, 32000 in the completion)."
    const error = new APIError(400, {
      error: { type: 'invalid_request_error', message },
    }, message, undefined)
    const assistant = getAssistantMessageFromError(error, 'deepseek-v4-flash')

    expect(parsePromptTooLongTokenCounts(message)).toEqual({
      actualTokens: 3763011,
      limitTokens: 1048576,
    })
    expect(getPromptTooLongTokenGap(assistant)).toBe(2714435)
  })

  test('parses wrapped and case-insensitive Anthropic and OpenAI token counts', () => {
    for (const message of [
      '400 {"error":{"message":"PROMPT IS TOO LONG: 137500 tokens > 135000 maximum"}}',
      '400 {"error":{"message":"This model\'s MAXIMUM CONTEXT LENGTH IS 135000 tokens. However, you REQUESTED 137500 tokens."}}',
    ]) {
      expect(parsePromptTooLongTokenCounts(message)).toEqual({
        actualTokens: 137500,
        limitTokens: 135000,
      })
    }
  })

  test('leaves missing, malformed, and invalid token counts unparsed', () => {
    for (const message of [
      'Prompt is too long',
      'maximum context length is 1048576 tokens',
      'you requested 3763011 tokens',
      'maximum context length is -1 tokens. However, you requested 3 tokens.',
      'maximum context length is 1.5 tokens. However, you requested 3 tokens.',
      'maximum context length is 0 tokens. However, you requested 3 tokens.',
      'maximum context length is 1 tokens. However, you requested 9007199254740992 tokens.',
      'prompt is too long: 0 tokens > 135000 maximum',
    ]) {
      expect(parsePromptTooLongTokenCounts(message)).toEqual({
        actualTokens: undefined,
        limitTokens: undefined,
      })
    }
  })

  test('matches provider-specific overflow wordings', () => {
    const overflowMessages = [
      'prompt is too long: 137500 tokens > 135000 maximum',
      'Prompt is too long',
      'input is too long for requested model',
      "This model's maximum context length is 262144 tokens",
      'context_length_exceeded',
      '401 {"error":{"type":"authentication_error","message":"k3-256k supports only 256K context."}}',
      'Request exceeds the context window of this model',
      // GLM relay bigmodel channel hard cap (observed 2026-09-10)
      'Input token exceed the limit (request id: 2026091012232219399237c955d568bTYJlzPo)',
      // Zhipu standard API 400001 (multi-channel relay roulette)
      'The request is invalid: Prompt exceeds max length. Please check the request body, required fields, and request format. (request id: 2026091013121410808462c955d568YOqobsug)',
    ]

    for (const message of overflowMessages) {
      expect(isContextOverflowErrorText(message)).toBe(true)
    }
  })

  // Serialized-size rejections are a separate family: same symptom (a request
  // too large to send) but a different fix, chosen by status. The wording was
  // observed on a relay that reported ~90K tokens against a declared 1M window,
  // so no token-based pattern matched and the error fell through to the
  // image-rejection fallback — reporting "This model does not support images"
  // for a request that was merely too large.
  test('recognises the serialized-size wording the token patterns miss', () => {
    const serializedSizeMessages = [
      '400 {"error":{"type":"<nil>","message":"{\\"message\\":\\"Input content length exceeds threshold.\\",\\"reason\\":\\"CONTENT_LENGTH_EXCEEDS_THRESHOLD\\"} (request id: 202609181612512662043798268d9d64lkDAC4q)"}}',
      'Input content length exceeds threshold.',
      'CONTENT_LENGTH_EXCEEDS_THRESHOLD',
    ]

    for (const message of serializedSizeMessages) {
      expect(isSerializedSizeOverflowText(message)).toBe(true)
    }

    // Attachment limits are not request overflow: the file itself is too big, so
    // there is nothing to compact.
    expect(isSerializedSizeOverflowText('The uploaded file content length exceeds the 10MB limit')).toBe(false)
  })

  test('does not match unrelated or separately-handled errors', () => {
    const negatives = [
      'Invalid API key',
      'OAuth token has been revoked',
      'This model does not support image blocks',
      // Handled by the max_tokens adjustment retry path, not the PTL path.
      'input length and `max_tokens` exceed context limit: 190000 + 20000 > 200000',
      // Attachment size limits, not request overflow: compacting cannot shrink
      // them, and the image-stripping fallback does handle them.
      'The uploaded file content length exceeds the 10MB limit',
      'Invalid request: maximum content length exceeds the allowed limit for this model',
    ]

    for (const message of negatives) {
      expect(isContextOverflowErrorText(message)).toBe(false)
    }
  })

  test('maps a 401-wrapped overflow to Prompt is too long, not a login prompt (#1162)', () => {
    const message = 'k3-256k supports only 256K context.'
    const error = new APIError(
      401,
      {
        type: 'error',
        error: { type: 'authentication_error', message },
      },
      message,
      undefined,
    )

    const msg = getAssistantMessageFromError(error, 'k3-256k')

    expect(msg.isApiErrorMessage).toBe(true)
    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
    expect(msg.message.content[0]).toMatchObject({
      type: 'text',
      text: PROMPT_TOO_LONG_ERROR_MESSAGE,
    })
  })

  test('maps GLM relay 400 overflow wordings to Prompt is too long so reactive compact can recover', () => {
    const observedErrors = [
      'Input token exceed the limit (request id: 2026091012232219399237c955d568bTYJlzPo)',
      'The request is invalid: Prompt exceeds max length. Please check the request body, required fields, and request format. (request id: 2026091013121410808462c955d568YOqobsug)',
    ]

    for (const message of observedErrors) {
      const error = new APIError(
        400,
        {
          type: 'error',
          error: { type: 'api_error', message },
        },
        message,
        undefined,
      )

      const msg = getAssistantMessageFromError(error, 'glm-5.3-flash')

      expect(msg.isApiErrorMessage).toBe(true)
      expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
      expect(msg.message.content[0]).toMatchObject({
        type: 'text',
        text: PROMPT_TOO_LONG_ERROR_MESSAGE,
      })
    }
  })

  // Regression: a serialized-size rejection that arrives on a request carrying
  // image blocks used to hit the generic image-rejection fallback, because no
  // overflow pattern matched "content length". The user saw "This model does
  // not support images" for an oversized request, and the session could never
  // recover: image stripping does not shrink the payload that caused it.
  test('does not report a content-length rejection as unsupported images when the request carried images', () => {
    const message =
      '400 {"error":{"type":"<nil>","message":"{\\"message\\":\\"Input content length exceeds threshold.\\",\\"reason\\":\\"CONTENT_LENGTH_EXCEEDS_THRESHOLD\\"}"}}'
    const error = new APIError(
      400,
      { type: 'error', error: { type: 'api_error', message } },
      message,
      undefined,
    )
    const messagesForAPI = [
      {
        role: 'user' as const,
        content: [
          {
            type: 'tool_result' as const,
            tool_use_id: 'tool-1',
            content: [
              { type: 'text' as const, text: 'preview' },
              {
                type: 'image' as const,
                source: {
                  type: 'base64' as const,
                  media_type: 'image/png' as const,
                  data: 'aGVsbG8=',
                },
              },
            ],
          },
        ],
      },
    ]

    const msg = getAssistantMessageFromError(error, 'claude-opus-4-8', {
      messagesForAPI,
    })

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
    expect(msg.message.content[0]).toMatchObject({
      type: 'text',
      text: PROMPT_TOO_LONG_ERROR_MESSAGE,
    })
  })

  // The image-rejection fallback strips images. A request that also carries a
  // document must be classified so the document is stripped too — otherwise the
  // oversized document replays on every turn, the same unrecoverable loop the
  // fallback exists to break.
  test('strips documents too when the unrecognized rejection carried one', () => {
    // Wording the text classifier misses but that still reads as a media/block
    // rejection, so the request-context fallback gate lets it through.
    const message = 'invalid content block type for this model'
    const error = new APIError(
      400,
      { type: 'error', error: { type: 'api_error', message } },
      message,
      undefined,
    )
    const messagesForAPI = [
      {
        role: 'user' as const,
        content: [
          {
            type: 'tool_result' as const,
            tool_use_id: 'tool-1',
            content: [
              { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'aGVsbG8=' } },
              { type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: 'aGVsbG8=' } },
            ],
          },
        ],
      },
    ]

    const msg = getAssistantMessageFromError(error, 'claude-opus-4-8', { messagesForAPI })

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.REQUEST_TOO_LARGE)
  })

  test('keeps the image classification when no document is present', () => {
    const message = 'invalid content block type for this model'
    const error = new APIError(
      400,
      { type: 'error', error: { type: 'api_error', message } },
      message,
      undefined,
    )
    const messagesForAPI = [
      {
        role: 'user' as const,
        content: [
          {
            type: 'tool_result' as const,
            tool_use_id: 'tool-1',
            content: [
              { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'aGVsbG8=' } },
            ],
          },
        ],
      },
    ]

    const msg = getAssistantMessageFromError(error, 'claude-opus-4-8', { messagesForAPI })

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.IMAGE_UNSUPPORTED)
  })

  // A 413 says the payload itself is unacceptable, which the media-stripping
  // path fixes. Compacting instead would shrink the transcript around a document
  // that is itself too large, and the next turn would resend it — the exact
  // unrecoverable loop the overflow classifier exists to avoid.
  test('routes a 413 with the serialized-size wording to the media path, not to compact', () => {
    const message = '{"message":"Input content length exceeds threshold.","reason":"CONTENT_LENGTH_EXCEEDS_THRESHOLD"}'
    const error = new APIError(
      413,
      { type: 'error', error: { type: 'api_error', message } },
      message,
      undefined,
    )

    const msg = getAssistantMessageFromError(error, 'claude-opus-4-8')

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.REQUEST_TOO_LARGE)
  })

  // The same wording without a 413 status is a transcript overflow: there is no
  // attachment to strip, so compacting is the only recovery.
  test('routes the serialized-size wording without a 413 to compact', () => {
    const message = '{"message":"Input content length exceeds threshold.","reason":"CONTENT_LENGTH_EXCEEDS_THRESHOLD"}'
    const error = new APIError(
      400,
      { type: 'error', error: { type: 'api_error', message } },
      message,
      undefined,
    )

    const msg = getAssistantMessageFromError(error, 'claude-opus-4-8')

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
  })

  test('matches the overflow wordings of relays and OpenAI-compatible providers', () => {
    const overflowMessages = [
      // Qwen / DashScope
      'InternalError.Algo.InvalidParameter: Range of input length should be [1, 129024]',
      // Zhipu GLM (code 1261), raw and as the escaped JSON a relay forwards
      '{"error":{"code":"1261","message":"Prompt 超长"}}',
      '{"error":{"code":"1261","message":"Prompt \\u8d85\\u957f"}}',
      // Moonshot Kimi
      'Your request exceeded model token limit: 262144 (requested: 558009)',
      // MiniMax
      'invalid params, context window exceeds limit (2013)',
      // Volcengine Ark
      'OutofContextError: Total tokens of image and text exceed max message tokens.',
      // Gemini
      'The input token count (135538) exceeds the maximum number of tokens allowed (131072).',
      'Unable to submit request because the input token count is 40000 but model only supports up to 32768',
      // vLLM, xAI, llama.cpp, Ollama, TGI
      'The decoder prompt (length 140000) is longer than the maximum model length of 131072.',
      "This model's maximum prompt length is 131072 but the request contains 140000 tokens.",
      'the request exceeds the available context size, try increasing it',
      'prompt too long; exceeded max context length by 1234 tokens',
      'Input validation error: `inputs` tokens + `max_new_tokens` must be <= 4096. Given: 4000 `inputs` tokens and 1000 `max_new_tokens`',
      'model_context_window_exceeded',
    ]

    for (const message of overflowMessages) {
      expect({ message, overflow: isContextOverflowErrorText(message) })
        .toEqual({ message, overflow: true })
    }
  })

  test('keeps max_tokens and rate-limit rejections out of the overflow path', () => {
    // Compaction cannot fix these: the input fits, or nothing is too long.
    const negatives = [
      "'max_tokens' or 'max_completion_tokens' is too large: 200000. This model's maximum context length is 131072 tokens and your request has 2100 input tokens (200000 > 131072 - 2100).",
      'max_tokens must be less than or equal to 8192',
      'Rate limit reached: too many tokens per minute, the context window is shared',
      'Too many requests: context window exceeded the per-minute token budget',
    ]

    for (const message of negatives) {
      expect({ message, overflow: isContextOverflowErrorText(message) })
        .toEqual({ message, overflow: false })
    }
  })

  test('parses the limit from more provider formats', () => {
    const cases: Array<[string, { actualTokens?: number, limitTokens?: number }]> = [
      ["This model's maximum context length is 128000 tokens. However, your messages resulted in 130500 tokens. Please reduce the length of the messages.", { actualTokens: 130500, limitTokens: 128000 }],
      ["This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens (130000 of text input, 10000 in the output).", { actualTokens: 140000, limitTokens: 131072 }],
      ["This model's maximum context length is 131072 tokens. However, your prompt contains 140000 input tokens, which exceeds this limit even without any output tokens.", { actualTokens: 140000, limitTokens: 131072 }],
      ['Your request exceeded model token limit: 262144 (requested: 558009)', { actualTokens: 558009, limitTokens: 262144 }],
      ['The input token count (135538) exceeds the maximum number of tokens allowed (131072).', { actualTokens: 135538, limitTokens: 131072 }],
      ['Unable to submit request because the input token count is 40000 but model only supports up to 32768', { actualTokens: 40000, limitTokens: 32768 }],
      ['The decoder prompt (length 140000) is longer than the maximum model length of 131072.', { actualTokens: 140000, limitTokens: 131072 }],
      ["This model's maximum prompt length is 131072 but the request contains 140000 tokens.", { actualTokens: 140000, limitTokens: 131072 }],
      ['Prompt contains 140000 tokens and 0 draft tokens, too large for model with 131072 maximum context length', { actualTokens: 140000, limitTokens: 131072 }],
      // Only the limit is stated: still enough to stop compacting above it.
      ['Range of input length should be [1, 129024]', { actualTokens: undefined, limitTokens: 129024 }],
    ]

    for (const [message, expected] of cases) {
      expect({ message, counts: parsePromptTooLongTokenCounts(message) })
        .toEqual({ message, counts: { actualTokens: undefined, limitTokens: undefined, ...expected } })
    }
  })

  test('maps a 5xx-wrapped overflow to Prompt is too long', () => {
    const message = 'Upstream returned HTTP 500: {"error":{"message":"Range of input length should be [1, 60000]"}}'
    const error = new APIError(500, { error: { type: 'api_error', message } }, message, undefined)

    const msg = getAssistantMessageFromError(error, 'qwen-plus')

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
    expect(parsePromptTooLongTokenCounts(msg.errorDetails ?? '').limitTokens).toBe(60000)
  })

  test('recognizes an escaped overflow nested in the local proxy envelope, as the SDK reports it', () => {
    // The relay's ensure_ascii body, wrapped by the proxy, then stringified
    // again by the SDK: the escape reaches us with its backslash doubled.
    const relayBody = '{"error":{"code":"1261","message":"Prompt \\u8d85\\u957f"}}'
    const error = new APIError(
      500,
      { type: 'error', error: { type: 'api_error', message: `Upstream returned HTTP 500: ${relayBody}` } },
      undefined,
      undefined,
    )
    expect(error.message).toContain('\\\\u8d85')

    const msg = getAssistantMessageFromError(error, 'glm-5.2')

    expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
  })

  test('does not read a 429 as a context overflow', () => {
    const message = 'Request was throttled: context window exceeded the per-minute budget'
    const error = new APIError(429, { error: { type: 'rate_limit_error', message } }, message, undefined)

    const msg = getAssistantMessageFromError(error, 'custom-model')

    expect(msg.businessErrorCode).not.toBe(BUSINESS_ERROR_CODES.PROMPT_TOO_LONG)
  })
})

describe('request too large (HTTP 413)', () => {
  const MODEL = 'claude-sonnet-5-5'
  const nginxHtml =
    '<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body>\r\n<center><h1>413 Request Entity Too Large</h1></center>\r\n<hr><center>nginx/1.18.0</center>\r\n</body>\r\n</html>'
  const relayBody = {
    error: { message: 'request body too large, limit is 10 MB', type: 'invalid_request_error' },
  }
  const anthropicBody = {
    type: 'error',
    error: { type: 'request_too_large', message: 'Request exceeds the maximum allowed number of bytes.' },
  }
  const sources = [
    {
      name: 'nginx in front of a relay',
      error: new APIError(413, undefined, `413 ${nginxHtml}`, undefined),
      upstream: 'nginx/1.18.0',
    },
    {
      name: 'a relay that names its own limit',
      error: new APIError(413, relayBody, `413 ${JSON.stringify(relayBody)}`, undefined),
      upstream: 'limit is 10 MB',
    },
    {
      name: 'the Anthropic API',
      error: new APIError(413, anthropicBody, `413 ${JSON.stringify(anthropicBody)}`, undefined),
      upstream: 'maximum allowed number of bytes',
    },
  ]
  const textOf = (msg: { message: { content: unknown[] } }) =>
    (msg.message.content[0] as { text: string }).text
  const image = (chars: number) => ({
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(chars) },
  })
  const userTurn = (content: unknown[]) => ({
    type: 'user' as const,
    message: { role: 'user' as const, content },
  })
  const relayRejection = sources[1]!.error

  test.each(sources)(
    'does not invent a size limit when $name rejects the request',
    ({ error, upstream }) => {
      const msg = getAssistantMessageFromError(error, MODEL)
      const text = textOf(msg)

      // The old wording hard-coded the PDF limit ("max 20MB") for every 413,
      // which is wrong for a relay with its own limit and for the API's real one.
      expect(text).not.toMatch(/\d\s?MB/)
      expect(text).not.toMatch(/smaller file/i)
      expect(text).toContain('HTTP 413')
      expect(msg.businessErrorCode).toBe(BUSINESS_ERROR_CODES.REQUEST_TOO_LARGE)
      // Whoever rejected the request said something; keep it for diagnosis.
      expect(msg.errorDetails).toStartWith('request_too_large: ')
      expect(msg.errorDetails).toContain(upstream)
    },
  )

  test('reports how much of the rejected request was images and documents', () => {
    const messagesForAPI = [
      userTurn([{ type: 'text', text: 'take a screenshot' }]),
      userTurn([
        { type: 'tool_result', tool_use_id: 't1', content: [image(2 * 1024 * 1024)] },
      ]),
    ]

    const text = textOf(
      getAssistantMessageFromError(relayRejection, MODEL, {
        messagesForAPI: messagesForAPI as never,
      }),
    )

    expect(text).toContain('about 2MB')
    expect(text).toContain('2MB is images or documents')
    expect(text).toContain('placeholders')
  })

  test('says so when the rejected request carried no images or documents', () => {
    const messagesForAPI = [
      userTurn([
        { type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(1.5 * 1024 * 1024) },
      ]),
    ]

    const text = textOf(
      getAssistantMessageFromError(relayRejection, MODEL, {
        messagesForAPI: messagesForAPI as never,
      }),
    )

    expect(text).toContain('about 1.5MB')
    expect(text).toContain('none of it is images or documents')
  })

  test('points interactive users at /compact and non-interactive callers at a new session', () => {
    // Session mode is process-global and bun runs every file in one process:
    // set both modes explicitly and put back whatever was there.
    const original = getIsInteractive()
    try {
      setIsInteractive(true)
      expect(textOf(getAssistantMessageFromError(relayRejection, MODEL))).toContain('/compact')
      setIsInteractive(false)
      expect(textOf(getAssistantMessageFromError(relayRejection, MODEL))).toContain(
        'start a new session',
      )
    } finally {
      setIsInteractive(original)
    }
  })

  describe('measureRequestPayload', () => {
    const toolUse = {
      type: 'tool_use',
      id: 't',
      name: 'Read',
      input: { file_path: '/a' },
    }

    test('counts media by data length and keeps it separate from everything else', () => {
      const size = measureRequestPayload([
        userTurn([{ type: 'text', text: 'hello' }]),
        userTurn([
          {
            type: 'tool_result',
            tool_use_id: 't',
            content: [image(1000), { type: 'text', text: 'abc' }],
          },
        ]),
        userTurn([
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: 'B'.repeat(500) },
          },
        ]),
        { type: 'assistant', message: { role: 'assistant', content: [toolUse] } },
      ] as never)

      expect(size?.mediaBytes).toBe(1500)
      expect(size?.totalBytes).toBe(
        5 + 1003 + 500 + Buffer.byteLength(JSON.stringify(toolUse)),
      )
    })

    test('never throws while classifying: an unserializable payload falls back to the unmeasured wording', () => {
      const circular: Record<string, unknown> = {}
      circular.self = circular
      const messagesForAPI = [
        {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 't', name: 'Read', input: circular }],
          },
        },
      ] as never

      expect(measureRequestPayload(messagesForAPI)).toBeUndefined()
      expect(
        textOf(getAssistantMessageFromError(relayRejection, MODEL, { messagesForAPI })),
      ).toContain('The size limit is set by that endpoint')
    })
  })
})


describe('retry diagnostics', () => {
  test('classifies transport failures without calling every unknown fault a connection error', () => {
    expect(categorizeRetryableAPIError(new APIConnectionError({}))).toBe('connection_error')
    expect(categorizeRetryableAPIError(new APIConnectionTimeoutError())).toBe('connection_error')
    expect(categorizeRetryableAPIError(new APIError(undefined, undefined, 'unrecognized fault', undefined))).toBe('unknown')
  })

  test('keeps provider detail, request id, and transport cause with bounded redacted text', () => {
    const error = new APIError(503, { error: { message: 'No available channel' } }, '503 response', new Headers({ 'request-id': 'req-fixture' }))
    expect(getRetryableAPIErrorDiagnostics(error)).toEqual({ error_message: 'No available channel', request_id: 'req-fixture' })
    const connection = new APIConnectionError({ message: 'Connection error.', cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) })
    expect(getRetryableAPIErrorDiagnostics(connection).error_message).toContain('ECONNRESET: socket hang up')
    const sensitive = new APIConnectionError({ message: 'Bearer fixture-secret api_key=fixture-key https://user:pass@proxy.test/?token=private ' + 'x'.repeat(3000) })
    const detail = getRetryableAPIErrorDiagnostics(sensitive).error_message!
    expect(detail.length).toBeLessThanOrEqual(2000)
    for (const secret of ['fixture-secret', 'fixture-key', 'user:pass', 'token=private']) expect(detail).not.toContain(secret)
  })
})


test('retry detail redacts provider key and auth query parameters', () => {
  const error = new APIConnectionError({ message: 'Request failed https://provider.test/v1?key=fixture-provider-key&auth=fixture-auth' })
  const detail = getRetryableAPIErrorDiagnostics(error).error_message!
  expect(detail).not.toContain('fixture-provider-key')
  expect(detail).not.toContain('fixture-auth')
  expect(detail).toContain('https://provider.test/v1?key=[REDACTED]&auth=[REDACTED]')
})

describe('quoted retry credentials', () => {
  test.each([
    ['password="correct horse battery staple"', 'password="[REDACTED]"'],
    ["api_key='fixture,key;with&delimiters'", "api_key='[REDACTED]'"],
    ['{"api_key":"fixture,key,with,commas"}', '{"api_key":"[REDACTED]"}'],
    ['{"api_key":"fixture\\"quoted, key suffix"}', '{"api_key":"[REDACTED]"}'],
    ["password='fixture\\'quoted secret suffix'", "password='[REDACTED]'"],
    ['password="unfinished secret suffix', 'password="[REDACTED]"'],
    ['password=fixture-secret', 'password=[REDACTED]'],
  ])('redacts the complete credential in %s', (credential, redacted) => {
    const error = new APIConnectionError({
      message: `Proxy rejected ${credential}`,
      cause: new Error(`Upstream rejected ${credential}`),
    })
    expect(getRetryableAPIErrorDiagnostics(error).error_message).toBe(
      `Proxy rejected ${redacted} · Upstream rejected ${redacted}`,
    )
  })
})

describe('provider usage limits reported as 401/403 (#1208)', () => {
  const MODEL = 'kimi-for-coding'
  // Kimi Code's reply once a plan's quota is used up, as the SDK reports it.
  const KIMI_USAGE_LIMIT =
    "You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/code/#pricing"
  const apiError = (status: number, type: string, message: string) =>
    new APIError(status, { type: 'error', error: { type, message } }, message, undefined)
  const textOf = (msg: ReturnType<typeof getAssistantMessageFromError>) => {
    const block = msg.message.content[0]
    return block && block.type === 'text' ? block.text : ''
  }

  test.each([
    [403, 'The aiplatform.googleapis.com API requires a quota project, which is not set by default.'],
    [401, 'Invalid API key. Check quota and billing cycle settings in your account.'],
    [403, 'The access token is invalid. Review your usage limit settings.'],
  ])('preserves %i permission or credential failures that mention quota setup', (status, message) => {
    const error = APIError.generate(status, { error: { code: status, message, status: 'PERMISSION_DENIED' } }, undefined, new Headers())
    expect(getAssistantMessageFromError(error, MODEL).error).toBe('authentication_failed')
  })

  test('shows a used-up plan as a billing error in the provider\'s words, never as a login problem', () => {
    const original = getIsInteractive()
    try {
      for (const interactive of [true, false]) {
        setIsInteractive(interactive)
        const msg = getAssistantMessageFromError(apiError(403, 'permission_error', KIMI_USAGE_LIMIT), MODEL)

        expect(msg.isApiErrorMessage).toBe(true)
        expect(msg.error).toBe('billing_error')
        expect(textOf(msg)).toBe(`API Error: 403 ${KIMI_USAGE_LIMIT}`)
        expect(textOf(msg)).not.toContain('Failed to authenticate')
        expect(textOf(msg)).not.toContain('/login')
      }
    } finally {
      setIsInteractive(original)
    }
  })

  test.each([
    [401, 'authentication_error', 'Insufficient balance, please recharge your account'],
    [403, 'permission_error', 'You exceeded your current quota, please check your plan and billing details.'],
    [403, 'insufficient_quota', 'insufficient_quota: monthly token quota exhausted'],
  ])('reads %i "%s" with a quota or balance wording as a billing error', (status, type, message) => {
    expect(getAssistantMessageFromError(apiError(status, type, message), MODEL).error).toBe('billing_error')
  })

  test('keeps genuine credential and permission rejections as authentication failures', () => {
    for (const [status, message] of [
      [401, 'Invalid bearer token'],
      [401, 'The API key you provided has expired'],
      [403, 'Your API key does not have permission to use the specified resource.'],
    ] as const) {
      const msg = getAssistantMessageFromError(apiError(status, 'authentication_error', message), MODEL)
      expect(msg.error).toBe('authentication_failed')
    }
  })
})

describe('relay errors re-wrapped by the local proxy', () => {
  const MODEL = 'gpt-6.3-astra'
  // What the proxy returns when the relay answers HTTP 400 with
  // {"error":{"message":"Upstream request failed","type":"upstream_error"}}.
  const proxyWrapped = (relayBody: unknown, status = 400) => APIError.generate(
    status,
    {
      type: 'error',
      error: {
        type: 'api_error',
        message: `Upstream returned HTTP ${status}: ${JSON.stringify(relayBody)}`,
      },
    },
    undefined,
    new Headers(),
  )
  const textOf = (msg: ReturnType<typeof getAssistantMessageFromError>) => {
    const block = msg.message.content[0]
    return block && block.type === 'text' ? block.text : ''
  }

  test('recovers the relay upstream_error type from the proxy message', () => {
    const error = proxyWrapped({ error: { message: 'Upstream request failed', type: 'upstream_error' } })
    expect(parseRelayWrappedError(error)).toEqual({
      status: 400,
      type: 'upstream_error',
      message: 'Upstream request failed',
    })
  })

  test('recovers a relay get_channel_failed type from the proxy message', () => {
    const error = proxyWrapped({ error: { message: 'No available channel', type: 'get_channel_failed', code: 'channel_busy' } })
    expect(parseRelayWrappedError(error)).toEqual({
      status: 400,
      type: 'get_channel_failed',
      code: 'channel_busy',
      message: 'No available channel',
    })
  })

  test('ignores a plain proxy api_error that carries no relay envelope', () => {
    const error = APIError.generate(
      400,
      { type: 'error', error: { type: 'api_error', message: 'Invalid JSON in request body' } },
      undefined,
      new Headers(),
    )
    expect(parseRelayWrappedError(error)).toBeNull()
  })

  test('maps a wrapped upstream_error to a retryable server_error message', () => {
    const error = proxyWrapped({ error: { message: 'Upstream request failed', type: 'upstream_error' } })
    const msg = getAssistantMessageFromError(error, MODEL)
    expect(msg.error).toBe('server_error')
    expect(textOf(msg)).toBe('API Error: Upstream service is temporarily unavailable. Please try again.')
    expect(categorizeRetryableAPIError(error)).toBe('server_error')
  })
})
