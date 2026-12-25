/**
 * Upstream session-id rotation for relays that cap requests per conversation.
 *
 * Some relays (OpenCode Zen Go, for example) count requests per conversation id
 * and refuse the whole conversation once the cap is hit, answering
 * `400 {"error":{"code":"session_request_limit_exceeded"}}`. Others cap model
 * replies per conversation (星驰/keyruo: `session_turn_limit_exceeded` after
 * 100 turns). The conversation itself is not lost — every request re-sends the
 * full history — so the cap only binds the identities the proxy sends upstream.
 * Rotating them (same conversation, fresh counter) lets the session continue
 * in place instead of forcing the user to export the transcript and start
 * over. The proxy rotates both the `$SESSION_ID` header template AND
 * `prompt_cache_key`, since relays may key their counter on either.
 *
 * Rotation is deliberately narrow:
 * - Only the relay's own limit error codes trigger it, never any other 400.
 * - Only presets whose upstream header template carries `$SESSION_ID` opt in;
 *   a relay that identifies the conversation by something else gains nothing
 *   from a rotated id, and the retry would double upstream traffic for nothing.
 * - It proves itself per id: a rotated id that was refused before it ever
 *   served a successful request disables rotation for the conversation — the
 *   relay evidently counts on something else (account, API key), or rejects
 *   the id's format. A rotated id that served successfully and later hits the
 *   cap has simply exhausted its own counter and rotates onward.
 */

const ROTATION_TTL_MS = 6 * 60 * 60 * 1000
const MAX_ROTATIONS_PER_SESSION = 25
const MAX_TRACKED_SESSIONS = 1000

export const SESSION_LIMIT_ERROR_CODE = 'session_request_limit_exceeded'
/** Relays also cap model-turn counts per conversation (e.g. 星驰's 100 轮). */
export const TURN_LIMIT_ERROR_CODE = 'session_turn_limit_exceeded'

/** Whether a 400 body is a per-conversation cap that a fresh upstream id can lift. */
export function isRotatableSessionLimitError(errorText: string): boolean {
  return errorText.includes(SESSION_LIMIT_ERROR_CODE) || errorText.includes(TURN_LIMIT_ERROR_CODE)
}

type RotationEntry = {
  count: number
  currentId: string
  /** Whether `currentId` ever served a successful request. */
  currentIdSucceeded: boolean
  disabled: boolean
  updatedAt: number
}

const rotations = new Map<string, RotationEntry>()

function pruneExpired(now: number): void {
  for (const [key, entry] of rotations) {
    if (now - entry.updatedAt > ROTATION_TTL_MS) rotations.delete(key)
  }
  while (rotations.size > MAX_TRACKED_SESSIONS) {
    // Map preserves insertion order; the oldest entry is the least recently
    // touched because every touch re-puts it below.
    const oldest = rotations.keys().next().value
    if (oldest === undefined) break
    rotations.delete(oldest)
  }
}

function touch(inboundSessionId: string, entry: RotationEntry, now: number): void {
  entry.updatedAt = now
  rotations.delete(inboundSessionId)
  rotations.set(inboundSessionId, entry)
}

/**
 * Whether a preset's upstream header template actually carries the session id.
 * Without it the relay identifies the conversation by something the proxy does
 * not control, so rotation is meaningless.
 */
export function templateCarriesSessionId(template: Record<string, string> | undefined): boolean {
  if (!template) return false
  return Object.values(template).some(value => value.includes('$SESSION_ID'))
}

/**
 * The session id the proxy should send upstream for this conversation: the
 * rotated id once a rotation is active, the inbound id otherwise.
 */
export function getEffectiveUpstreamSessionId(inboundSessionId: string): string {
  const entry = rotations.get(inboundSessionId)
  if (!entry || entry.disabled) return inboundSessionId
  touch(inboundSessionId, entry, Date.now())
  return entry.currentId
}

/**
 * Record that a request under the conversation's current upstream id succeeded,
 * so a later refusal of that id reads as "counter exhausted" (rotate onward)
 * rather than "rotation does not work here" (disable).
 */
export function markUpstreamSessionSuccess(inboundSessionId: string): void {
  const entry = rotations.get(inboundSessionId)
  if (!entry || entry.disabled) return
  entry.currentIdSucceeded = true
  touch(inboundSessionId, entry, Date.now())
}

/**
 * Record that the upstream refused this conversation with the session-limit
 * error code, and return the id the retry should use.
 *
 * Returns the next rotated id when rotation can still help, and `null` when it
 * cannot: the refused id never served a successful request (rotation is
 * provably useless for this relay), rotation was disabled earlier, or the
 * per-conversation cap was reached.
 */
export function recordSessionLimitExceeded(inboundSessionId: string, attemptedId: string): string | null {
  if (!inboundSessionId) return null
  const now = Date.now()
  pruneExpired(now)

  const entry = rotations.get(inboundSessionId)
  if (entry?.disabled) return null
  if (entry && attemptedId === entry.currentId && attemptedId !== inboundSessionId && !entry.currentIdSucceeded) {
    // The freshly rotated id was refused before it ever worked.
    entry.disabled = true
    entry.updatedAt = now
    return null
  }
  if (entry && entry.count >= MAX_ROTATIONS_PER_SESSION) {
    entry.disabled = true
    entry.updatedAt = now
    return null
  }
  const count = (entry?.count ?? 0) + 1
  const currentId = `${inboundSessionId}-r${count}`
  rotations.set(inboundSessionId, { count, currentId, currentIdSucceeded: false, disabled: false, updatedAt: now })
  return currentId
}

export function resetSessionRotationForTests(): void {
  rotations.clear()
}
