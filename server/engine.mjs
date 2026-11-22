/**
 * Relocation engine for dsh-session-projects: the filesystem and session-log
 * half of "move a session into a project".
 *
 * Plain Node ESM with node: builtins only (the plugin cannot resolve
 * @deepseek-ai/*). Every export is the contract in docs/contract.md
 * ("Engine module"); nothing here performs HTTP, registry or journal work.
 *
 * Crash order for every mutation: make the destination durable first (temp file
 * + rename, exclusive create, fsynced directory), verify it, and only then
 * remove the source. A relocate that dies half way leaves the source log intact.
 */

import {
  copyFile, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, stat, symlink,
} from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'

import { compressFrame, decompressFrame, scanZstdFrames } from './engine/zstd-frames.mjs'
import { isLeaseHeld } from './engine/lease-probe.mjs'

/** Base name of the kernel write-lease file DSH keeps beside a session log. */
const LEASE_FILENAME = 'session.lock'

/** Canonical committed generation file names DSH admits (see dsh-session-format/filename.ts). */
const GENERATION_NAME = /^session(?:\.v([1-9][0-9]*))?\.jsonl(\.zstd)?$/

/** File-tool argument keys whose presence means the tool wrote (or may write) that path. */
const MODIFY_TOOL_KEYS = new Map([
  ['write', ['file_path', 'path']],
  ['edit', ['file_path', 'path']],
  ['multi_edit', ['file_path']],
  ['notebook_edit', ['notebook_path', 'file_path']],
  ['create_file', ['path', 'file_path']],
])

/** Failure codes the contract fixes for the engine. */
export const ENGINE_ERROR_CODES = Object.freeze([
  'ERR_NO_LOG', 'ERR_BAD_LOG', 'ERR_LOCKED', 'ERR_CWD_MISMATCH', 'ERR_TARGET_INSIDE_SOURCE', 'ERR_IO',
])

/** Error carrying one of the contract's failure codes. */
export class EngineError extends Error {
  /**
   * @param {string} code one of ENGINE_ERROR_CODES
   * @param {string} message human-readable detail
   * @param {{ cause?: unknown }} [options] optional underlying failure
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'EngineError'
    this.code = code
  }
}

function requireString(value, name) {
  if (typeof value !== 'string' || value === '') throw new TypeError(name + ' must be a non-empty string')
}

function asEngineError(error, code, message) {
  if (error instanceof EngineError) return error
  if (error instanceof TypeError) return error
  return new EngineError(code, message + ': ' + (error instanceof Error ? error.message : String(error)), { cause: error })
}

/* ------------------------------------------------------------------ paths */

function isSafeUnit(ch) {
  return ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)
}

function escapeUnit(code) {
  return '~' + code.toString(16).toUpperCase().padStart(4, '0')
}

/**
 * Encode a project path into its DSH session-root directory key.
 * Mirrors dsh-session-persistence-jsonl's projectKey: separators become a single
 * '-', unsafe code units use the ~XXXX escape, the readable part is bounded, and
 * the result is wrapped in '--'.
 * @param {string} raw absolute project directory
 * @returns {string} single filesystem-safe directory name
 */
export function encodeSegment(raw) {
  if (typeof raw !== 'string') throw new TypeError('cwd must be a string')
  if (raw.length === 0) throw new TypeError('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (isSafeUnit(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += escapeUnit(code)
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return '--' + slug.slice(0, 251) + '--'
}

/**
 * Encode a session id into one safe path segment (DSH's own encodeSegment).
 * @param {string} raw unvalidated session id
 * @returns {string} escaped single path segment
 */
export function encodeSessionIdSegment(raw) {
  if (typeof raw !== 'string') throw new TypeError('sessionId must be a string')
  if (raw.length === 0) throw new TypeError('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    out += isSafeUnit(ch) ? ch : escapeUnit(code)
  }
  return out
}

/**
 * Invert {@link encodeSessionIdSegment} for one directory entry.
 * @param {string} name one directory entry name
 * @returns {string|undefined} the session id, or undefined when the name is not this encoding
 */
export function decodeSessionIdSegment(name) {
  if (typeof name !== 'string' || name === '') return undefined
  let out = ''
  for (let i = 0; i < name.length; i++) {
    const ch = name[i]
    if (ch !== '~') {
      out += ch
      continue
    }
    const hex = name.slice(i + 1, i + 5)
    if (!/^[0-9A-F]{4}$/.test(hex)) return undefined
    out += String.fromCharCode(parseInt(hex, 16))
    i += 4
  }
  return encodeSessionIdSegment(out) === name ? out : undefined
}

/**
 * The session directory DSH assigns to one session at one cwd.
 * @param {string} root DSH session root
 * @param {string|undefined} cwd session project directory (undefined -> _no-cwd)
 * @param {string} sessionId session id
 * @returns {string} <root>/<enc(cwd)>/<sessionId>
 */
export function sessionLogDir(root, cwd, sessionId) {
  requireString(root, 'root')
  requireString(sessionId, 'sessionId')
  const id = encodeSessionIdSegment(sessionId)
  if (typeof cwd !== 'string' || cwd === '') return join(root, '_no-cwd', id)
  return join(root, encodeSegment(cwd), id)
}

function shortIdOf(sessionId) {
  const safe = typeof sessionId === 'string' ? sessionId.replace(/[^A-Za-z0-9]/g, '') : ''
  if (safe.length > 0) return safe.slice(0, 8).toLowerCase()
  return createHash('sha1').update(String(sessionId ?? '')).digest('hex').slice(0, 8)
}

/**
 * A filesystem-safe, non-empty directory name for one session inside its project.
 * @param {string|undefined} title session title
 * @param {string} sessionId session id
 * @returns {string} at most 64 characters, no separators, never '.' or '..'
 */
export function slugFor(title, sessionId) {
  const raw = typeof title === 'string' ? title.normalize('NFC') : ''
  let base = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/[^\p{L}\p{N}_\- ]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  const suffix = shortIdOf(sessionId)
  const room = Math.max(1, 64 - suffix.length - 1)
  const units = Array.from(base)
  if (units.length > room) base = units.slice(0, room).join('').replace(/-+$/, '')
  if (base.length === 0) base = 'session'
  let slug = base + '-' + suffix
  if (slug.length > 64) slug = Array.from(slug).slice(0, 64).join('')
  return slug
}

/* ------------------------------------------------------------- generations */

function parseGenerationName(name) {
  const match = GENERATION_NAME.exec(name)
  if (match === null) return undefined
  const version = match[1] === undefined ? 0 : Number(match[1])
  if (!Number.isSafeInteger(version)) return undefined
  return { version, compressed: Boolean(match[2]) }
}

async function listGenerations(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return []
    throw asEngineError(error, 'ERR_IO', 'cannot list ' + dir)
  }
  const found = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const parsed = parseGenerationName(entry.name)
    if (parsed === undefined) continue
    found.push({ name: entry.name, path: join(dir, entry.name), ...parsed })
  }
  // Newest generation first; for one version the compressed artifact is canonical.
  found.sort((a, b) => b.version - a.version || Number(b.compressed) - Number(a.compressed))
  return found
}

async function currentGeneration(dir) {
  const generations = await listGenerations(dir)
  return generations[0]
}

function splitRows(text) {
  if (text === '') return []
  const parts = text.split('\n')
  parts.pop() // the trailing empty string, or a torn final row without a newline
  return parts.filter(row => row.length > 0)
}

async function decodeGeneration(bytes, compressed) {
  if (compressed) {
    let scan
    try {
      scan = scanZstdFrames(bytes)
    } catch (error) {
      throw asEngineError(error, 'ERR_BAD_LOG', 'corrupt session log')
    }
    if (scan.tornStart !== undefined) {
      throw new EngineError('ERR_BAD_LOG', 'corrupt session log: truncated Zstandard frame at byte ' + scan.tornStart)
    }
    if (scan.frames.length === 0) throw new EngineError('ERR_BAD_LOG', 'corrupt session log: no Zstandard frames')
    let first
    try {
      first = decompressFrame(bytes.subarray(scan.frames[0].start, scan.frames[0].end))
    } catch (error) {
      throw asEngineError(error, 'ERR_BAD_LOG', 'corrupt session log: header frame does not decompress')
    }
    if (first.length === 0 || first.indexOf(0x0a) !== first.length - 1) {
      throw new EngineError('ERR_BAD_LOG', 'corrupt Zstandard session log: first frame is not exactly one header line')
    }
    const plain = []
    for (const frame of scan.frames.slice(1)) {
      try {
        plain.push(decompressFrame(bytes.subarray(frame.start, frame.end)))
      } catch (error) {
        throw asEngineError(error, 'ERR_BAD_LOG', 'corrupt session log: event frame does not decompress')
      }
    }
    const rows = splitRows(Buffer.concat(plain).toString('utf8'))
    return {
      headerText: first.subarray(0, first.length - 1).toString('utf8'),
      rows,
      eventCount: rows.length,
      restOffset: scan.frames[0].end,
      frameCount: scan.frames.length,
    }
  }

  const newline = bytes.indexOf(0x0a)
  if (newline === -1) throw new EngineError('ERR_BAD_LOG', 'empty or header-less session log')
  const rows = splitRows(bytes.subarray(newline + 1).toString('utf8'))
  return {
    headerText: bytes.subarray(0, newline).toString('utf8'),
    rows,
    eventCount: rows.length,
    restOffset: newline + 1,
    frameCount: 0,
  }
}

function parseHeader(headerText) {
  let parsed
  try {
    parsed = JSON.parse(headerText)
  } catch (error) {
    throw asEngineError(error, 'ERR_BAD_LOG', 'corrupt session log: header line is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new EngineError('ERR_BAD_LOG', 'corrupt session log: first line is not a JSON object')
  }
  if (parsed.type !== 'session' || typeof parsed.id !== 'string') {
    throw new EngineError('ERR_BAD_LOG', 'corrupt session log: first line is not a session header')
  }
  return parsed
}

/* ------------------------------------------------------------- log reading */

/**
 * Read the header of a session's current log generation.
 * @param {string} logDir one session log directory
 * @returns {Promise<{ header: object, generationFile: string, compressed: boolean, eventCount: number, bytes: number }>}
 */
export async function readSessionLogHeader(logDir) {
  requireString(logDir, 'logDir')
  const generation = await currentGeneration(logDir)
  if (generation === undefined) throw new EngineError('ERR_NO_LOG', 'no session log generation in ' + logDir)
  const bytes = await readFile(generation.path)
  const decoded = await decodeGeneration(bytes, generation.compressed)
  return {
    header: parseHeader(decoded.headerText),
    generationFile: generation.name,
    compressed: generation.compressed,
    eventCount: decoded.eventCount,
    bytes: bytes.length,
  }
}

/* ---------------------------------------------------------------- encoding */

function isSameOrInside(child, parent) {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function normalizeCwd(value) {
  if (typeof value !== 'string' || value === '') return undefined
  try {
    return resolve(value)
  } catch {
    return undefined
  }
}

async function pathExists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error !== null && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false
    throw error
  }
}

async function syncDirectory(path) {
  if (process.platform === 'win32') return
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function syncFile(path) {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function writeAll(handle, bytes) {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset)
    offset += bytesWritten
  }
}

/**
 * Replace only the header's cwd value, keeping every other header byte.
 * @param {string} headerText the header record as stored
 * @param {object} header its parsed form
 * @param {string} toCwd the cwd to store
 * @returns {string} the rewritten header record text (without the newline)
 */
function mutateHeaderCwd(headerText, header, toCwd) {
  const pattern = /("cwd"\s*:\s*)("(?:[^"\\]|\\.)*")/
  const match = pattern.exec(headerText)
  if (match === null) throw new EngineError('ERR_BAD_LOG', 'session header has no parsable cwd field')
  const next = headerText.slice(0, match.index) + match[1] + JSON.stringify(toCwd)
    + headerText.slice(match.index + match[0].length)
  let parsed
  try {
    parsed = JSON.parse(next)
  } catch (error) {
    throw asEngineError(error, 'ERR_BAD_LOG', 'session header rewrite produced invalid JSON')
  }
  if (parsed.cwd !== toCwd) throw new EngineError('ERR_BAD_LOG', 'session header cwd rewrite did not apply')
  const before = { ...header }
  const after = { ...parsed }
  delete before.cwd
  delete after.cwd
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new EngineError('ERR_BAD_LOG', 'session header rewrite touched more than cwd')
  }
  return next
}

/* --------------------------------------------------------------- relocation */

/**
 * Move one session log directory to another project's encoded directory and
 * rewrite the stored header cwd. The events are copied byte-for-byte; only
 * frame 0 (the header) is re-encoded.
 * @param {object} options
 * @param {string} options.root DSH session root
 * @param {string} options.sessionId session to move
 * @param {string} options.fromCwd cwd the log's header must currently record
 * @param {string} options.toCwd target project directory
 * @returns {Promise<{ fromDir: string, toDir: string, currentGeneration: string }>}
 */
export async function rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd } = {}) {
  requireString(root, 'root')
  requireString(sessionId, 'sessionId')
  requireString(toCwd, 'toCwd')
  if (typeof fromCwd !== 'string' || fromCwd === '') {
    throw new EngineError('ERR_CWD_MISMATCH', 'fromCwd is required to relocate a session log')
  }
  if (!isAbsolute(toCwd)) throw new EngineError('ERR_IO', 'toCwd must be an absolute path')

  const sourceCwd = normalizeCwd(fromCwd)
  const targetCwd = normalizeCwd(toCwd)
  const fromDir = sessionLogDir(root, sourceCwd, sessionId)
  const toDir = sessionLogDir(root, targetCwd, sessionId)

  if (isSameOrInside(targetCwd, sourceCwd)) {
    throw new EngineError('ERR_TARGET_INSIDE_SOURCE', 'target project ' + targetCwd + ' lies inside the source project ' + sourceCwd)
  }
  if (isSameOrInside(toDir, fromDir)) {
    throw new EngineError('ERR_TARGET_INSIDE_SOURCE', 'target log directory ' + toDir + ' lies inside the source log directory ' + fromDir)
  }

  let sourceStat
  try {
    sourceStat = await stat(fromDir)
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      throw new EngineError('ERR_NO_LOG', 'no session log directory at ' + fromDir)
    }
    throw asEngineError(error, 'ERR_IO', 'cannot read ' + fromDir)
  }
  if (!sourceStat.isDirectory()) throw new EngineError('ERR_NO_LOG', fromDir + ' is not a session log directory')

  const generation = await currentGeneration(fromDir)
  if (generation === undefined) throw new EngineError('ERR_NO_LOG', 'no session log generation in ' + fromDir)

  if (isLeaseHeld(join(fromDir, LEASE_FILENAME))) {
    throw new EngineError('ERR_LOCKED', 'session ' + sessionId + ' is write-locked by a live process')
  }

  const source = await readFile(generation.path)
  const decoded = await decodeGeneration(source, generation.compressed)
  const header = parseHeader(decoded.headerText)
  const recordedCwd = normalizeCwd(header.cwd)
  if (recordedCwd !== sourceCwd) {
    throw new EngineError('ERR_CWD_MISMATCH', 'session log records cwd ' + JSON.stringify(header.cwd)
      + ', expected ' + JSON.stringify(sourceCwd))
  }

  const headerRecord = Buffer.from(mutateHeaderCwd(decoded.headerText, header, targetCwd) + '\n')
  const rest = source.subarray(decoded.restOffset)
  const firstFrame = generation.compressed ? compressFrame(headerRecord) : headerRecord

  await mkdir(toDir, { recursive: true, mode: 0o700 })
  const destinationPath = join(toDir, generation.name)
  if (await pathExists(destinationPath)) {
    throw new EngineError('ERR_IO', 'destination session log already exists: ' + destinationPath)
  }

  const temporary = join(toDir, 'session.' + randomUUID() + '.tmp')
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await writeAll(handle, firstFrame)
      await writeAll(handle, rest)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, destinationPath)
    await syncDirectory(toDir)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw asEngineError(error, 'ERR_IO', 'cannot publish ' + destinationPath)
  }

  try {
    await verifyRewrite(destinationPath, generation.compressed, targetCwd, rest, decoded)
    for (const entry of await readdir(fromDir, { withFileTypes: true })) {
      if (entry.name === generation.name || entry.name === LEASE_FILENAME) continue
      const from = join(fromDir, entry.name)
      const to = join(toDir, entry.name)
      if (await pathExists(to)) throw new EngineError('ERR_IO', 'destination already holds ' + entry.name)
      await copyTree(from, to)
    }
  } catch (error) {
    await rm(destinationPath, { force: true }).catch(() => {})
    throw asEngineError(error, 'ERR_IO', 'cannot verify ' + destinationPath)
  }

  await rm(fromDir, { recursive: true, force: true })
  return { fromDir, toDir, currentGeneration: generation.name }
}

async function verifyRewrite(destinationPath, compressed, expectedCwd, sourceRest, sourceDecoded) {
  const bytes = await readFile(destinationPath)
  const decoded = await decodeGeneration(bytes, compressed)
  const header = parseHeader(decoded.headerText)
  if (normalizeCwd(header.cwd) !== expectedCwd) {
    throw new EngineError('ERR_IO', 'rewritten header cwd is ' + JSON.stringify(header.cwd))
  }
  if (decoded.eventCount !== sourceDecoded.eventCount) {
    throw new EngineError('ERR_IO', 'event count changed from ' + sourceDecoded.eventCount + ' to ' + decoded.eventCount)
  }
  const rest = bytes.subarray(decoded.restOffset)
  if (Buffer.compare(rest, sourceRest) !== 0) {
    throw new EngineError('ERR_IO', 'event bytes changed during the rewrite')
  }
}

/**
 * Copy one path (recursively), never overwriting an existing destination.
 * @param {string} from source path
 * @param {string} to destination path
 * @returns {Promise<void>}
 */
async function copyTree(from, to) {
  const info = await lstat(from)
  if (info.isSymbolicLink()) {
    const link = await readlink(from)
    await symlink(link, to)
    return
  }
  if (info.isDirectory()) {
    await mkdir(to, { recursive: true, mode: 0o700 })
    for (const entry of await readdir(from, { withFileTypes: true })) {
      await copyTree(join(from, entry.name), join(to, entry.name))
    }
    await syncDirectory(to)
    return
  }
  await copyFile(from, to, fsConstants.COPYFILE_EXCL)
  await syncFile(to)
}

/* ------------------------------------------------------------- attribution */

async function resolveSessionLogDir(root, sessionId, cwd) {
  if (typeof cwd === 'string' && cwd !== '') {
    const candidate = sessionLogDir(root, cwd, sessionId)
    if (await pathExists(candidate)) return candidate
  }
  const encodedId = encodeSessionIdSegment(sessionId)
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const candidate = join(root, project.name, encodedId)
    if (await pathExists(candidate)) return candidate
  }
  return undefined
}

/**
 * Session ids that own a log directory under <root>/<enc(cwd)>/.
 * @param {string} root DSH session root
 * @param {string} cwd project directory
 * @returns {Promise<string[]>} sorted session ids
 */
export async function listSessionIdsAt(root, cwd) {
  requireString(root, 'root')
  requireString(cwd, 'cwd')
  const projectDir = join(root, encodeSegment(cwd))
  let entries
  try {
    entries = await readdir(projectDir, { withFileTypes: true })
  } catch (error) {
    if (error !== null && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return []
    throw asEngineError(error, 'ERR_IO', 'cannot list ' + projectDir)
  }
  const ids = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const sessionId = decodeSessionIdSegment(entry.name)
    if (sessionId === undefined) continue
    const generations = await listGenerations(join(projectDir, entry.name))
    if (generations.length === 0) continue
    ids.push(sessionId)
  }
  return ids.sort()
}

function toolArguments(raw) {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (typeof raw === 'object' && raw !== null) return raw
  return undefined
}

function modifiedPathsOf(event) {
  if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch') return []
  const data = event.data
  if (typeof data !== 'object' || data === null) return []
  if (data.isError === true) return []
  const name = data.name
  if (typeof name !== 'string') return []
  const args = toolArguments(data.arguments)
  if (typeof args !== 'object' || args === null) return []
  if (name === 'str_replace_editor') {
    if (args.command === 'view') return []
    return typeof args.path === 'string' ? [args.path] : []
  }
  const keys = MODIFY_TOOL_KEYS.get(name)
  if (keys === undefined) return []
  const paths = []
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value !== '') paths.push(value)
  }
  return paths
}

/**
 * Files this session wrote, derived from its own log and still present on disk.
 * Only file-writing tool calls count (write/edit/notebook_edit/create_file and a
 * non-view str_replace_editor): reads name files the session does not own, and
 * shell commands are opaque. Paths are resolved against the session's effective
 * cwd, must stay inside the project, must exist as regular files, and never
 * include the session's own log directory.
 * @param {object} options
 * @param {string} options.root DSH session root
 * @param {string} options.sessionId session id
 * @param {string} [options.cwd] project directory (defaults to the header cwd)
 * @returns {Promise<string[]>} sorted absolute file paths
 */
export async function attributeSessionFiles({ root, sessionId, cwd } = {}) {
  requireString(root, 'root')
  requireString(sessionId, 'sessionId')
  const logDir = await resolveSessionLogDir(root, sessionId, cwd)
  if (logDir === undefined) return []
  const generation = await currentGeneration(logDir)
  if (generation === undefined) return []

  const bytes = await readFile(generation.path)
  const decoded = await decodeGeneration(bytes, generation.compressed)
  const header = parseHeader(decoded.headerText)
  const baseCwd = normalizeCwd(cwd) ?? normalizeCwd(header.cwd)
  if (baseCwd === undefined) return []

  const found = new Set()
  let effectiveCwd = baseCwd
  for (const row of decoded.rows) {
    let event
    try {
      event = JSON.parse(row)
    } catch {
      continue
    }
    if (typeof event !== 'object' || event === null) continue
    if (event.type === 'working-directory/change') {
      const next = normalizeCwd(event.data?.cwd)
      effectiveCwd = next !== undefined && isSameOrInside(next, baseCwd) ? next : baseCwd
      continue
    }
    for (const raw of modifiedPathsOf(event)) {
      const candidate = resolve(effectiveCwd, raw)
      if (!isSameOrInside(candidate, baseCwd) || candidate === baseCwd) continue
      if (isSameOrInside(candidate, logDir) || isSameOrInside(candidate, root)) continue
      const info = await lstat(candidate).catch(() => undefined)
      if (info === undefined || !info.isFile()) continue
      found.add(candidate)
    }
  }
  return [...found].sort()
}

/* ------------------------------------------------------------ destination */

function suffixed(path, index, isDirectory) {
  const leaf = basename(path)
  const extension = isDirectory ? '' : extname(leaf)
  if (extension === '' || extension === leaf) return join(dirname(path), leaf + '-' + index)
  return join(dirname(path), leaf.slice(0, leaf.length - extension.length) + '-' + index + extension)
}

/**
 * Pick a free destination for a planned path, never overwriting anything.
 * @param {string} path wanted destination
 * @param {Set<string>} taken destinations already claimed in this batch
 * @param {boolean} isDirectory whether the path names a directory
 * @returns {Promise<string>} the claimed destination (registered in taken)
 */
async function resolveFreePath(path, taken, isDirectory) {
  let candidate = path
  for (let index = 2;; index += 1) {
    if (!taken.has(candidate) && !(await pathExists(candidate))) {
      taken.add(candidate)
      return candidate
    }
    candidate = suffixed(path, index, isDirectory)
  }
}

/* ----------------------------------------------------------------- planner */

async function siblingOwnership({ root, cwd, batchIds, readOtherSessionFiles, cache }) {
  if (cache.has(cwd)) return cache.get(cwd)
  const ownership = { bySession: new Map(), direct: new Set() }
  cache.set(cwd, ownership)

  const entries = typeof readOtherSessionFiles === 'function'
    ? await readOtherSessionFiles(cwd)
    : await listSessionIdsAt(root, cwd)
  const sessionIds = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (typeof entry !== 'string' || entry === '') continue
    if (isAbsolute(entry)) {
      if (await pathExists(entry)) ownership.direct.add(resolve(entry))
      else sessionIds.push(entry)
      continue
    }
    sessionIds.push(entry)
  }
  for (const sessionId of sessionIds) {
    if (batchIds.has(sessionId)) continue
    const files = await attributeSessionFiles({ root, sessionId, cwd })
    ownership.bySession.set(sessionId, new Set(files))
  }
  return ownership
}

/**
 * Dry-run plan for moving sessions into a target project. Reads only.
 * @param {object} options
 * @param {string} options.root DSH session root
 * @param {Array<{ sessionId: string, cwd?: string, title?: string, missing?: boolean, live?: boolean, fromWorkspaceId?: string }>} options.sessions
 * @param {{ path: string, workspaceId?: string, title?: string }} options.target
 * @param {(cwd: string) => Promise<string[]>} [options.readOtherSessionFiles] cached sibling session ids for one cwd
 * @returns {Promise<object>} the contract's Plan
 */
export async function planRelocation({ root, sessions, target, readOtherSessionFiles } = {}) {
  requireString(root, 'root')
  if (!Array.isArray(sessions)) throw new TypeError('sessions must be an array')
  const targetPath = normalizeCwd(target?.path)
  if (targetPath === undefined) throw new TypeError('target.path must be a non-empty absolute path')

  const plan = {
    targetPath,
    sessions: [],
    totals: { move: 0, copy: 0, sessions: 0 },
    blockers: [],
  }
  if (typeof target.workspaceId === 'string') plan.targetWorkspaceId = target.workspaceId
  if (typeof target.title === 'string') plan.targetTitle = target.title

  const batchIds = new Set(sessions
    .map(session => (typeof session?.sessionId === 'string' ? session.sessionId : undefined))
    .filter(id => id !== undefined))
  const cache = new Map()
  const takenSessionDirs = new Set()

  for (const session of sessions) {
    const sessionId = session?.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') throw new TypeError('each session needs a sessionId')

    if (session.live === true) {
      plan.blockers.push({ sessionId, code: 'session-live', message: 'session is running; close it before moving' })
      continue
    }
    if (session.missing === true) {
      plan.blockers.push({ sessionId, code: 'no-log', message: 'session does not exist' })
      continue
    }
    const fromCwd = normalizeCwd(session.cwd)
    if (fromCwd === undefined) {
      plan.blockers.push({ sessionId, code: 'missing-cwd', message: 'session has no stored cwd' })
      continue
    }
    const generation = await currentGeneration(sessionLogDir(root, fromCwd, sessionId))
    if (generation === undefined) {
      plan.blockers.push({ sessionId, code: 'no-log', message: 'session log is missing' })
      continue
    }
    if (isSameOrInside(targetPath, fromCwd) && isSameOrInside(fromCwd, targetPath)) {
      plan.blockers.push({ sessionId, code: 'cwd-equals-target', message: 'session already lives in the target project' })
      continue
    }

    const sessionDir = await resolveFreePath(join(targetPath, slugFor(session.title, sessionId)), takenSessionDirs, true)
    const attributed = await attributeSessionFiles({ root, sessionId, cwd: fromCwd })
    const ownership = await siblingOwnership({ root, cwd: fromCwd, batchIds, readOtherSessionFiles, cache })

    const files = []
    const taken = new Set()
    let copies = 0
    for (const from of attributed) {
      const sharedWith = [...ownership.bySession.entries()]
        .filter(([, owned]) => owned.has(from))
        .map(([id]) => id)
        .sort()
      const action = sharedWith.length > 0 || ownership.direct.has(from) ? 'copy' : 'move'
      if (action === 'copy') copies += 1
      const natural = join(sessionDir, relative(fromCwd, from))
      const to = await resolveFreePath(natural, taken, false)
      files.push({ from, to, action, sharedWith, renamed: to !== natural })
    }

    const notes = []
    if (files.length === 0) notes.push('no files attributed to this session')
    if (copies > 0) notes.push(copies + ' file(s) are also owned by another session and will be copied')

    plan.sessions.push({
      sessionId,
      ...(typeof session.title === 'string' ? { title: session.title } : {}),
      fromCwd,
      ...(typeof session.fromWorkspaceId === 'string' ? { fromWorkspaceId: session.fromWorkspaceId } : {}),
      sessionDir,
      logFrom: sessionLogDir(root, fromCwd, sessionId),
      logTo: sessionLogDir(root, targetPath, sessionId),
      files,
      notes,
    })
    plan.totals.move += files.filter(file => file.action === 'move').length
    plan.totals.copy += copies
  }

  plan.totals.sessions = plan.sessions.length
  return plan
}

/* ------------------------------------------------------------- file moves */

/**
 * Execute planned file moves and copies. Never overwrites: a conflicting leaf
 * gains a -2, -3, ... suffix.
 * @param {object} options
 * @param {Array<{ from: string, to: string, action: 'move'|'copy'|'moved'|'copied', sharedWith?: string[] }>} options.files
 * @returns {Promise<Array<{ from: string, to: string, action: 'moved'|'copied', sharedWith?: string[] }>>}
 */
export async function applyFileMoves({ files } = {}) {
  if (!Array.isArray(files)) throw new TypeError('files must be an array')

  const prepared = []
  for (const file of files) {
    if (typeof file?.from !== 'string' || typeof file?.to !== 'string') {
      throw new TypeError('each file needs from and to paths')
    }
    const from = resolve(file.from)
    const to = resolve(file.to)
    if (from === to) throw new EngineError('ERR_IO', 'source and destination are the same path: ' + from)
    let info
    try {
      info = await lstat(from)
    } catch (error) {
      throw asEngineError(error, 'ERR_IO', 'cannot read ' + from)
    }
    prepared.push({
      from,
      to,
      isDirectory: info.isDirectory(),
      action: file.action === 'copy' || file.action === 'copied' ? 'copied' : 'moved',
      sharedWith: Array.isArray(file.sharedWith) && file.sharedWith.length > 0 ? [...file.sharedWith] : undefined,
    })
  }

  const taken = new Set()
  for (const item of prepared) item.destination = await resolveFreePath(item.to, taken, item.isDirectory)

  const records = []
  for (const item of prepared) {
    if (await pathExists(item.destination)) {
      throw new EngineError('ERR_IO', 'destination appeared during the move: ' + item.destination)
    }
    await mkdir(dirname(item.destination), { recursive: true, mode: 0o700 })
    try {
      if (item.isDirectory) {
        await relocateDirectory(item.from, item.destination, item.action === 'moved')
      } else {
        await copyFile(item.from, item.destination, fsConstants.COPYFILE_EXCL)
        await syncFile(item.destination)
        await syncDirectory(dirname(item.destination))
        if (item.action === 'moved') await rm(item.from, { force: true })
      }
    } catch (error) {
      throw asEngineError(error, 'ERR_IO', 'cannot ' + (item.action === 'moved' ? 'move ' : 'copy ')
        + item.from + ' to ' + item.destination)
    }
    records.push({
      from: item.from,
      to: item.destination,
      action: item.action,
      ...(item.sharedWith === undefined ? {} : { sharedWith: item.sharedWith }),
    })
  }
  return records
}

async function relocateDirectory(from, to, removeSource) {
  if (removeSource) {
    try {
      await rename(from, to)
      await syncDirectory(dirname(to))
      return
    } catch (error) {
      if (error === null || typeof error !== 'object' || error.code !== 'EXDEV') throw error
    }
  }
  await copyTree(from, to)
  if (removeSource) await rm(from, { recursive: true, force: true })
}

/**
 * Reverse {@link applyFileMoves}. A copied file loses its copy; a moved path
 * returns to its source. Reverse destinations are never overwritten.
 * @param {object} options
 * @param {Array<{ from: string, to: string, action: 'moved'|'copied' }>} options.records
 * @returns {Promise<void>}
 */
export async function undoFileMoves({ records } = {}) {
  if (!Array.isArray(records)) throw new TypeError('records must be an array')
  for (const record of [...records].reverse()) {
    if (typeof record?.from !== 'string' || typeof record?.to !== 'string') {
      throw new TypeError('each record needs from and to paths')
    }
    const from = resolve(record.from)
    const to = resolve(record.to)
    if (record.action === 'copied') {
      if (await pathExists(to)) await rm(to, { recursive: true, force: true })
      continue
    }
    if (!(await pathExists(to))) throw new EngineError('ERR_IO', 'cannot undo: ' + to + ' is gone')
    if (await pathExists(from)) throw new EngineError('ERR_IO', 'cannot undo: ' + from + ' is occupied')
    const info = await lstat(to)
    await mkdir(dirname(from), { recursive: true, mode: 0o700 })
    try {
      await relocateDirectory(to, from, true)
    } catch (error) {
      throw asEngineError(error, 'ERR_IO', 'cannot restore ' + from + ' from ' + to)
    }
    if (!info.isDirectory()) await pruneEmptyParents(dirname(to), 8)
  }
}

async function pruneEmptyParents(start, depth) {
  let current = start
  for (let level = 0; level < depth; level += 1) {
    try {
      await rm(current, { recursive: false, force: false })
    } catch {
      return
    }
    const parent = dirname(current)
    if (parent === current) return
    current = parent
  }
}
