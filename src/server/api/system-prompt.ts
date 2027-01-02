/**
 * Main system-prompt preferences REST API
 *
 * Normal (default) slot — replaces the base system prompt wholesale:
 *   GET    /api/system-prompt            — read override + built-in snapshot + presets
 *   PUT    /api/system-prompt            — replace { text } (whitespace-only resets it)
 *   DELETE /api/system-prompt            — drop the override, restoring the built-in
 *
 * Per-mode slots (owned by the mode; only that mode's sessions use them):
 *   PUT    /api/system-prompt/modes/:mode      — { text } (unrestricted | redteam)
 *   DELETE /api/system-prompt/modes/:mode      — clear the slot
 *
 * Named preset library (user-managed, add/delete/edit):
 *   POST   /api/system-prompt/presets          — { name, text? } → { preset }
 *   PUT    /api/system-prompt/presets/:id      — { name?, text? } → { preset }
 *   DELETE /api/system-prompt/presets/:id      — delete
 *
 * Distinct from `/api/orchestration-prompts`: that endpoint edits the three
 * per-mode ADDENDA, while this one replaces the session's base system prompt
 * wholesale via `--system-prompt-file`.
 */

import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  isSystemPromptModePreset,
  MAX_SYSTEM_PROMPT_CHARS,
  systemPromptPreferencesService,
} from '../services/systemPromptPreferencesService.js'

export async function handleSystemPromptApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  void url
  const rest = segments.slice(2)

  try {
    if (rest.length === 2 && rest[0] === 'modes') {
      const flavor = rest[1]!
      if (!isSystemPromptModePreset(flavor)) {
        throw ApiError.badRequest('Unknown system prompt mode')
      }
      if (req.method === 'PUT') {
        const body = await parseJsonBody(req)
        const text = body.text
        if (typeof text !== 'string') {
          throw ApiError.badRequest('Missing or invalid "text" in request body')
        }
        await systemPromptPreferencesService.setModePreset(flavor, text)
        return Response.json({ ok: true, isCustom: text.trim().length > 0 })
      }
      if (req.method === 'DELETE') {
        await systemPromptPreferencesService.clearModePreset(flavor)
        return Response.json({ ok: true, isCustom: false })
      }
      throw methodNotAllowed(req.method)
    }

    if (rest[0] === 'presets' && (rest.length === 1 || rest.length === 2)) {
      if (rest.length === 1 && req.method === 'POST') {
        const body = await parseJsonBody(req)
        const preset = await systemPromptPreferencesService.createNamedPreset({
          name: body.name,
          text: body.text,
        })
        return Response.json({ ok: true, preset })
      }
      if (rest.length === 2 && req.method === 'PUT') {
        const body = await parseJsonBody(req)
        const preset = await systemPromptPreferencesService.updateNamedPreset(rest[1]!, {
          name: body.name,
          text: body.text,
        })
        return Response.json({ ok: true, preset })
      }
      if (rest.length === 2 && req.method === 'DELETE') {
        await systemPromptPreferencesService.deleteNamedPreset(rest[1]!)
        return Response.json({ ok: true })
      }
      throw methodNotAllowed(req.method)
    }

    if (rest.length > 0) {
      throw new ApiError(404, 'Not found', 'NOT_FOUND')
    }

    if (req.method === 'GET') {
      const [resolved, builtIn, preferences] = await Promise.all([
        systemPromptPreferencesService.getResolvedPrompt(),
        loadBuiltInSnapshot(),
        systemPromptPreferencesService.readPreferences(),
      ])
      const slot = (flavor: 'unrestricted' | 'redteam') => {
        const text = preferences.modePresets?.[flavor]
        return text
          ? { custom: text, isCustom: true }
          : { custom: null as string | null, isCustom: false }
      }
      return Response.json({
        custom: resolved.custom,
        isCustom: resolved.isCustom,
        default: builtIn,
        maxChars: MAX_SYSTEM_PROMPT_CHARS,
        modePresets: {
          unrestricted: slot('unrestricted'),
          redteam: slot('redteam'),
        },
        namedPresets: preferences.namedPresets ?? [],
      })
    }

    if (req.method === 'PUT') {
      const body = await parseJsonBody(req)
      const text = body.text
      if (typeof text !== 'string') {
        throw ApiError.badRequest('Missing or invalid "text" in request body')
      }
      await systemPromptPreferencesService.setPrompt(text)
      // A whitespace-only body is treated as a reset, so report the state that
      // actually resulted rather than echoing the request.
      const resolved = await systemPromptPreferencesService.getResolvedPrompt()
      return Response.json({ ok: true, isCustom: resolved.isCustom })
    }

    if (req.method === 'DELETE') {
      await systemPromptPreferencesService.clearPrompt()
      return Response.json({ ok: true, isCustom: false })
    }

    throw methodNotAllowed(req.method)
  } catch (error) {
    return errorResponse(error)
  }
}

/**
 * The built-in static snapshot lives in the CLI's prompt module, whose import
 * graph is large and feature-gated. Load it lazily, only on GET, and never let
 * a failure here turn the whole preferences read into an error — the editor can
 * still show the user's override.
 */
async function loadBuiltInSnapshot(): Promise<string> {
  try {
    const { getStaticSystemPromptSnapshot } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../../constants/prompts.js') as typeof import('../../constants/prompts.js')
    return await getStaticSystemPromptSnapshot()
  } catch (error) {
    console.warn(
      `[system-prompt] Failed to build the built-in snapshot: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    return ''
  }
}

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ApiError.badRequest('JSON body must be an object')
  }
  return body as Record<string, unknown>
}

function methodNotAllowed(method: string): ApiError {
  return new ApiError(405, `Method ${method} not allowed`, 'METHOD_NOT_ALLOWED')
}
