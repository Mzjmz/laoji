import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildZip, crc32, crc32Software, normalizeZipName } from '@/server/export/zip';

const exec = promisify(execFile);
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

/** 解析 central directory，用 inflateRaw 核对内容与 CRC（系统工具都不可用时的验收路径）。 */
export function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  const min = Math.max(0, buf.length - (22 + 0xffff));
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('no eocd');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('bad central directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    if ((flags & 0x0800) === 0) throw new Error('utf-8 flag missing');
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtra = buf.readUInt16LE(localOff + 28);
    if ((buf.readUInt16LE(localOff + 6) & 0x0800) === 0)
      throw new Error('local utf-8 flag missing');
    const dataOff = localOff + 30 + localNameLen + localExtra;
    const compressed = buf.subarray(dataOff, dataOff + compSize);
    const raw = method === 0 ? Buffer.from(compressed) : Buffer.from(inflateRawSync(compressed));
    if (raw.length !== rawSize) throw new Error(`size mismatch ${name}`);
    if (crc32Software(raw) !== crc) throw new Error(`crc mismatch ${name}`);
    out.set(name, raw);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function walk(root: string, dir: string, map: Map<string, string>): Promise<void> {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) await walk(root, p, map);
    else if (ent.isFile()) {
      map.set(relative(root, p).split('\\').join('/'), await readFile(p, 'utf8'));
    }
  }
}

/** Windows tar（bsdtar）解 zip。找不到 tar 时返回 null，由调用方改走解析器。 */
async function extractWithTar(zip: Buffer): Promise<Map<string, string> | null> {
  const dir = await mkdtemp(join(tmpdir(), 'be18-zip-'));
  try {
    const file = join(dir, 'a.zip');
    const out = join(dir, 'out');
    await mkdir(out);
    await writeFile(file, zip);
    try {
      await exec('tar', ['-xf', file, '-C', out]);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return null;
      throw e;
    }
    const map = new Map<string, string>();
    await walk(out, out, map);
    return map;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('crc32', () => {
  it('自带表与 zlib.crc32、标准向量一致', () => {
    const samples = [
      Buffer.alloc(0),
      Buffer.from('hello'),
      Buffer.from('123456789'),
      Buffer.from('二分查找'),
    ];
    for (const s of samples) expect(crc32Software(s)).toBe(crc32(s));
    expect(crc32Software(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
});

describe('buildZip', () => {
  const when = new Date('2026-10-24T00:00:00Z');

  it('拒绝绝对路径与 ..', () => {
    expect(() => normalizeZipName('../a')).toThrow(/bad path/);
    expect(() => normalizeZipName('/etc/passwd')).toThrow(/absolute/);
    expect(() => normalizeZipName('C:/a')).toThrow(/absolute/);
    expect(() => buildZip([{ name: 'a/../../b', data: Buffer.from('x') }])).toThrow(/bad path/);
  });

  it('空归档可被 tar 解开，且 central directory 为空', async () => {
    const zip = buildZip([], when);
    expect(zip.subarray(0, 4).readUInt32LE(0)).toBe(SIG_EOCD);
    expect(zip).toHaveLength(22);
    expect(unzip(zip).size).toBe(0);
    const extracted = await extractWithTar(zip);
    if (extracted) expect(extracted.size).toBe(0);
  });

  it('中文文件名与内容可被 tar 解开，UTF-8 标志位与 CRC 正确', async () => {
    const body = '# 二分查找\n中文正文\n';
    const zip = buildZip(
      [
        { name: '算法笔记/算法/二分查找.md', data: Buffer.from(body, 'utf8') },
        { name: 'readme.txt', data: Buffer.from('ascii') },
      ],
      when,
    );
    expect(zip.readUInt16LE(6) & 0x0800).toBe(0x0800);
    const parsed = unzip(zip);
    expect(parsed.get('算法笔记/算法/二分查找.md')?.toString('utf8')).toBe(body);
    expect(parsed.get('readme.txt')?.toString('utf8')).toBe('ascii');
    const extracted = await extractWithTar(zip);
    if (!extracted) return;
    expect(extracted.get('算法笔记/算法/二分查找.md')).toBe(body);
    expect(extracted.get('readme.txt')).toBe('ascii');
  });
});
