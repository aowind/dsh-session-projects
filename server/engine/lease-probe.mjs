/**
 * Write-lease probe for a DSH session directory.
 *
 * DSH holds a non-blocking flock(2) on <session dir>/session.lock for the whole
 * life of a write handle (see dsh-session-persistence-jsonl/src/lease.ts). Node
 * has no flock binding, so this probe asks the kernel through flock(1) — the
 * authoritative answer, since it tries to take the same exclusive lease on the
 * same file — and falls back to reading the kernel's own lock table
 * (/proc/locks) when the CLI is unavailable. When neither mechanism is
 * available the probe reports "not held": relocation then relies on the caller
 * refusing live sessions, which the contract requires anyway.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'

/** Split a Linux dev_t into the major/minor pair /proc/locks prints. */
function deviceIds(dev) {
  const value = typeof dev === 'bigint' ? dev : BigInt(dev)
  return {
    major: Number((value & 0xfff00n) >> 8n),
    minor: Number((value & 0xffn) | ((value >> 12n) & 0xfff00n)),
  }
}

/** Advisory locks the kernel reports, as { keys, devices }. */
function readKernelLockTable() {
  const keys = new Set()
  const devices = new Set()
  let text
  try {
    text = readFileSync('/proc/locks', 'utf8')
  } catch {
    return undefined
  }
  for (const line of text.split('\n')) {
    const match = /^\d+:\s+\S+\s+\S+\s+\S+\s+\S+\s+([0-9a-fA-F]+):([0-9a-fA-F]+):(\d+)\s/.exec(line)
    if (match === null) continue
    const major = parseInt(match[1], 16)
    const minor = parseInt(match[2], 16)
    devices.add(major + ':' + minor)
    keys.add(major + ':' + minor + ':' + match[3])
  }
  return { keys, devices }
}

/**
 * Ask flock(1) whether the lease can be taken.
 * @returns {boolean|undefined} true when held, false when free, undefined when unusable
 */
function probeWithFlockCli(lockPath) {
  try {
    execFileSync('flock', ['-n', '--', lockPath, 'true'], { stdio: 'ignore', timeout: 10_000 })
    return false
  } catch (error) {
    // flock(1) exits 1 when the lease cannot be taken; any other failure is a tooling gap.
    if (error !== null && typeof error === 'object' && error.status === 1) return true
    return undefined
  }
}

function probeWithKernelTable(lockPath, info) {
  const table = readKernelLockTable()
  if (table === undefined) return undefined
  const { major, minor } = deviceIds(info.dev)
  const key = major + ':' + minor + ':' + info.ino.toString()
  if (table.keys.has(key)) return true
  // Overlay and other stacked filesystems report a different device through
  // /proc than stat() does. When this file's own device never appears in the
  // table, the printed device namespace is foreign to us, so the inode is the
  // only usable identity.
  if (table.devices.has(major + ':' + minor)) return false
  const inode = info.ino.toString()
  for (const candidate of table.keys) if (candidate.endsWith(':' + inode)) return true
  return false
}

/**
 * Decide whether another process currently holds the session's write lease.
 * @param {string} lockPath path of the session's session.lock
 * @returns {boolean} true when a live lease is detected
 */
export function isLeaseHeld(lockPath) {
  let info
  try {
    info = statSync(lockPath, { bigint: true })
  } catch {
    return false
  }
  if (!info.isFile()) return false

  const cli = probeWithFlockCli(lockPath)
  if (cli !== undefined) return cli
  if (process.platform === 'linux') {
    const table = probeWithKernelTable(lockPath, info)
    if (table !== undefined) return table
  }
  return false
}
