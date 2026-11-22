/**
 * Journal of relocations, kept in the plugin's own storage directory.
 *
 * Boundary: the journal is the only undo source, so every mutation appends a
 * complete record before the caller reports success. Retention: the newest 20
 * entries or 7 days, whichever drops an entry first.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const KEEP_ENTRIES = 20
const KEEP_MS = 7 * 24 * 60 * 60 * 1000

/** Durable journal store for one plugin instance. */
export class JournalStore {
  /**
   * @param {string} directory plugin storage directory
   * @param {{ now?: () => Date, logger?: { warn?: (message: string) => void } }} [options]
   */
  constructor(directory, { now = () => new Date(), logger } = {}) {
    this.path = join(directory, 'journals.json')
    this.now = now
    this.logger = logger
  }

  /** Read every retained entry, newest first. Corrupt state reads as empty. */
  async read() {
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8'))
      if (!Array.isArray(parsed?.items)) return []
      return parsed.items
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger?.warn?.( `[session-projects] journals unreadable: ${String(error?.message ?? error)}`)
      return []
    }
  }

  /**
   * Append one entry durably and prune the retention window.
   * @param {object} entry journal record
   * @returns {Promise<object[]>} the retained entries, newest first
   */
  async append(entry) {
    const items = [entry, ...await this.read()]
    const retained = this.prune(items)
    await mkdir(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify({ version: 1, items: retained }, null, 2), 'utf8')
    await rename(temporary, this.path)
    return retained
  }

  /**
   * Replace one entry in place (used by undo so a journal keeps its identity).
   * @param {string} journalId target entry
   * @param {(entry: object) => object} update transform
   * @returns {Promise<object | undefined>} the updated entry
   */
  async update(journalId, update) {
    const items = await this.read()
    const index = items.findIndex(item => item?.journalId === journalId)
    if (index < 0) return undefined
    const next = items.slice()
    next[index] = update(items[index])
    await mkdir(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify({ version: 1, items: this.prune(next) }, null, 2), 'utf8')
    await rename(temporary, this.path)
    return next[index]
  }

  /**
   * Apply the retention window to an entry list.
   * @param {object[]} items newest-first entries
   * @returns {object[]} retained entries
   */
  prune(items) {
    const cutoff = this.now().getTime() - KEEP_MS
    return items
      .filter(item => typeof item?.createdAt === 'string' && Date.parse(item.createdAt) > cutoff)
      .slice(0, KEEP_ENTRIES)
  }
}
