import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import { extractTarball, isPathSafe, DecompressionBombError, CorruptTarballError, detectCompression } from '../../src/lib/github/tarball';
import { TarballTooLargeError } from '../../src/lib/github/client';
import { buildTar, buildTarGz, chunkedBodyStream } from '../helpers/fixtures';

function streamFrom(buffer: Buffer): ReadableStream<Uint8Array> {
  return Readable.toWeb(Readable.from([buffer])) as ReadableStream<Uint8Array>;
}

const DEFAULTS = {
  maxCompressedBytes: 50 * 1024 * 1024,
  maxDecompressedBytes: 200 * 1024 * 1024,
  maxFiles: 50_000,
  maxTextBytes: 100 * 1024 * 1024,
};

describe('extractTarball', () => {
  it('extracts files, strips the GitHub prefix dir, decodes text with line counts', async () => {
    const tarball = buildTarGz(
      [
        { path: 'README.md', data: '# hi\n\nline2\n' },
        { path: 'src/index.ts', data: 'export const x = 1;\nexport const y = 2;\n' },
        { path: 'assets/logo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]) },
      ],
      'owner-repo-sha123',
    );
    const { tree, fileCount, droppedEntries } = await extractTarball(streamFrom(tarball), DEFAULTS);

    expect(fileCount).toBe(3);
    expect(droppedEntries).toBe(0);
    expect(tree['README.md']).toMatchObject({ bytes: 12, lines: 4 });
    expect(tree['README.md']?.text).toContain('# hi');
    expect(tree['src/index.ts']?.lines).toBe(3);
    // binary: counted but never decoded
    expect(tree['assets/logo.png']?.bytes).toBe(7);
    expect(tree['assets/logo.png']?.text).toBeUndefined();
    // prefix stripped: no 'owner-repo-sha123' paths remain
    expect(Object.keys(tree).every((k) => !k.startsWith('owner-repo-'))).toBe(true);
  });

  it('drops tar-slip entries (absolute paths and .. traversal)', async () => {
    const tarball = buildTarGz([
      { path: 'good.ts', data: 'ok' },
      { path: '../escaped.sh', data: 'pwn' },
      { path: '/etc/evil', data: 'pwn' },
      { path: 'deep/../../up.sh', data: 'pwn' },
      { path: 'normal.md', data: '# fine' },
    ]);
    const { tree, droppedEntries, fileCount } = await extractTarball(streamFrom(tarball), DEFAULTS);
    expect(Object.keys(tree).sort()).toEqual(['good.ts', 'normal.md']);
    expect(droppedEntries).toBe(3);
    expect(fileCount).toBe(5); // all scanned entries counted against the ceiling
  });

  it('handles PAX long-name entries and GNU longnames', async () => {
    const longName = `${'deep/nested/directory/structure/that/goes/on/'.repeat(3)}final-file-with-a-very-long-name.ts`;
    expect(longName.length).toBeGreaterThan(100);
    const tarball = buildTarGz([{ path: longName, data: 'export {}' }]);
    const { tree } = await extractTarball(streamFrom(tarball), DEFAULTS);
    expect(Object.keys(tree)).toContain(longName);
  });

  it('aborts at the compressed-size cap (TARBALL_MAX_BYTES stream abort)', async () => {
    const big = Buffer.alloc(2 * 1024 * 1024); // 2MB of compressible zeros
    const tarball = buildTarGz([{ path: 'big.bin', data: big }]);
    await expect(
      extractTarball(streamFrom(tarball), { ...DEFAULTS, maxCompressedBytes: 1024 }),
    ).rejects.toBeInstanceOf(TarballTooLargeError);
  });

  it('aborts at the decompression ceiling (bomb protection)', async () => {
    const big = Buffer.alloc(30 * 1024 * 1024);
    const tarball = buildTarGz([{ path: 'bomb.bin', data: big }]);
    await expect(
      extractTarball(streamFrom(tarball), { ...DEFAULTS, maxDecompressedBytes: 1024 * 1024 }),
    ).rejects.toBeInstanceOf(DecompressionBombError);
  });

  it('aborts at the file-count ceiling', async () => {
    const files = Array.from({ length: 40 }, (_, i) => ({ path: `f${i}.ts`, data: 'x' }));
    const tarball = buildTarGz(files);
    await expect(
      extractTarball(streamFrom(tarball), { ...DEFAULTS, maxFiles: 10 }),
    ).rejects.toBeInstanceOf(TarballTooLargeError);
  });

  it('extracts a multi-chunk gzip body (the real network shape — chunks split a fixed gzip stream)', async () => {
    const tarball = buildTarGz([
      { path: 'README.md', data: '# multi\n' },
      { path: 'src/index.ts', data: 'export const x = 1;\n' },
      { path: 'lib/deep/nested/file.json', data: '{"ok":true}' },
    ]);
    // ~3KB chunks → several chunks; single-buffer bodies masked a streaming bug.
    const { tree, fileCount } = await extractTarball(chunkedBodyStream(tarball, 3000), DEFAULTS);
    expect(fileCount).toBe(3);
    expect(tree['README.md']?.text).toContain('# multi');
    expect(tree['lib/deep/nested/file.json']?.text).toContain('"ok":true');
  });

  it('handles a PLAIN tar body (no gzip) via magic-byte sniffing', async () => {
    const rawTar = buildTar([{ path: 'plain.md', data: '# no compression' }]);
    const { tree, fileCount } = await extractTarball(streamFrom(rawTar), DEFAULTS);
    expect(fileCount).toBe(1);
    expect(tree['plain.md']?.text).toBe('# no compression');
  });

  it('handles a plain-tar body that arrives with transport Content-Encoding: gzip (undici already stripped it)', async () => {
    const rawTar = buildTar([{ path: 'stripped.md', data: '# transport-stripped' }]);
    const { tree } = await extractTarball(streamFrom(rawTar), { ...DEFAULTS, contentEncoding: 'gzip' });
    expect(tree['stripped.md']?.text).toBe('# transport-stripped');
  });

  it('handles a gzip body that also advertises Content-Encoding: gzip', async () => {
    const tarball = buildTarGz([{ path: 'double.md', data: '# both layers' }]);
    const { tree } = await extractTarball(streamFrom(tarball), { ...DEFAULTS, contentEncoding: 'gzip' });
    expect(tree['double.md']?.text).toBe('# both layers');
  });

  it('maps corrupt gzip to CorruptTarballError (Z_DATA_ERROR → tarball_corrupt)', async () => {
    const tarball = buildTarGz([{ path: 'a.md', data: 'x'.repeat(4096) }, { path: 'b.md', data: 'y'.repeat(4096) }]);
    // Corrupt bytes deep in the deflate stream (past the header, before the tail).
    const corrupted = Buffer.from(tarball);
    const mid = corrupted.length >> 1;
    corrupted[mid] = (corrupted[mid] ?? 0) ^ 0xff;
    corrupted[mid + 7] = (corrupted[mid + 7] ?? 0) ^ 0x55;
    await expect(extractTarball(streamFrom(corrupted), DEFAULTS)).rejects.toBeInstanceOf(CorruptTarballError);
  });

  it('detects compression by magic bytes (detectCompression unit)', () => {
    const gzip = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
    const tar = new Uint8Array(512);
    tar.set(Buffer.from('ustar', 'latin1'), 257);
    const other = new Uint8Array(512).fill(0x41);
    expect(detectCompression(gzip, 4, null)).toBe('gzip');
    expect(detectCompression(tar, 512, null)).toBe('plain');
    expect(detectCompression(tar, 512, 'gzip')).toBe('plain'); // ustar beats the header hint
    expect(detectCompression(other, 512, 'gzip')).toBe('gzip'); // hint as last resort
    expect(detectCompression(other, 512, null)).toBe('plain'); // garbage → tar parser → corrupt
    expect(detectCompression(new Uint8Array([0x1f]), 1, null)).toBe('plain');
  });

  it('handles a gzip body smaller than the sniff window', async () => {
    const tarball = buildTarGz([{ path: 'tiny.md', data: '# tiny' }]);
    expect(tarball.length).toBeLessThan(512);
    const { tree } = await extractTarball(streamFrom(tarball), DEFAULTS);
    expect(tree['tiny.md']?.text).toBe('# tiny');
  });

  it('is deterministic: same input → same tree JSON', async () => {
    const files = [
      { path: 'a.md', data: '# A' },
      { path: 'b/c.ts', data: 'const b = 2;\n' },
    ];
    const a = await extractTarball(streamFrom(buildTarGz(files)), DEFAULTS);
    const b = await extractTarball(streamFrom(buildTarGz(files)), DEFAULTS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('counts entries beyond 512KB text eligibility without decoding them', async () => {
    const bigText = 'x'.repeat(600 * 1024);
    const tarball = buildTarGz([{ path: 'huge.ts', data: bigText }, { path: 'small.ts', data: 'ok' }]);
    const { tree } = await extractTarball(streamFrom(tarball), DEFAULTS);
    expect(tree['huge.ts']?.bytes).toBe(600 * 1024);
    expect(tree['huge.ts']?.text).toBeUndefined(); // too big to decode
    expect(tree['small.ts']?.text).toBe('ok');
  });
});

describe('isPathSafe — tar-slip filter', () => {
  it.each([
    ['normal/file.ts', true],
    ['file.ts', true],
    ['../escape.sh', false],
    ['a/../../b', false],
    ['/absolute/path', false],
    ['a//b', false],
    ['has\0nul', false],
  ])('%j → %j', (path, expected) => {
    expect(isPathSafe(path)).toBe(expected);
  });
});
