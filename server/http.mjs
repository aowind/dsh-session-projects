/**
 * HTTP plumbing: JSON responses, bounded body reads and the plugin error taxonomy.
 * Codes: invalid-input -> 400, session-live -> 409, not-found -> 404, conflict -> 409,
 * everything else -> 500.
 */

const DEFAULT_BODY_LIMIT = 1024 * 1024
const DEFAULT_BODY_TIMEOUT_MS = 30_000
const MAX_ID_LENGTH = 200

const STATUS_BY_CODE = new Map([
  ['invalid-input', 400],
  ['session-live', 409],
  ['not-found', 404],
  ['conflict', 409],
])

/** One plugin request failure with a stable wire code. */
export class ApiError extends Error {
  /**
   * @param {string} code stable wire code
   * @param {string} message human readable
   */
  constructor(code, message) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

/** Write a JSON response with no-store headers. */
export function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/** Map a thrown value onto the wire failure shape and status. */
export function failure(error) {
  const code = typeof error?.code === 'string' && STATUS_BY_CODE.has(error.code) ? error.code : 'internal'
  const status = STATUS_BY_CODE.get(code) ?? 500
  return { status, body: { ok: false, code, message: String(error?.message ?? error) } }
}

/** Read and JSON-parse a request body with hard byte and time limits. */
export function readBody(req, { limit = DEFAULT_BODY_LIMIT, timeoutMs = DEFAULT_BODY_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      req.off?.('data', onData)
      req.off?.('end', onEnd)
      req.off?.('error', onError)
      fn(value)
    }
    const onData = (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish(reject, new ApiError('invalid-input', 'request body is too large'))
        req.destroy?.()
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim().length === 0) return finish(resolve, {})
      try {
        finish(resolve, JSON.parse(text))
      } catch {
        finish(reject, new ApiError('invalid-input', 'request body is not valid JSON'))
      }
    }
    const onError = (error) => finish(reject, error)
    const timer = setTimeout(() => finish(reject, new ApiError('invalid-input', 'request body timed out')), timeoutMs)
    timer.unref?.()
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

/** Accept an id list of short opaque session ids. */
export function idList(value, field = 'sessionIds') {
  if (!Array.isArray(value) || value.length === 0) throw new ApiError('invalid-input', `${field} must be a non-empty array`)
  const ids = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > MAX_ID_LENGTH) {
      throw new ApiError('invalid-input', `${field} contains an invalid id`)
    }
    if (!ids.includes(item)) ids.push(item)
  }
  return ids
}

/** Accept one short opaque id. */
export function oneId(value, field) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new ApiError('invalid-input', `${field} must be a non-empty id`)
  }
  return value
}
