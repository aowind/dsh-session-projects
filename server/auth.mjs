/**
 * Owner admission for the plugin HTTP surface.
 *
 * Boundary: this API reads and rewrites the user's private session logs, so only
 * the DSH owner may call it. `connection.admit(req)` is the only trusted source
 * of identity; anything unexpected fails closed.
 */

/** @typedef {{ok: true} | {ok: false, status: number, error?: Error}} OwnerAdmission */

/**
 * Decide whether an HTTP request may use the session-projects API.
 * @param {{admit?: (req: unknown) => unknown}} connection DSH connection service
 * @param {unknown} req incoming request
 * @returns {OwnerAdmission}
 */
export function ownerAdmission(connection, req) {
  try {
    if (!connection || typeof connection.admit !== 'function') return { ok: false, status: 403 }
    const admission = connection.admit(req)
    if (!admission || typeof admission !== 'object') return { ok: false, status: 403 }
    if ('rejection' in admission) {
      const status = Number(admission.rejection)
      const normalized = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 403
      return { ok: false, status: normalized }
    }
    const principal = admission.peer?.principal
    if (principal?.kind === 'owner') return { ok: true }
    return { ok: false, status: 403 }
  } catch (error) {
    return { ok: false, status: 403, error }
  }
}
