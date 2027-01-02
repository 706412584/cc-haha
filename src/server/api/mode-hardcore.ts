/**
 * 强注入 (hardcore) preferences REST API
 *
 * GET /api/mode-hardcore — read the toggle + position
 * PUT /api/mode-hardcore — update either/both fields: { enabled?, position? }
 *                          (position: head | tail | both)
 *
 * The layer itself only applies to unrestricted / redteam sessions; the
 * preference is global because "what this mode looks like" is a user-level
 * choice, same as the orchestration prompt overrides.
 */

import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { modeHardcorePreferencesService } from '../services/modeHardcorePreferencesService.js'

export async function handleModeHardcoreApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  void url
  void segments

  try {
    if (req.method === 'GET') {
      const preferences = await modeHardcorePreferencesService.getPreferences()
      return Response.json({
        enabled: preferences.enabled,
        position: preferences.position,
        refusalRetry: preferences.refusalRetry,
      })
    }

    if (req.method === 'PUT') {
      const body = await parseJsonBody(req)
      const updated = await modeHardcorePreferencesService.setPreferences({
        enabled: body.enabled,
        position: body.position,
        refusalRetry: body.refusalRetry,
      })
      return Response.json({
        ok: true,
        enabled: updated.enabled,
        position: updated.position,
        refusalRetry: updated.refusalRetry,
      })
    }

    throw methodNotAllowed(req.method)
  } catch (error) {
    return errorResponse(error)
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
