import { createGunzip, type Gunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { RepoTree, TreeEntry } from '../checks/types';
import { TarballTooLargeError } from './client';

/**
 * lib/github/tarball.ts — stream → compressed cap → sniff → optional gunzip
 * (decompression ceiling) → tar parsed incrementally (docs/security.md §3).
 *
 * - The response body is sniffed by MAGIC BYTES, not by assumption: a real
 *   GitHub tarball body is a gzip FILE (0x1f 0x8b) with no transport
 *   Content-Encoding, but a transport-encoded hop (fetch/undici may have
 *   already stripped it) leaves plain tar ('ustar' at offset 257). Both shapes
 *   are supported; Content-Encoding is only a last-resort hint.
 * - The source is piped into gunzip EXACTLY ONCE (via pipeline(), which also
 *   forwards errors): attaching both pipe() and pipeline() writes every chunk
 *   twice and corrupts the deflate stream mid-flight (Z_DATA_ERROR).
 * - Tar-slip entries (absolute paths or `..` segments) are dropped.
 * - Symlinks are never followed (their payload is skipped entirely).
 * - Text is decoded only for text-allowlisted extensions ≤512KB.
 * - Total stored text ≤ maxTextBytes; file count ≤ maxFiles.
 */

export const TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'md', 'mdx', 'txt', 'yml', 'yaml', 'toml',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'py', 'pyi', 'go', 'rs', 'java', 'kt', 'kts', 'rb',
  'php', 'c', 'h', 'cpp', 'hpp', 'cs', 'sh', 'bash', 'zsh', 'fish', 'sql', 'xml', 'svg', 'vue',
  'svelte', 'swift', 'lua', 'pl', 'pm', 'dart', 'gradle', 'properties', 'ini', 'cfg', 'conf',
  'env', 'example', 'lock', 'mod', 'sum', 'patch', 'diff', 'markdown', 'npmrc', 'nvmrc',
]);

const TEXT_BASENAMES = new Set([
  'dockerfile', 'makefile', 'license', 'licence', 'notice', 'authors', 'contributors',
  'changelog', 'code_of_conduct', 'contributing', 'security', 'readme', 'procfile',
  '.gitignore', '.gitattributes', '.editorconfig', '.npmrc', '.nvmrc', '.env.example',
  '.babelrc', '.prettierrc',
]);

export const MAX_TEXT_FILE_BYTES = 512 * 1024;

export interface ExtractOptions {
  maxCompressedBytes: number;
  maxDecompressedBytes: number;
  maxFiles: number;
  maxTextBytes: number;
  /** Wall-clock ceiling for the whole download+extract (security.md §3 total 30s). */
  deadlineMs?: number;
  /** Called the moment the deadline fires so the caller can abort the stream. */
  onDeadline?: () => void;
  /** Content-Encoding of the response, used only as a last-resort sniff hint. */
  contentEncoding?: string | null;
}

export interface ExtractedTree {
  tree: RepoTree;
  fileCount: number;
  droppedEntries: number;
  totalBytes: number;
}

export class DecompressionBombError extends Error {
  constructor() {
    super('decompression_ceiling_exceeded');
    this.name = 'DecompressionBombError';
  }
}

export class CorruptTarballError extends Error {
  constructor() {
    super('tarball_corrupt');
    this.name = 'CorruptTarballError';
  }
}

function isTextEligible(path: string, bytes: number): boolean {
  if (bytes > MAX_TEXT_FILE_BYTES || bytes === 0) return false;
  const base = path.split('/').pop() ?? '';
  if (TEXT_BASENAMES.has(base.toLowerCase())) return true;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  return TEXT_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

/** Drop tar-slip entries: absolute paths, `..`/`.` segments, NUL bytes. */
export function isPathSafe(rawPath: string): boolean {
  if (rawPath.includes('\0')) return false;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false;
  const segs = rawPath.split('/');
  return !segs.some((s) => s === '..' || s === '.' || s === '');
}

interface TarHeader {
  path: string;
  size: number;
  type: string;
}

function parseOctal(buf: Buffer, offset: number, length: number): number {
  const text = buf.subarray(offset, offset + length).toString('utf8').replace(/[\0 sa-zA-Z]/g, '');
  if (text === '') return 0;
  const parsed = parseInt(text, 8);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseHeader(block: Buffer): TarHeader | null {
  const magic = block.subarray(257, 263).toString('utf8');
  if (!magic.startsWith('ustar')) {
    // Pre-POSIX archives: fall back to header checksum validation.
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i < 148 || i >= 156 ? (block[i] ?? 0) : 0x20;
    const stored = parseOctal(block, 148, 8);
    if (stored === 0 || stored !== checksum) return null;
  }
  let name = block.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
  const prefix = block.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
  if (prefix.length > 0) name = `${prefix}/${name}`;
  const size = parseOctal(block, 124, 12);
  const type = String.fromCharCode(block[156] ?? 0x30);
  return { path: name, size: Math.max(0, size), type };
}

function parsePaxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < data.length) {
    const spaceAt = data.indexOf(0x20, offset);
    if (spaceAt < 0) break;
    const lenText = data.subarray(offset, spaceAt).toString('utf8');
    const len = parseInt(lenText, 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = data.subarray(offset + lenText.length + 1, offset + len).toString('utf8').replace(/\n$/, '');
    const eq = record.indexOf('=');
    if (eq > 0) records.set(record.slice(0, eq), record.slice(eq + 1));
    offset += len;
  }
  return records;
}

const pad512 = (size: number): number => (512 - (size % 512)) % 512;

/** Pull-based byte reader over the decompressed stream with caps enforced inline. */
class ByteReader {
  private buffer: Buffer = Buffer.alloc(0);
  private decompressedBytes = 0;
  private exhausted = false;
  /**
   * Set when one of OUR caps fired. When the decompression ceiling aborts the
   * stream mid-flight, gunzip can surface its own Z_* error before (or instead
   * of) the error we threw — the caller classifies by this cause, not the
   * symptom (review 2026-12: a 300MB bomb used to be misclassified as
   * tarball_corrupt depending on timing).
   */
  capError: Error | null = null;

  constructor(
    private readonly iter: AsyncIterator<Uint8Array>,
    private readonly maxDecompressedBytes: number,
    private readonly deadline: number,
    private readonly onDeadline?: () => void,
  ) {}

  private track(buf: Buffer): void {
    this.decompressedBytes += buf.length;
    if (this.decompressedBytes > this.maxDecompressedBytes) {
      this.capError = new DecompressionBombError();
      throw this.capError;
    }
    if (Date.now() > this.deadline) {
      this.onDeadline?.();
      throw new Error('tarball_timeout');
    }
  }

  async fill(): Promise<void> {
    while (this.buffer.length === 0 && !this.exhausted) {
      const next = await this.iter.next();
      if (next.done) {
        this.exhausted = true;
        break;
      }
      const buf = Buffer.from(next.value);
      this.track(buf);
      this.buffer = buf;
    }
  }

  /** Read exactly n bytes or null on premature EOF. */
  async read(n: number): Promise<Buffer | null> {
    while (this.buffer.length < n) {
      const next = await this.iter.next();
      if (next.done) {
        this.exhausted = true;
        return null;
      }
      const buf = Buffer.from(next.value);
      this.track(buf);
      this.buffer = this.buffer.length === 0 ? buf : Buffer.concat([this.buffer, buf]);
      if (this.buffer.length > this.maxDecompressedBytes) throw new DecompressionBombError();
    }
    const out = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  /** Consume n bytes without buffering them. */
  async skip(n: number): Promise<void> {
    let remaining = n;
    while (remaining > 0) {
      await this.fill();
      if (this.buffer.length === 0) throw new Error('tar_truncated');
      const take = Math.min(remaining, this.buffer.length);
      this.buffer = this.buffer.subarray(take);
      remaining -= take;
    }
  }
}

async function* tarEntries(reader: ByteReader, maxFiles: number): AsyncGenerator<{ path: string; size: number; data: Buffer | null }> {
  let pendingLongName: string | null = null;
  let pendingPaxPath: string | null = null;
  let filesSeen = 0;

  while (true) {
    const headerBlock = await reader.read(512);
    if (headerBlock === null) break; // EOF
    if (headerBlock.every((b) => b === 0)) {
      await reader.read(512).catch(() => null); // consume the closing zero block, if any
      break;
    }
    const header = parseHeader(headerBlock);
    if (header === null) throw new Error('tar_corrupt');

    let path = header.path;
    const { size, type } = header;

    if (type === 'L') {
      // GNU long-name record: payload is the real path of the next entry.
      const data = await reader.read(size);
      if (data === null) throw new Error('tar_truncated');
      await reader.skip(pad512(size));
      pendingLongName = data.toString('utf8').replace(/\0.*$/, '');
      continue;
    }
    if (type === 'x' || type === 'g') {
      const data = await reader.read(size);
      if (data === null) throw new Error('tar_truncated');
      await reader.skip(pad512(size));
      const paxPath = parsePaxRecords(data).get('path');
      if (paxPath && type === 'x') pendingPaxPath = paxPath;
      continue;
    }

    if (pendingLongName !== null) {
      path = pendingLongName;
      pendingLongName = null;
    }
    if (pendingPaxPath !== null) {
      path = pendingPaxPath;
      pendingPaxPath = null;
    }

    const isRegularFile = type === '0' || type === '\0';
    if (!isRegularFile) {
      // Dirs, symlinks, hardlinks, devices: skip payloads; symlinks never followed.
      await reader.skip(size + pad512(size));
      continue;
    }

    filesSeen += 1;
    if (filesSeen > maxFiles) throw new TarballTooLargeError();

    let data: Buffer | null = null;
    if (isTextEligible(path, size)) {
      data = await reader.read(size);
      if (data === null) throw new Error('tar_truncated');
    } else {
      await reader.skip(size);
    }
    await reader.skip(pad512(size));
    yield { path, size, data };
  }
}

const SNIFF_BYTES = 512;

function isZlibError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('Z_');
}

/**
 * Magic-byte compression detection: never trust the framing blindly.
 * - 0x1f 0x8b       → gzip stream (gunzip)
 * - 'ustar' @257    → already-plain tar (skip gunzip — transport encoding was
 *                     already stripped by fetch/undici, or served uncompressed)
 * - otherwise       → Content-Encoding hint (gzip) decides; garbage falls out
 *                     as a corrupt tarball either way.
 */
export function detectCompression(sniff: Uint8Array, len: number, contentEncoding?: string | null): 'gzip' | 'plain' {
  if (len >= 2 && sniff[0] === 0x1f && sniff[1] === 0x8b) return 'gzip';
  if (len >= 263) {
    const magic = Buffer.from(sniff.subarray(257, 263)).toString('latin1');
    if (magic.startsWith('ustar')) return 'plain';
  }
  if (contentEncoding && /gzip/i.test(contentEncoding)) return 'gzip';
  return 'plain';
}

export async function extractTarball(body: ReadableStream<Uint8Array>, opts: ExtractOptions): Promise<ExtractedTree> {
  const deadline = Date.now() + (opts.deadlineMs ?? 30_000);
  const tree: RepoTree = {};
  let fileCount = 0;
  let droppedEntries = 0;
  let totalBytes = 0;
  let totalTextBytes = 0;
  let compressedBytes = 0;

  // Compressed-side cap: abort the instant the stream exceeds maxCompressedBytes.
  const capTransform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      compressedBytes += chunk.byteLength;
      if (compressedBytes > opts.maxCompressedBytes) {
        controller.error(new TarballTooLargeError());
        return;
      }
      controller.enqueue(chunk);
    },
  });

  // Sniff the first bytes through the capped stream (cap + deadline still apply).
  const cappedReader = body.pipeThrough(capTransform).getReader();
  const sniff = new Uint8Array(SNIFF_BYTES);
  let sniffLen = 0;
  let leftover: Uint8Array | undefined;
  while (sniffLen < SNIFF_BYTES) {
    let chunk: Uint8Array;
    let done: boolean;
    try {
      const result = await cappedReader.read();
      chunk = result.value as Uint8Array;
      done = result.done;
    } catch (err) {
      opts.onDeadline?.();
      throw err;
    }
    if (done) break;
    if (Date.now() > deadline) {
      opts.onDeadline?.();
      throw new Error('tarball_timeout');
    }
    const take = Math.min(chunk.length, SNIFF_BYTES - sniffLen);
    sniff.set(chunk.subarray(0, take), sniffLen);
    sniffLen += take;
    if (chunk.length > take) {
      leftover = chunk.slice(take);
      break;
    }
  }
  const kind = detectCompression(sniff, sniffLen, opts.contentEncoding);

  // Reconstitute the full stream downstream of the sniff: the sniffed bytes
  // themselves (the gzip header lives here!), then the chunk remainder, then
  // the rest — a peek must replay everything it consumed.
  let sniffedBytes: Uint8Array | undefined = sniff.slice(0, sniffLen);
  const rest = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sniffedBytes !== undefined) {
        controller.enqueue(sniffedBytes);
        sniffedBytes = undefined;
        return;
      }
      if (leftover !== undefined) {
        controller.enqueue(leftover);
        leftover = undefined;
        return;
      }
      try {
        const { value, done } = await cappedReader.read();
        if (done) controller.close();
        else controller.enqueue(value as Uint8Array);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      void cappedReader.cancel(reason).catch(() => undefined);
    },
  });

  const nodeSource = Readable.fromWeb(rest as Parameters<typeof Readable.fromWeb>[0]);
  let gunzip: Gunzip | null = null;
  let decompressed: AsyncIterable<Uint8Array> = nodeSource;
  if (kind === 'gzip') {
    gunzip = createGunzip();
    decompressed = gunzip;
    // SINGLE pipe, driven by pipeline(): forwards errors and destroys streams.
    // (pipe() + pipeline() together double-write chunks → Z_DATA_ERROR.)
    const pipePromise = pipeline(nodeSource, gunzip);
    pipePromise.catch(() => undefined);
  }

  let reader: ByteReader | null = null;
  try {
    const iter = decompressed[Symbol.asyncIterator]();
    reader = new ByteReader(iter, opts.maxDecompressedBytes, deadline, opts.onDeadline);

    const scanned: Array<{ path: string; size: number; data: Buffer | null }> = [];
    for await (const entry of tarEntries(reader, opts.maxFiles)) {
      fileCount += 1; // count every scanned entry against the ceiling, incl. tar-slip
      if (!isPathSafe(entry.path)) {
        droppedEntries += 1;
        continue;
      }
      scanned.push(entry);
    }

    // GitHub tarballs wrap everything in one root dir (owner-repo-sha/). Strip
    // it only when ≥2 entries share that common first segment — a single entry
    // in a subdirectory must keep its path.
    let prefix: string | null = null;
    if (scanned.length >= 2 && scanned.every((e) => e.path.includes('/'))) {
      const first = scanned[0]?.path.slice(0, scanned[0].path.indexOf('/') + 1) ?? '';
      if (first !== '' && scanned.every((e) => e.path.startsWith(first))) prefix = first;
    }

    for (const entry of scanned) {
      const relPath = prefix !== null ? entry.path.slice(prefix.length) : entry.path;
      if (relPath === '') continue;
      totalBytes += entry.size;
      const treeEntry: TreeEntry = { bytes: entry.size };
      if (entry.data !== null) {
        treeEntry.text = entry.data.toString('utf8');
        treeEntry.lines = entry.data.length === 0 ? 0 : treeEntry.text.split('\n').length;
        totalTextBytes += entry.data.length;
        if (totalTextBytes > opts.maxTextBytes) throw new TarballTooLargeError();
      }
      tree[relPath] = treeEntry;
    }
  } catch (err) {
    // Our own caps take precedence over gunzip's Z_* teardown noise: when the
    // decompression ceiling aborts the stream mid-flight, gunzip can surface
    // its own error first — classify by cause, not by symptom.
    if (reader?.capError) throw reader.capError;
    if (err instanceof DecompressionBombError || err instanceof TarballTooLargeError) throw err;
    if (isZlibError(err) || (err instanceof Error && err.message === 'tar_corrupt')) {
      throw new CorruptTarballError();
    }
    throw err;
  } finally {
    gunzip?.destroy();
    nodeSource.destroy();
    body.cancel().catch(() => undefined);
  }

  return { tree, fileCount, droppedEntries, totalBytes };
}
