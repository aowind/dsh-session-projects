/**
 * Engine acceptance tests. The log-format tests run against a real DSH session
 * log copied out of ~/.dsh/sessions (originals are never touched); the reader
 * used for the "every event line is identical" assertion is an independent
 * whole-file zstd decode, not the engine's own frame scanner.
 */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync,
} from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

import {
  applyFileMoves, attributeSessionFiles, encodeSegment, encodeSessionIdSegment,
  listSessionIdsAt, planRelocation, readSessionLogHeader, rewriteSessionLogCwd,
  sessionLogDir, slugFor, undoFileMoves,
} from '../../server/engine.mjs'
import { scanZstdFrames } from '../../server/engine/zstd-frames.mjs'

const CHECKSUM = { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }

/* ------------------------------------------------------------------ helpers */

function tempRoot(t) {
  const dir = join(tmpdir(), 'dsh-session-projects-' + process.pid + '-' + Math.random().toString(16).slice(2))
  mkdirSync(dir, { recursive: true })
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** Every real zstd session log on this machine, newest format first, smallest first. */
function realSessionLogs() {
  const root = join(homedir(), '.dsh', 'sessions')
  const found = []
  let projects
  try {
    projects = readdirSync(root, { withFileTypes: true })
  } catch {
    return found
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    let sessions
    try {
      sessions = readdirSync(join(root, project.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const dir = join(root, project.name, session.name)
      let files
      try {
        files = readdirSync(dir)
      } catch {
        continue
      }
      for (const file of files) {
        if (!/^session\.v[1-9]\d*\.jsonl\.zstd$/.test(file)) continue
        found.push({ dir, file, version: Number(/\.v(\d+)\./.exec(file)[1]), size: statSync(join(dir, file)).size })
      }
    }
  }
  return found.sort((a, b) => b.version - a.version || a.size - b.size)
}

/** Independent decode: Node's zstd decompressor walks concatenated frames on its own. */
function readLogFile(path) {
  const bytes = readFileSync(path)
  const text = zstdDecompressSync(bytes).toString('utf8')
  assert.equal(text.at(-1), '\n', 'session log plaintext must end with a newline')
  const lines = text.split('\n')
  lines.pop()
  return { bytes, headerText: lines[0], header: JSON.parse(lines[0]), rows: lines.slice(1) }
}

/** Write one session log directory in DSH's real layout: header-only first frame, then one frame per batch. */
async function writeSessionLog(dir, { header, batches, version = 4 }) {
  const frames = [zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n'), CHECKSUM)]
  for (const batch of batches) {
    const text = batch.map(row => JSON.stringify(row) + '\n').join('')
    frames.push(zstdCompressSync(Buffer.from(text), CHECKSUM))
  }
  await mkdir(dir, { recursive: true })
  const name = 'session.v' + version + '.jsonl.zstd'
  await writeFile(join(dir, name), Buffer.concat(frames))
  await writeFile(join(dir, 'session.lock'), '')
  return join(dir, name)
}

/** Wait until an easy-to-take (or held) lease is observable, so the probe is not raced. */
async function waitForLease(leasePath, expectedHeld) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const held = spawnSync('flock', ['-n', '--', leasePath, 'true'], { stdio: 'ignore' }).status === 1
    if (held === expectedHeld) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('lease on ' + leasePath + ' never became ' + (expectedHeld ? 'held' : 'free'))
}

function toolCall(seq, name, args) {
  return { type: 'tool/call', seq, time: 1000 + seq, data: { turn: 1, step: 1, callId: 'call-' + seq, name, arguments: JSON.stringify(args) } }
}

function ptcDispatch(seq, name, args) {
  return { type: 'tool/ptc-dispatch', seq, time: 1000 + seq, data: { rootCallId: 'r', parentCallId: 'r', subCallId: 'r:ptc:' + seq, name, arguments: args, isError: false } }
}

/* -------------------------------------------------------------------- paths */

test('encodeSegment reproduces DSH project directory names', () => {
  // Documented rule, independent of this machine: every '/' becomes '-', then one
  // leading and one trailing '-' are added, and non [A-Za-z0-9._-] chars escape.
  assert.equal(encodeSegment('/home/example/code/app'), '--home-example-code-app--')
  assert.equal(encodeSegment('/home/example/code/app'), '--home-example-code-app--')
  assert.equal(encodeSegment('C:\\Users\\me'), '--C-Users-me--')
  assert.equal(encodeSegment('/'), '--root--')
  // On a machine that already has a DSH session root, the same rule must explain
  // at least one directory DSH really created there.
  const root = join(homedir(), '.dsh', 'sessions')
  if (existsSync(root)) {
    const names = readdirSync(root)
    assert.ok(names.length === 0 || names.every(name => name.startsWith('--') || name.startsWith('_no-cwd')),
      'every DSH project directory starts with the encoded separator: ' + names.slice(0, 3).join(', '))
  }
})

test('sessionLogDir lays a session out under its encoded project directory', () => {
  const root = join('/tmp', 'sp-root')
  const cwd = '/home/example/code/app'
  const sessionId = 'session-0123abcd'
  const dir = sessionLogDir(root, cwd, sessionId)
  assert.equal(dir, join(root, '--home-example-code-app--', sessionId))
  assert.equal(encodeSessionIdSegment(sessionId), sessionId)
  assert.equal(encodeSessionIdSegment('..'), '~002E~002E')
  assert.equal(encodeSessionIdSegment('a/b:c'), 'a~002Fb~003Ac')
  assert.equal(sessionLogDir(root, undefined, 'x'), join(root, '_no-cwd', 'x'))
})

test('slugFor is filesystem safe, bounded and non-empty', () => {
  const slug = slugFor('Fix the login retry loop / 会话整理', 'abcdef12-3456-7890-abcd-ef1234567890')
  assert.ok(slug.length <= 64, slug)
  assert.ok(slug.length > 0)
  assert.ok(!/[\\/:*?"<>|]/.test(slug), slug)
  assert.ok(!slug.includes('..'), slug)
  assert.equal(slug, slugFor('Fix the login retry loop / 会话整理', 'abcdef12-3456-7890-abcd-ef1234567890'))
  assert.match(slugFor(undefined, 'abcdef12-3456-7890-abcd-ef1234567890'), /^session-abcdef12$/)
  assert.ok(slugFor('x'.repeat(300), 'abcdef12').length <= 64)
  const odd = slugFor('...', '../..')
  assert.ok(odd.length > 0)
  assert.ok(!odd.includes('/'))
})

test('listSessionIdsAt reports the session ids of one project', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const cwd = '/home/example/code/app'
  for (const sessionId of ['session-aaaa1111', 'session-bbbb2222']) {
    await writeSessionLog(join(root, encodeSegment(cwd), sessionId), {
      header: { type: 'session', version: 4, id: sessionId, createdAt: 1, cwd, isSeeded: false },
      batches: [],
    })
  }
  const ids = await listSessionIdsAt(root, cwd)
  assert.deepEqual(ids.slice().sort(), ['session-aaaa1111', 'session-bbbb2222'])
  assert.deepEqual(await listSessionIdsAt(root, '/definitely/not/a/project'), [])
})

/* ------------------------------------------------------------- real session */

test('readSessionLogHeader reads a real current-format zstd log', async (t) => {
  const logs = realSessionLogs()
  if (logs.length === 0) {
    t.skip('no real DSH session logs on this machine; real-format case skipped')
    return
  }
  const [log] = logs
  const header = await readSessionLogHeader(log.dir)
  const independent = readLogFile(join(log.dir, log.file))
  assert.equal(header.generationFile, log.file)
  assert.equal(header.compressed, true)
  assert.equal(header.header.type, 'session')
  assert.equal(header.header.cwd, independent.header.cwd)
  assert.equal(header.eventCount, independent.rows.length)
  assert.equal(header.bytes, independent.bytes.length)
  t.diagnostic('real log ' + log.file + ': ' + header.eventCount + ' events, ' + header.bytes + ' bytes')
})

test('rewriteSessionLogCwd relocates a real log directory and preserves every event byte', async (t) => {
  const logs = realSessionLogs()
  if (logs.length === 0) {
    t.skip('no real DSH session logs on this machine; real-format case skipped')
    return
  }
  const tmp = tempRoot(t)
  const [log] = logs

  // Stage a copy of the real session directory at its real encoded path in a temp root.
  const staged = join(tmp, 'staged')
  await cp(log.dir, staged, { recursive: true })
  const root = join(tmp, 'sessions')
  const probe = readLogFile(join(staged, log.file))
  const sessionId = probe.header.id
  const fromCwd = probe.header.cwd
  const logDir = sessionLogDir(root, fromCwd, sessionId)
  await mkdir(dirname(logDir), { recursive: true })
  await cp(staged, logDir, { recursive: true })
  await rm(staged, { recursive: true, force: true })

  const beforePath = join(logDir, log.file)
  const beforeBytes = readFileSync(beforePath)
  const beforeFirstFrameEnd = scanZstdFrames(beforeBytes).frames[0].end
  const before = readLogFile(beforePath)

  const toCwd = join(tmp, 'project-target')
  const result = await rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd })

  assert.equal(result.fromDir, logDir)
  assert.equal(result.toDir, sessionLogDir(root, toCwd, sessionId))
  assert.equal(result.currentGeneration, log.file)

  // 1. the old directory is gone
  assert.equal(existsSync(logDir), false)
  // 2. the new directory sits at the encoded target path
  assert.equal(result.toDir, join(root, encodeSegment(toCwd), sessionId))
  const afterPath = join(result.toDir, result.currentGeneration)
  assert.ok(existsSync(afterPath))
  // 3. the header cwd was rewritten
  const after = readLogFile(afterPath)
  assert.equal(after.header.cwd, toCwd)
  // 4. event count and every event line identical
  assert.equal(after.rows.length, before.rows.length)
  assert.deepEqual(after.rows, before.rows)
  // ... byte-for-byte: everything after frame 0 is the source's own bytes
  const afterBytes = readFileSync(afterPath)
  const afterFirstFrameEnd = scanZstdFrames(afterBytes).frames[0].end
  assert.equal(Buffer.compare(afterBytes.subarray(afterFirstFrameEnd), beforeBytes.subarray(beforeFirstFrameEnd)), 0)

  t.diagnostic('before header: ' + before.headerText)
  t.diagnostic('after  header: ' + after.headerText)
  t.diagnostic('events ' + before.rows.length + ' -> ' + after.rows.length
    + ', bytes ' + beforeBytes.length + ' -> ' + afterBytes.length
    + ', first frame ' + beforeFirstFrameEnd + ' -> ' + afterFirstFrameEnd)

  // 5. a second run refuses instead of double-moving
  await assert.rejects(
    rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd }),
    error => error.code === 'ERR_NO_LOG',
  )
  assert.ok(existsSync(afterPath), 'the moved log must survive a refused second run')
})

test('rewriteSessionLogCwd keeps older generations intact beside the rewritten current one', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const fromCwd = join(tmp, 'project-from')
  const sessionId = 'session-generations'
  const logDir = sessionLogDir(root, fromCwd, sessionId)
  await mkdir(fromCwd, { recursive: true })
  await writeSessionLog(logDir, {
    header: { type: 'session', version: 4, id: sessionId, createdAt: 1, cwd: fromCwd, isSeeded: false, delegationDepth: 0 },
    batches: [[toolCall(0, 'write', { file_path: join(fromCwd, 'a.txt') })]],
  })
  const older = Buffer.from('an older generation this build does not decode')
  await writeFile(join(logDir, 'session.v3.jsonl.zstd'), older)

  const result = await rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd: join(tmp, 'project-to') })
  assert.equal(result.currentGeneration, 'session.v4.jsonl.zstd')
  assert.equal(Buffer.compare(readFileSync(join(result.toDir, 'session.v3.jsonl.zstd')), older), 0)
  assert.equal(existsSync(join(logDir, 'session.v3.jsonl.zstd')), false)
  assert.equal(existsSync(join(result.toDir, 'session.lock')), false, 'the write lease is not carried over')
})

/* ----------------------------------------------------------- rewrite guards */

test('rewriteSessionLogCwd refuses missing logs, wrong cwds, nested targets and live leases', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const fromCwd = join(tmp, 'project-from')
  const sessionId = 'session-from-1'
  await mkdir(fromCwd, { recursive: true })
  const logDir = sessionLogDir(root, fromCwd, sessionId)
  await writeSessionLog(logDir, {
    header: { type: 'session', version: 4, id: sessionId, createdAt: 1, cwd: fromCwd, isSeeded: false, delegationDepth: 0 },
    batches: [[toolCall(0, 'write', { file_path: join(fromCwd, 'a.txt') })]],
  })
  await writeFile(join(fromCwd, 'a.txt'), 'x')

  await assert.rejects(rewriteSessionLogCwd({ root, sessionId: 'nope', fromCwd, toCwd: join(tmp, 'p2') }),
    error => error.code === 'ERR_NO_LOG')
  await assert.rejects(rewriteSessionLogCwd({ root, sessionId, fromCwd: join(tmp, 'other'), toCwd: join(tmp, 'p2') }),
    error => error.code === 'ERR_NO_LOG')
  await assert.rejects(rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd: join(fromCwd, 'nested') }),
    error => error.code === 'ERR_TARGET_INSIDE_SOURCE')
  await assert.rejects(rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd: fromCwd }),
    error => error.code === 'ERR_TARGET_INSIDE_SOURCE')

  // The stored header cwd must equal fromCwd.
  const mismatchRoot = join(tmp, 'sessions-mismatch')
  const actualCwd = join(tmp, 'project-actual')
  // The directory is where fromCwd says, but the stored header records another cwd.
  const mismatchDir = sessionLogDir(mismatchRoot, fromCwd, sessionId)
  await writeSessionLog(mismatchDir, {
    header: { type: 'session', version: 4, id: sessionId, createdAt: 1, cwd: actualCwd, isSeeded: false, delegationDepth: 0 },
    batches: [[]],
  })
  await assert.rejects(
    rewriteSessionLogCwd({ root: mismatchRoot, sessionId, fromCwd, toCwd: join(tmp, 'p3') }),
    error => error.code === 'ERR_CWD_MISMATCH',
  )
  assert.ok(existsSync(mismatchDir), 'a refused rewrite must leave the source directory in place')

  // A write lease held by another process. flock(1) passes its descriptor to the
  // child it runs, so the lock outlives the parent: stop the whole process group.
  const leasePath = join(logDir, 'session.lock')
  const holder = spawn('flock', ['-x', '--', leasePath, 'sleep', '30'], { stdio: 'ignore', detached: true })
  const stopHolder = () => {
    try {
      process.kill(-holder.pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  t.after(stopHolder)
  await new Promise(resolve => holder.on('spawn', resolve))
  await waitForLease(leasePath, true)
  await assert.rejects(
    rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd: join(tmp, 'p4') }),
    error => error.code === 'ERR_LOCKED',
  )
  stopHolder()
  await waitForLease(leasePath, false)

  // Once the lease is gone the same call succeeds.
  const moved = await rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd: join(tmp, 'p4') })
  assert.equal(moved.currentGeneration, 'session.v4.jsonl.zstd')
  assert.equal(existsSync(logDir), false)
})

/* --------------------------------------------------------------- file moves */

test('applyFileMoves and undoFileMoves round-trip moves, copies, conflicts and directories', async (t) => {
  const tmp = tempRoot(t)
  const source = join(tmp, 'source')
  const target = join(tmp, 'target')
  await mkdir(join(source, 'nested'), { recursive: true })
  await mkdir(target, { recursive: true })
  await writeFile(join(source, 'moved.txt'), 'moved-content')
  await writeFile(join(source, 'copied.txt'), 'copied-content')
  await writeFile(join(source, 'clash.txt'), 'clash-content')
  await writeFile(join(source, 'nested', 'deep.txt'), 'deep-content')
  await writeFile(join(target, 'clash.txt'), 'pre-existing')

  const records = await applyFileMoves({
    files: [
      { from: join(source, 'moved.txt'), to: join(target, 'moved.txt'), action: 'move' },
      { from: join(source, 'copied.txt'), to: join(target, 'copied.txt'), action: 'copy' },
      { from: join(source, 'clash.txt'), to: join(target, 'clash.txt'), action: 'move' },
      { from: join(source, 'nested'), to: join(target, 'nested'), action: 'move' },
    ],
  })

  assert.equal(records.length, 4)
  assert.deepEqual(records.map(record => record.action), ['moved', 'copied', 'moved', 'moved'])
  // move: source gone, destination present
  assert.equal(existsSync(join(source, 'moved.txt')), false)
  assert.equal(readFileSync(join(target, 'moved.txt'), 'utf8'), 'moved-content')
  // copy: both kept
  assert.equal(readFileSync(join(source, 'copied.txt'), 'utf8'), 'copied-content')
  assert.equal(readFileSync(join(target, 'copied.txt'), 'utf8'), 'copied-content')
  // conflict: never overwrite, suffix the leaf
  assert.equal(records[2].to, join(target, 'clash-2.txt'))
  assert.equal(readFileSync(join(target, 'clash.txt'), 'utf8'), 'pre-existing')
  assert.equal(readFileSync(join(target, 'clash-2.txt'), 'utf8'), 'clash-content')
  // directory: whole subtree relocated
  assert.equal(existsSync(join(source, 'nested')), false)
  assert.equal(readFileSync(join(target, 'nested', 'deep.txt'), 'utf8'), 'deep-content')

  await undoFileMoves({ records })

  assert.equal(readFileSync(join(source, 'moved.txt'), 'utf8'), 'moved-content')
  assert.equal(existsSync(join(target, 'moved.txt')), false)
  assert.equal(existsSync(join(target, 'copied.txt')), false, 'undo removes the copy')
  assert.equal(readFileSync(join(source, 'copied.txt'), 'utf8'), 'copied-content')
  assert.equal(existsSync(join(target, 'clash-2.txt')), false)
  assert.equal(readFileSync(join(source, 'clash.txt'), 'utf8'), 'clash-content')
  assert.equal(readFileSync(join(target, 'clash.txt'), 'utf8'), 'pre-existing')
  assert.equal(readFileSync(join(source, 'nested', 'deep.txt'), 'utf8'), 'deep-content')
  assert.equal(existsSync(join(target, 'nested')), false)
})

test('applyFileMoves resolves directory name conflicts with a -2 suffix', async (t) => {
  const tmp = tempRoot(t)
  const source = join(tmp, 'tree')
  const target = join(tmp, 'target')
  await mkdir(join(source, 'sub'), { recursive: true })
  await mkdir(join(target, 'sub'), { recursive: true })
  await writeFile(join(source, 'sub', 'file.txt'), 'payload')
  await writeFile(join(target, 'sub', 'existing.txt'), 'keep')

  const [record] = await applyFileMoves({ files: [{ from: join(source, 'sub'), to: join(target, 'sub'), action: 'move' }] })
  assert.equal(record.to, join(target, 'sub-2'))
  assert.equal(record.action, 'moved')
  assert.equal(readFileSync(join(target, 'sub', 'existing.txt'), 'utf8'), 'keep')
  assert.equal(readFileSync(join(target, 'sub-2', 'file.txt'), 'utf8'), 'payload')
  assert.equal(existsSync(join(source, 'sub')), false)
})

/* -------------------------------------------------------------- attribution */

test('attributeSessionFiles reports only real files the session wrote', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const project = join(tmp, 'project')
  const sessionId = 'session-attr'
  await mkdir(join(project, 'sub'), { recursive: true })
  await writeFile(join(project, 'written.txt'), 'a')
  await writeFile(join(project, 'sub', 'relative.txt'), 'b')
  await writeFile(join(project, 'read-only.txt'), 'c')
  await writeFile(join(project, 'unrelated.txt'), 'd')
  await writeFile(join(project, 'created.txt'), 'f')
  const logDir = sessionLogDir(root, project, sessionId)
  await writeSessionLog(logDir, {
    header: { type: 'session', version: 4, id: sessionId, createdAt: 1, cwd: project, isSeeded: false, delegationDepth: 0 },
    batches: [[
      toolCall(0, 'write', { file_path: join(project, 'written.txt'), content: 'a' }),
      toolCall(1, 'write', { file_path: 'sub/relative.txt', content: 'b' }),
      toolCall(2, 'read', { file_path: join(project, 'read-only.txt') }),
      toolCall(3, 'write', { file_path: join(project, 'missing.txt'), content: '' }),
      toolCall(4, 'write', { file_path: '/etc/hostname', content: '' }),
      toolCall(5, 'write', { file_path: join(logDir, 'session.v4.jsonl.zstd'), content: '' }),
      toolCall(6, 'write', { file_path: join(project, 'written.txt'), content: 'a' }),
    ], [
      ptcDispatch(7, 'write', { file_path: join(project, 'sub', 'relative.txt'), content: 'b' }),
      ptcDispatch(8, 'edit', { file_path: join(project, 'unrelated.txt'), old_string: 'd', new_string: 'e' }),
      ptcDispatch(9, 'str_replace_editor', { command: 'view', path: join(project, 'written.txt') }),
      ptcDispatch(10, 'str_replace_editor', { command: 'create', path: join(project, 'created.txt') }),
    ]],
  })

  const files = await attributeSessionFiles({ root, sessionId, cwd: project })
  assert.deepEqual(files, [
    join(project, 'created.txt'),
    join(project, 'sub', 'relative.txt'),
    join(project, 'unrelated.txt'),
    join(project, 'written.txt'),
  ].sort())
  assert.equal(files.includes(join(project, 'read-only.txt')), false, 'reads are not ownership')
  assert.equal(files.some(file => file.startsWith(logDir)), false, 'the log directory is never attributed')
  for (const file of files) assert.ok(statSync(file).isFile())

  // A session with no log directory owns nothing.
  assert.deepEqual(await attributeSessionFiles({ root, sessionId: 'ghost', cwd: project }), [])
})

test('attributeSessionFiles stays inside the project and off the log dir on a real log', async (t) => {
  const logs = realSessionLogs()
  if (logs.length === 0) {
    t.skip('no real DSH session logs on this machine; real-format case skipped')
    return
  }
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const staged = join(tmp, 'staged')
  await cp(logs[0].dir, staged, { recursive: true })
  const header = await readSessionLogHeader(staged)
  if (typeof header.header.cwd !== 'string') return
  const logDir = sessionLogDir(root, header.header.cwd, header.header.id)
  await mkdir(dirname(logDir), { recursive: true })
  await cp(staged, logDir, { recursive: true })

  const files = await attributeSessionFiles({ root, sessionId: header.header.id, cwd: header.header.cwd })
  for (const file of files) {
    assert.ok(file.startsWith(header.header.cwd + '/'), 'attributed path must live in the project: ' + file)
    assert.equal(file.startsWith(join(root, encodeSegment(header.header.cwd))), false)
    assert.ok(statSync(file).isFile())
  }
  t.diagnostic('real log attribution: ' + files.length + ' file(s)')
})

/* ------------------------------------------------------------------- planner */

test('planRelocation plans moves and copies and blocks unusable sessions', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const fromProject = join(tmp, 'project-a')
  const targetProject = join(tmp, 'project-b')
  await mkdir(fromProject, { recursive: true })
  await mkdir(targetProject, { recursive: true })
  await writeFile(join(fromProject, 'written.txt'), 'a')
  await writeFile(join(fromProject, 'shared.txt'), 'b')

  const header = sessionId => ({ type: 'session', version: 4, id: sessionId, createdAt: 1, cwd: fromProject, isSeeded: false, delegationDepth: 0 })
  await writeSessionLog(sessionLogDir(root, fromProject, 's-ok'), {
    header: header('s-ok'),
    batches: [[
      toolCall(0, 'write', { file_path: join(fromProject, 'written.txt'), content: 'a' }),
      toolCall(1, 'write', { file_path: join(fromProject, 'shared.txt'), content: 'b' }),
    ]],
  })
  await writeSessionLog(sessionLogDir(root, fromProject, 'sib-1'), {
    header: header('sib-1'),
    batches: [[toolCall(0, 'write', { file_path: join(fromProject, 'shared.txt'), content: 'b' })]],
  })
  await writeSessionLog(sessionLogDir(root, targetProject, 's-equal'), {
    header: { ...header('s-equal'), cwd: targetProject },
    batches: [[]],
  })

  const sessions = [
    { sessionId: 's-live', cwd: fromProject, live: true },
    { sessionId: 's-missing', cwd: fromProject, missing: true },
    { sessionId: 's-nocwd' },
    { sessionId: 's-nolog', cwd: fromProject },
    { sessionId: 's-equal', cwd: targetProject },
    { sessionId: 's-ok', cwd: fromProject, fromWorkspaceId: 'ws-old' },
  ]
  const plan = await planRelocation({ root, sessions, target: { path: targetProject, workspaceId: 'ws-new', title: 'Project B' } })

  assert.equal(plan.targetPath, targetProject)
  assert.equal(plan.targetWorkspaceId, 'ws-new')
  assert.equal(plan.targetTitle, 'Project B')
  assert.deepEqual(plan.blockers.map(blocker => [blocker.sessionId, blocker.code]), [
    ['s-live', 'session-live'],
    ['s-missing', 'no-log'],
    ['s-nocwd', 'missing-cwd'],
    ['s-nolog', 'no-log'],
    ['s-equal', 'cwd-equals-target'],
  ])
  assert.equal(plan.sessions.length, 1)
  assert.equal(plan.totals.sessions, 1)
  assert.equal(plan.sessions[0].sessionId, 's-ok')
  assert.equal(plan.sessions[0].fromCwd, fromProject)
  assert.equal(plan.sessions[0].fromWorkspaceId, 'ws-old')
  assert.equal(plan.sessions[0].sessionDir, join(targetProject, slugFor(undefined, 's-ok')))
  assert.equal(plan.sessions[0].logFrom, sessionLogDir(root, fromProject, 's-ok'))
  assert.equal(plan.sessions[0].logTo, sessionLogDir(root, targetProject, 's-ok'))

  const byName = name => plan.sessions[0].files.find(file => basename(file.from) === name)
  assert.equal(byName('written.txt').action, 'move')
  assert.deepEqual(byName('written.txt').sharedWith, [])
  assert.equal(byName('written.txt').to, join(plan.sessions[0].sessionDir, 'written.txt'))
  assert.equal(byName('shared.txt').action, 'copy')
  assert.deepEqual(byName('shared.txt').sharedWith, ['sib-1'])
  assert.equal(plan.totals.move, 1)
  assert.equal(plan.totals.copy, 1)

  // the dry run touches nothing
  assert.equal(existsSync(join(targetProject, slugFor(undefined, 's-ok'))), false)
  assert.equal(existsSync(sessionLogDir(root, targetProject, 's-ok')), false)

  // the caller-cached sibling list is used when supplied
  const cached = await planRelocation({
    root,
    sessions: [{ sessionId: 's-ok', cwd: fromProject }],
    target: { path: targetProject },
    readOtherSessionFiles: async () => ['sib-1'],
  })
  assert.deepEqual(cached.sessions[0].files.find(file => basename(file.from) === 'shared.txt').sharedWith, ['sib-1'])
  assert.equal(cached.sessions[0].files.find(file => basename(file.from) === 'written.txt').action, 'move')

  // The host passes already-attributed sibling *paths*; those still force a copy.
  const byPath = await planRelocation({
    root,
    sessions: [{ sessionId: 's-ok', cwd: fromProject }],
    target: { path: targetProject },
    readOtherSessionFiles: async () => [join(fromProject, 'shared.txt')],
  })
  assert.equal(byPath.sessions[0].files.find(file => basename(file.from) === 'shared.txt').action, 'copy')
  assert.equal(byPath.sessions[0].files.find(file => basename(file.from) === 'written.txt').action, 'move')
})

test('planRelocation de-conflicts session directories against existing ones', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const fromProject = join(tmp, 'project-a')
  const targetProject = join(tmp, 'project-b')
  const slug = slugFor(undefined, 's-dup')
  await mkdir(join(targetProject, slug), { recursive: true })
  await writeSessionLog(sessionLogDir(root, fromProject, 's-dup'), {
    header: { type: 'session', version: 4, id: 's-dup', createdAt: 1, cwd: fromProject, isSeeded: false, delegationDepth: 0 },
    batches: [[]],
  })
  const plan = await planRelocation({
    root,
    sessions: [{ sessionId: 's-dup', cwd: fromProject }],
    target: { path: targetProject },
  })
  assert.equal(plan.sessions[0].sessionDir, join(targetProject, slug + '-2'))
})

/* -------------------------------------------------------- plan -> apply -> undo */

test('a planned relocation applies and undoes end to end', async (t) => {
  const tmp = tempRoot(t)
  const root = join(tmp, 'sessions')
  const fromProject = join(tmp, 'project-a')
  const targetProject = join(tmp, 'project-b')
  await mkdir(fromProject, { recursive: true })
  await mkdir(targetProject, { recursive: true })
  await writeFile(join(fromProject, 'only.txt'), 'only')
  await writeSessionLog(sessionLogDir(root, fromProject, 's-e2e'), {
    header: { type: 'session', version: 4, id: 's-e2e', createdAt: 1, cwd: fromProject, isSeeded: false, delegationDepth: 0 },
    batches: [[toolCall(0, 'write', { file_path: join(fromProject, 'only.txt'), content: 'only' })]],
  })
  const plan = await planRelocation({ root, sessions: [{ sessionId: 's-e2e', cwd: fromProject }], target: { path: targetProject } })
  assert.equal(plan.sessions[0].files.length, 1)

  const records = await applyFileMoves({ files: plan.sessions[0].files })
  assert.equal(existsSync(join(fromProject, 'only.txt')), false)
  assert.equal(readFileSync(records[0].to, 'utf8'), 'only')
  const moved = await rewriteSessionLogCwd({ root, sessionId: 's-e2e', fromCwd: fromProject, toCwd: targetProject })
  assert.ok(existsSync(join(moved.toDir, moved.currentGeneration)))

  await undoFileMoves({ records })
  assert.equal(readFileSync(join(fromProject, 'only.txt'), 'utf8'), 'only')
  assert.equal(existsSync(records[0].to), false)
})
