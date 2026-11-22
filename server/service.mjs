/**
 * Host service for session-projects: registry membership, the relocation
 * transaction and the undo path. The filesystem + session-log mechanics live in
 * ./engine.mjs; this module only owns DSH service interaction and the journal.
 *
 * Relocation order (crash-safe):
 *   1. session log: rewrite header cwd and move the log directory to the target
 *   2. files: move/copy attributable output into <target>/<slug>/
 *   3. membership: detach from the old project, attach to the target project
 *   The journal is appended before the success response is returned, and undo
 *   runs the same three steps backwards.
 */
import { mkdir, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { ApiError, idList, oneId } from './http.mjs'
import { JournalStore } from './journal.mjs'
import * as engine from './engine.mjs'

const MAX_OTHER_SESSIONS = 40

/**
 * Build the plugin service bound to one Host context.
 * @param {{ ctx: any, config?: { storageDir?: string } }} options
 */
export function createService({ ctx, config = {} }) {
  const storageDir = resolve(
    config.storageDir
      ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'storages', 'session-projects'),
  )
  const journals = new JournalStore(storageDir, { logger: ctx.logger })
  const attributionCache = new Map()
  const now = () => new Date()

  const registry = () => {
    const service = ctx.get('workspaceRegistry')
    if (service === undefined) throw new ApiError('internal', 'workspace registry is unavailable')
    return service
  }
  const persistence = () => {
    const service = ctx.get('sessionPersistence')
    if (service === undefined) throw new ApiError('internal', 'session persistence is unavailable')
    return service
  }
  const logRoot = () => {
    const root = persistence().config?.root
    if (typeof root !== 'string' || root.length === 0) throw new ApiError('internal', 'session log root is unknown')
    return resolve(root)
  }
  const liveSession = (sessionId) => ctx.get('sessions')?.get(sessionId)
  const liveAgent = (sessionId) => ctx.get('agents')?.get(sessionId)

  /** Stored headers for every cold session, keyed by id. */
  async function storedHeaders() {
    const snapshots = await persistence().list()
    const headers = new Map()
    for (const snapshot of snapshots) {
      const header = snapshot?.header
      if (header?.id !== undefined) headers.set(header.id, header)
    }
    return headers
  }

  function workspaceIndex(entities) {
    const bySession = new Map()
    for (const entity of entities) {
      for (const sessionId of entity.sessionIds) bySession.set(sessionId, entity)
    }
    return bySession
  }

  /**
   * Session rows for the client: stored identity plus live/archived state.
   * @returns {Promise<import('../docs/contract.md').SessionRow[]>}
   */
  async function sessionRows() {
    const entities = registry().list()
    const owner = workspaceIndex(entities)
    const archived = new Set(registry().archivedSessionIds)
    const rows = []
    for (const header of (await storedHeaders()).values()) {
      rows.push({
        sessionId: header.id,
        cwd: header.cwd,
        workspaceId: String(owner.get(header.id)?.id ?? '') || undefined,
        live: liveSession(header.id) !== undefined || liveAgent(header.id) !== undefined,
        archived: archived.has(header.id),
      })
    }
    // A live session whose log was never materialized still deserves a row.
    for (const session of ctx.get('sessions')?.list?.() ?? []) {
      const id = session.header?.id ?? session.id
      if (id === undefined || rows.some(row => row.sessionId === id)) continue
      rows.push({
        sessionId: id,
        cwd: session.header?.cwd,
        workspaceId: String(owner.get(id)?.id ?? '') || undefined,
        live: true,
        archived: archived.has(id),
      })
    }
    return rows
  }

  async function state() {
    const entities = registry().list()
    const projects = entities.map(entity => ({
      workspaceId: String(entity.id),
      path: entity.path,
      title: entity.title,
      sessionCount: entity.sessionIds.length,
    }))
    const items = await journals.read()
    return {
      ok: true,
      projects,
      sessions: await sessionRows(),
      journals: items.map(item => ({
        journalId: item.journalId,
        createdAt: item.createdAt,
        status: item.status,
        sessionCount: item.sessions?.length ?? 0,
        targetPath: item.targetPath,
        undoneAt: item.undoneAt,
      })),
    }
  }

  /** Resolve a wire target into { path, workspaceId?, title? }. */
  async function resolveTarget(target) {
    if (target?.kind === 'existing') {
      const id = oneId(target.workspaceId, 'target.workspaceId')
      const entity = registry().get(id)
      if (entity === undefined) throw new ApiError('not-found', `unknown project '${id}'`)
      return { path: entity.path, workspaceId: String(entity.id), title: entity.title }
    }
    if (target?.kind === 'new') {
      if (typeof target.path !== 'string' || !isAbsolute(target.path)) {
        throw new ApiError('invalid-input', 'target.path must be an absolute directory path')
      }
      return {
        path: resolve(target.path),
        title: typeof target.title === 'string' ? target.title : undefined,
      }
    }
    throw new ApiError('invalid-input', 'target must be { kind: "existing", workspaceId } or { kind: "new", path }')
  }

  /**
   * Attribute files of sessions that are NOT in this batch but share a source
   * directory, so shared output is copied instead of moved.
   */
  function otherSessionReader(batchIds) {
    const logRootPath = logRoot()
    const batchKey = [...batchIds].sort().join(',')
    return async (cwd) => {
      const cacheKey = `other:${batchKey}:${cwd}`
      if (attributionCache.has(cacheKey)) return attributionCache.get(cacheKey)
      const siblings = []
      try {
        for (const sessionId of await engine.listSessionIdsAt(logRootPath, cwd)) {
          if (batchIds.has(sessionId) || siblings.length >= MAX_OTHER_SESSIONS) continue
          siblings.push(sessionId)
        }
      } catch (error) {
        ctx.logger?.warn?.(`[session-projects] sibling attribution skipped: ${String(error?.message ?? error)}`)
      }
      const paths = []
      for (const sessionId of siblings) {
        try {
          paths.push(...await engine.attributeSessionFiles({ root: logRootPath, sessionId, cwd }))
        } catch (error) {
          ctx.logger?.warn?.(`[session-projects] attribution failed for ${sessionId}: ${String(error?.message ?? error)}`)
        }
      }
      attributionCache.set(cacheKey, paths)
      return paths
    }
  }

  /** Build the dry-run plan the client confirms. */
  async function plan(request) {
    const ids = idList(request?.sessionIds)
    const target = await resolveTarget(request?.target)
    const headers = await storedHeaders()
    const entities = registry().list()
    const owner = workspaceIndex(entities)
    const archived = new Set(registry().archivedSessionIds)
    const sessions = ids.map((sessionId) => {
      const header = headers.get(sessionId)
      const live = liveSession(sessionId) !== undefined || liveAgent(sessionId) !== undefined
      return {
        sessionId,
        cwd: header?.cwd,
        missing: header === undefined,
        live,
        archived: archived.has(sessionId),
        fromWorkspaceId: owner.get(sessionId) === undefined ? undefined : String(owner.get(sessionId).id),
      }
    })
    const planned = await engine.planRelocation({
      root: logRoot(),
      sessions,
      target,
      readOtherSessionFiles: otherSessionReader(new Set(ids)),
    })
    return { plan: planned, sessions, target }
  }

  /** Forget the registry's cached cold header so attachSession re-reads the rewritten one. */
  function invalidateHeaderCache(sessionId) {
    try {
      const cache = registry().headers
      if (cache instanceof Map) cache.delete(sessionId)
    } catch (error) {
      ctx.logger?.warn?.(`[session-projects] header cache not reachable: ${String(error?.message ?? error)}`)
    }
  }

  async function attachToTarget(sessionId, targetWorkspaceId) {
    const entity = registry().get(targetWorkspaceId)
    if (entity === undefined) throw new ApiError('not-found', `unknown project '${targetWorkspaceId}'`)
    invalidateHeaderCache(sessionId)
    await entity.attachSession(sessionId)
  }

  async function detachFromOld(sessionId, fromWorkspaceId) {
    if (fromWorkspaceId === undefined) return
    const entity = registry().get(fromWorkspaceId)
    if (entity === undefined) return
    try {
      if (typeof entity.detachSession === 'function') await entity.detachSession(sessionId)
    } catch (error) {
      ctx.logger?.warn?.(`[session-projects] detach failed for ${sessionId}: ${String(error?.message ?? error)}`)
    }
  }

  /** Ensure the target project directory exists and is registered. */
  async function ensureTargetWorkspace(target) {
    if (target.workspaceId !== undefined) return registry().get(target.workspaceId)
    await mkdir(target.path, { recursive: true })
    const existing = await registry().resolveByPath(target.path)
    if (existing !== undefined) return existing
    return await registry().create(target.path, target.title)
  }

  async function relocate(request) {
    const { plan: planned, target } = await plan(request)
    if (planned.blockers.length > 0) {
      const live = planned.blockers.filter(blocker => blocker.code === 'session-live')
      if (live.length > 0) {
        throw new ApiError('session-live', live.map(blocker => blocker.message).join('; '))
      }
      throw new ApiError('invalid-input', planned.blockers.map(blocker => blocker.message).join('; '))
    }
    // The target directory may not exist yet, so a path lookup may throw ENOENT.
    const preexistingTarget = target.workspaceId !== undefined
      || (await registry().resolveByPath(target.path).catch(() => undefined)) !== undefined
    const targetWorkspace = await ensureTargetWorkspace(target)
    const targetWorkspaceId = String(targetWorkspace.id)
    const journalSessions = []
    const completed = []
    const failed = []

    for (const session of planned.sessions) {
      try {
        const log = await engine.rewriteSessionLogCwd({
          root: logRoot(),
          sessionId: session.sessionId,
          fromCwd: session.fromCwd,
          toCwd: planned.targetPath,
        })
        const records = await engine.applyFileMoves({ files: session.files })
        await detachFromOld(session.sessionId, session.fromWorkspaceId ?? undefined)
        let membership = 'moved'
        try {
          await attachToTarget(session.sessionId, targetWorkspaceId)
        } catch (error) {
          membership = 'failed'
          ctx.logger?.warn?.(`[session-projects] membership failed for ${session.sessionId}: ${String(error?.message ?? error)}`)
        }
        journalSessions.push({
          sessionId: session.sessionId,
          fromCwd: session.fromCwd,
          toCwd: planned.targetPath,
          fromWorkspaceId: session.fromWorkspaceId ?? undefined,
          toWorkspaceId: targetWorkspaceId,
          sessionDir: session.sessionDir,
          log,
          files: records,
          membership,
        })
        completed.push(session.sessionId)
      } catch (error) {
        failed.push({ sessionId: session.sessionId, message: String(error?.message ?? error) })
      }
    }

    const journal = {
      version: 1,
      journalId: `j-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      createdAt: now().toISOString(),
      status: failed.length === 0 ? 'done' : completed.length === 0 ? 'failed' : 'partial',
      targetPath: planned.targetPath,
      targetWorkspaceId,
      targetWorkspaceCreated: !preexistingTarget,
      sessions: journalSessions,
    }
    if (journalSessions.length > 0) await journals.append(journal)
    return { ok: true, journalId: journal.journalId, plan: planned, result: { completed, failed } }
  }

  async function undo(request) {
    const journalId = oneId(request?.journalId, 'journalId')
    const entry = (await journals.read()).find(item => item?.journalId === journalId)
    if (entry === undefined) throw new ApiError('not-found', `unknown journal '${journalId}'`)
    if (entry.undoneAt !== undefined) throw new ApiError('conflict', `journal '${journalId}' was already undone`)
    const completed = []
    const failed = []
    for (const session of [...(entry.sessions ?? [])].reverse()) {
      try {
        await engine.undoFileMoves({ records: session.files ?? [] })
        if (typeof session.sessionDir === 'string' && session.sessionDir.length > 0) {
          // Undo restores the files; the directory relocation created is ours to remove.
          await rmdir(session.sessionDir).catch(() => {})
        }
        await engine.rewriteSessionLogCwd({
          root: logRoot(),
          sessionId: session.sessionId,
          fromCwd: session.toCwd,
          toCwd: session.fromCwd,
        })
        await detachFromOld(session.sessionId, session.toWorkspaceId)
        if (session.fromWorkspaceId !== undefined) {
          try {
            await attachToTarget(session.sessionId, session.fromWorkspaceId)
          } catch (error) {
            ctx.logger?.warn?.(`[session-projects] undo membership failed for ${session.sessionId}: ${String(error?.message ?? error)}`)
          }
        }
        completed.push(session.sessionId)
      } catch (error) {
        failed.push({ sessionId: session.sessionId, message: String(error?.message ?? error) })
      }
    }
    if (failed.length === 0) {
      await journals.update(journalId, item => ({ ...item, status: 'undone', undoneAt: now().toISOString() }))
      // A project this relocation created and left empty must not outlive the undo.
      if (entry.targetWorkspaceCreated === true && entry.targetWorkspaceId !== undefined) {
        try {
          const entity = registry().get(entry.targetWorkspaceId)
          if (entity !== undefined && entity.sessionIds.length === 0) {
            await registry().delete(entry.targetWorkspaceId)
          }
        } catch (error) {
          ctx.logger?.warn?.(`[session-projects] cannot retire the created project: ${String(error?.message ?? error)}`)
        }
      }
    }
    return { ok: true, journalId, result: { completed, failed } }
  }

  return { state, plan, relocate, undo }
}
