/**
 * Zstandard frame primitives for DSH session logs.
 *
 * A DSH session log is a concatenation of independently decodable zstd frames.
 * Frame 0 is header-only (exactly one newline-terminated JSON record); every
 * following frame carries zero or more complete JSONL event rows. Rewriting the
 * header therefore means: re-encode frame 0, copy every later frame verbatim.
 *
 * Ported from @deepseek-ai/dsh-session-persistence-jsonl/src/zstd.ts (structure
 * scan) so this plugin needs no @deepseek-ai dependency.
 */

import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528

/** Frame options DSH's writer uses: a checksum on every frame. */
const CHECKSUM_OPTIONS = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }

/**
 * Locate structurally complete frames without decompressing their blocks.
 * @param {Buffer} buffer complete bytes of a session artifact
 * @param {number} [maxFrames] optional limit on complete frames
 * @returns {{ frames: { start: number, end: number }[], tornStart?: number }}
 */
export function scanZstdFrames(buffer, maxFrames = Number.POSITIVE_INFINITY) {
  const frames = []
  let offset = 0

  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`corrupt Zstandard session log: invalid frame magic at byte ${offset}`)
    }
    offset += 4

    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) {
      throw new Error(`corrupt Zstandard session log: reserved frame-header bit at byte ${offset - 1}`)
    }

    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes

    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) {
        throw new Error(`corrupt Zstandard session log: reserved block type at byte ${offset - 3}`)
      }
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }

    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
    if (frames.length === maxFrames) return { frames }
  }

  return { frames }
}

/**
 * Compress one independently decodable, checksummed frame.
 * @param {Buffer|string} input bytes for a header record or an event batch
 * @returns {Buffer} the complete encoded frame
 */
export function compressFrame(input) {
  if (typeof zstdCompressSync !== 'function') {
    throw new Error('this Node.js build has no synchronous Zstandard support (Node 22.15+ required)')
  }
  return zstdCompressSync(input, CHECKSUM_OPTIONS)
}

/**
 * Decompress one complete frame and validate its checksum.
 * @param {Buffer} input one structurally complete frame
 * @returns {Buffer} the frame plaintext
 */
export function decompressFrame(input) {
  if (typeof zstdDecompressSync !== 'function') {
    throw new Error('this Node.js build has no synchronous Zstandard support (Node 22.15+ required)')
  }
  return zstdDecompressSync(input)
}
