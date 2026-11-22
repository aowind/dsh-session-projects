/**
 * dsh-session-projects — host half.
 *
 * Boundary: keeps the cordis wiring thin. It mounts the plugin's owner-only HTTP
 * surface on the DSH web server and hands every request to ./server/service.mjs,
 * which owns registry membership, the relocation transaction and the journal.
 * The filesystem and session-log mechanics live in ./server/engine.mjs.
 */
import { ownerAdmission } from './server/auth.mjs'
import { failure, json, readBody } from './server/http.mjs'
import { createService } from './server/service.mjs'

export const name = 'session-projects'

const API_PREFIX = '/session-projects/api'

/** Write a small JSON error without ever throwing into the DSH web server. */
function send(res, status, body) {
  try {
    json(res, status, body)
  } catch {
    /* socket already closed */
  }
}

export function apply(ctx, config) {
  const service = createService({ ctx, config })

  ctx.inject(['connection', 'webServer'], (webCtx) => {
    webCtx.effect(
      () => webCtx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: async (req, res) => {
          // Owner-only: this surface rewrites the user's private session logs.
          const admission = ownerAdmission(webCtx.connection, req)
          if (!admission.ok) {
            if (admission.error) {
              ctx.logger?.warn?.(`[session-projects] admission failed: ${String(admission.error?.message ?? admission.error)}`)
            }
            send(res, admission.status, { ok: false, code: 'unauthorized', message: 'unauthorized' })
            return
          }
          let url
          try {
            url = new URL(req.url ?? '/', 'http://localhost')
          } catch {
            send(res, 400, { ok: false, code: 'invalid-input', message: 'invalid request URL' })
            return
          }
          if (!url.pathname.startsWith(API_PREFIX)) {
            send(res, 404, { ok: false, code: 'not-found', message: 'unknown route' })
            return
          }
          const route = url.pathname.slice(API_PREFIX.length) || '/'
          const method = (req.method ?? 'GET').toUpperCase()
          try {
            if (route === '/state' && method === 'GET') {
              send(res, 200, await service.state())
              return
            }
            if (route === '/plan' && method === 'POST') {
              const body = await readBody(req)
              const { plan } = await service.plan(body)
              send(res, 200, { ok: true, plan })
              return
            }
            if (route === '/relocate' && method === 'POST') {
              send(res, 200, await service.relocate(await readBody(req)))
              return
            }
            if (route === '/undo' && method === 'POST') {
              send(res, 200, await service.undo(await readBody(req)))
              return
            }
            send(res, 404, { ok: false, code: 'not-found', message: `unknown route ${method} ${route}` })
          } catch (error) {
            const { status, body } = failure(error)
            if (status >= 500) {
              ctx.logger?.warn?.(`[session-projects] ${route} failed: ${String(error?.message ?? error)}`)
            }
            send(res, status, body)
          }
        },
      }),
      'session-projects: API routes',
    )
  })
}
