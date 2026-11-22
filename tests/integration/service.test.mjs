/**
 * Lead-owned integration test: the whole relocation transaction against a
 * temp DSH home, with a faithful stand-in for ctx.workspaceRegistry (membership
 * filtered by canonical cwd) and ctx.sessionPersistence (headers read from the
 * real log files the engine writes).
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { constants as zlibConstants, zstdCompressSync } from 'node:zlib'
import { createService } from '../../server/service.mjs'
import { encodeSegment, readSessionLogHeader, sessionLogDir } from '../../server/engine.mjs'

const CHECKSUM = { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }
const SESSION_ID_A = 'session-aaaaaaaa-1111-4111-8111-111111111111'
const SESSION_ID_B = 'session-bbbbbbbb-2222-4222-8222-222222222222'

/** Write one synthetic current-format session log (header frame + event frames). */
async function writeSessionLog({ root, cwd, sessionId, events }) {
  const dir = sessionLogDir(root, cwd, sessionId)
  await mkdir(dir, { recursive: true })
  const header = { type: 'session', version: 4, id: sessionId, createdAt: 1_700_000_000_000, cwd, isSeeded: false }
  const frames = [zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`), CHECKSUM)]
  for (const event of events) frames.push(zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`), CHECKSUM))
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(frames))
  await writeFile(join(dir, 'session.lock'), '')
  return dir
}

/** One `tool/call` write event naming an absolute path. */
function writeEvent(seq, path) {
  return {
    type: 'tool/call',
    seq,
    time: 1_700_000_000_000 + seq,
    data: {
      turn: 1,
      step: 1,
      callId: `call-${seq}`,
      name: 'write',
      arguments: JSON.stringify({ file_path: path, content: 'x' }),
    },
  }
}

/** Stand-in for ctx.sessionPersistence: headers from the real log files. */
function fakePersistence(root) {
  return {
    config: { root },
    async list() {
      const headers = []
      for (const project of await readdir(root, { withFileTypes: true }).catch(() => [])) {
        if (!project.isDirectory()) continue
        for (const session of await readdir(join(root, project.name), { withFileTypes: true })) {
          if (!session.isDirectory()) continue
          const read = await readSessionLogHeader(join(root, project.name, session.name))
          if (read !== undefined) headers.push({ header: read.header, revision: 1 })
        }
      }
      return headers
    },
  }
}

/**
 * Stand-in for ctx.workspaceRegistry with DSH's semantics: membership is filtered
 * by canonical cwd equality and attachSession validates the stored header cwd.
 */
function fakeRegistry(persistence) {
  const entities = new Map()
  const sessionPaths = new Map()
  const headers = new Map()
  let nextId = 0
  const entity = (record) => ({
    id: record.id,
    path: record.path,
    title: record.title,
    get sessionIds() {
      return record.sessionIds.filter(id => sessionPaths.get(id) === record.path)
    },
    async attachSession(sessionId) {
      if (record.sessionIds.includes(sessionId)) return
      headers.delete(sessionId)
      const snapshot = (await persistence.list()).find(item => item.header.id === sessionId)
      assert.ok(snapshot !== undefined, `attachSession: no stored header for ${sessionId}`)
      const cwd = await realpath(snapshot.header.cwd)
      assert.equal(cwd, record.path, `attachSession: cwd mismatch for ${sessionId}`)
      sessionPaths.set(sessionId, cwd)
      record.sessionIds = [sessionId, ...record.sessionIds]
    },
    async detachSession(sessionId) {
      record.sessionIds = record.sessionIds.filter(id => id !== sessionId)
      sessionPaths.delete(sessionId)
    },
    async setTitle(title) { record.title = title },
  })
  const create = (path, title) => {
    const canonical = path
    for (const candidate of entities.values()) if (candidate.path === canonical) return candidate
    const record = { id: `ws-${++nextId}`, path: canonical, title: title ?? canonical.split('/').pop(), sessionIds: [] }
    entities.set(record.id, record)
    return entity(record)
  }
  return {
    headers,
    sessionPaths,
    list: () => [...entities.values()].map(entity),
    get: id => (entities.has(id) ? entity(entities.get(id)) : undefined),
    resolveByPath: async path => [...entities.values()].map(entity).find(item => item.path === path),
    create: async (path, title) => create(await realpath(path), title),
    get archivedSessionIds() { return [] },
    rememberSessionPath: (id, path) => sessionPaths.set(id, path),
  }
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'sp-int-'))
  const home = join(root, 'home')
  const sourceProject = await realpath(await mkdir(join(root, 'source-project'), { recursive: true }).then(() => join(root, 'source-project')))
  const targetProject = join(root, 'target-project')
  const logRoot = join(home, 'sessions')
  await mkdir(logRoot, { recursive: true })

  // session-owned output plus one file a sibling session also wrote
  await writeFile(join(sourceProject, 'report.md'), 'report-content')
  await writeFile(join(sourceProject, 'shared.md'), 'shared-content')
  await writeFile(join(sourceProject, 'untouched.txt'), 'untouched-content')

  await writeSessionLog({
    root: logRoot, cwd: sourceProject, sessionId: SESSION_ID_A,
    events: [
      writeEvent(1, join(sourceProject, 'report.md')),
      writeEvent(2, join(sourceProject, 'shared.md')),
    ],
  })
  await writeSessionLog({
    root: logRoot, cwd: sourceProject, sessionId: SESSION_ID_B,
    events: [writeEvent(1, join(sourceProject, 'shared.md'))],
  })

  const persistence = fakePersistence(logRoot)
  const registry = fakeRegistry(persistence)
  const sourceWorkspace = await registry.create(sourceProject)
  await sourceWorkspace.attachSession(SESSION_ID_A)
  await sourceWorkspace.attachSession(SESSION_ID_B)
  assert.deepEqual(sourceWorkspace.sessionIds.sort(), [SESSION_ID_A, SESSION_ID_B].sort())

  const ctx = {
    logger: { warn: () => {} },
    get: (name) => {
      if (name === 'workspaceRegistry') return registry
      if (name === 'sessionPersistence') return persistence
      return undefined
    },
  }
  const service = createService({ ctx, config: { storageDir: join(home, 'storages', 'session-projects') } })
  return { root, home, sourceProject, targetProject, logRoot, registry, service, sourceWorkspace }
}

test('relocate moves the log, the files and the membership, and undo restores all three', async () => {
  const { root, sourceProject, targetProject, logRoot, registry, service, sourceWorkspace } = await setup()
  try {
    const state = await service.state()
    assert.equal(state.projects.length, 1)
    const row = state.sessions.find(item => item.sessionId === SESSION_ID_A)
    assert.equal(row.cwd, sourceProject)
    assert.equal(row.live, false)

    const { plan } = await service.plan({
      sessionIds: [SESSION_ID_A],
      target: { kind: 'new', path: targetProject },
    })
    assert.deepEqual(plan.blockers, [])
    assert.equal(plan.sessions.length, 1)
    const planned = plan.sessions[0]
    const actions = planned.files.map(file => [file.from, file.action])
    assert.deepEqual(actions.sort(), [
      [join(sourceProject, 'report.md'), 'move'],
      [join(sourceProject, 'shared.md'), 'copy'],
    ].sort(), 'shared output is copied, exclusive output is moved')
    assert.ok(planned.sessionDir.startsWith(targetProject), planned.sessionDir)

    const relocated = await service.relocate({
      sessionIds: [SESSION_ID_A],
      target: { kind: 'new', path: targetProject },
    })
    assert.deepEqual(relocated.result.failed, [])
    assert.deepEqual(relocated.result.completed, [SESSION_ID_A])

    // 1. log directory moved and header rewritten
    const newLogDir = sessionLogDir(logRoot, await realpath(targetProject), SESSION_ID_A)
    const moved = await readSessionLogHeader(newLogDir)
    assert.equal(moved.header.cwd, await realpath(targetProject))
    assert.equal(moved.eventCount, 2)
    assert.equal(existsSync(sessionLogDir(logRoot, sourceProject, SESSION_ID_A)), false)

    // 2. files: exclusive moved, shared copied, untouched left alone
    const sessionDir = planned.sessionDir
    assert.equal((await readFile(join(sessionDir, 'report.md'), 'utf8')), 'report-content')
    assert.equal(existsSync(join(sourceProject, 'report.md')), false)
    assert.equal((await readFile(join(sessionDir, 'shared.md'), 'utf8')), 'shared-content')
    assert.equal((await readFile(join(sourceProject, 'shared.md'), 'utf8')), 'shared-content')
    assert.equal((await readFile(join(sourceProject, 'untouched.txt'), 'utf8')), 'untouched-content')
    assert.equal(existsSync(join(sessionDir, 'untouched.txt')), false)

    // 3. membership: out of the source project, into the (newly created) target project
    const target = (await registry.resolveByPath(await realpath(targetProject)))
    assert.ok(target !== undefined, 'target project is registered')
    assert.ok(target.sessionIds.includes(SESSION_ID_A))
    assert.deepEqual(sourceWorkspace.sessionIds, [SESSION_ID_B])

    // 4. undo restores everything
    const undone = await service.undo({ journalId: relocated.journalId })
    assert.deepEqual(undone.result.failed, [])
    const restored = await readSessionLogHeader(sessionLogDir(logRoot, sourceProject, SESSION_ID_A))
    assert.equal(restored.header.cwd, sourceProject)
    assert.equal((await readFile(join(sourceProject, 'report.md'), 'utf8')), 'report-content')
    assert.ok(sourceWorkspace.sessionIds.includes(SESSION_ID_A))
    assert.deepEqual((registry.get(`ws-2`)?.sessionIds) ?? [], [])
    assert.equal(existsSync(sessionDir), false, 'the created session directory is gone after undo')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a live session is refused with session-live and nothing is touched', async () => {
  const { root, sourceProject, targetProject, logRoot, registry, service } = await setup()
  try {
    const liveCtx = {
      logger: { warn: () => {} },
      get: (name) => {
        if (name === 'workspaceRegistry') return registry
        if (name === 'sessionPersistence') return fakePersistence(logRoot)
        if (name === 'sessions') return { get: id => (id === SESSION_ID_A ? { header: { id } } : undefined), list: () => [] }
        return undefined
      },
    }
    const liveService = createService({ ctx: liveCtx, config: { storageDir: join(root, 'home', 'storages', 'session-projects') } })
    const { plan } = await liveService.plan({ sessionIds: [SESSION_ID_A], target: { kind: 'new', path: targetProject } })
    assert.deepEqual(plan.blockers.map(item => item.code), ['session-live'])
    await assert.rejects(
      () => liveService.relocate({ sessionIds: [SESSION_ID_A], target: { kind: 'new', path: targetProject } }),
      error => error.code === 'session-live',
    )
    assert.equal((await readFile(join(sourceProject, 'report.md'), 'utf8')), 'report-content')
    assert.equal(existsSync(targetProject), false)
    assert.ok(service !== undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
