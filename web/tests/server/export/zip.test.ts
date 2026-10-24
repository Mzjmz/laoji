import { describe, expect, it } from 'vitest';
import { buildZip, crc32, crc32Software, normalizeZipName } from '@/server/export/zip';
import { unzip } from './unzip';

const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

interface CentralEntry {
  name: string;
  flags: number;
  crc: number;
}

/** 只读 ZIP central directory（EOCD → 各条文件头）。不调用系统 tar。 */
function readCentral(zip: Buffer): CentralEntry[] {
  let eocd = -1;
  const min = Math.max(0, zip.length - (22 + 0xffff));
  for (let i = zip.length - 22; i >= min; i -= 1) {
    if (zip.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('no eocd');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out: CentralEntry[] = [];
  for (let n = 0; n < count; n += 1) {
    if (zip.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('bad central directory');
    const flags = zip.readUInt16LE(p + 8);
    const crc = zip.readUInt32LE(p + 16);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    out.push({ name, flags, crc });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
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

  it('空归档 central directory 为空', () => {
    const zip = buildZip([], when);
    expect(zip.subarray(0, 4).readUInt32LE(0)).toBe(SIG_EOCD);
    expect(zip).toHaveLength(22);
    expect(zip.readUInt16LE(10)).toBe(0);
    expect(zip.readUInt32LE(12)).toBe(0);
    expect(readCentral(zip)).toEqual([]);
    expect(unzip(zip).size).toBe(0);
  });

  it('中文文件名与内容可从 central directory 解出，UTF-8 标志位与 CRC 正确', () => {
    const body = '# 二分查找\n中文正文\n';
    const ascii = 'ascii';
    const zip = buildZip(
      [
        { name: '算法笔记/算法/二分查找.md', data: Buffer.from(body, 'utf8') },
        { name: 'readme.txt', data: Buffer.from(ascii) },
      ],
      when,
    );
    expect(zip.readUInt16LE(6) & 0x0800).toBe(0x0800);
    const central = readCentral(zip);
    expect(central.map((e) => e.name)).toEqual(['算法笔记/算法/二分查找.md', 'readme.txt']);
    expect(central[0]?.flags & 0x0800).toBe(0x0800);
    expect(central[1]?.flags & 0x0800).toBe(0x0800);
    expect(central[0]?.crc).toBe(crc32(Buffer.from(body, 'utf8')));
    expect(central[1]?.crc).toBe(crc32(Buffer.from(ascii)));
    const parsed = unzip(zip);
    expect(parsed.get('算法笔记/算法/二分查找.md')?.toString('utf8')).toBe(body);
    expect(parsed.get('readme.txt')?.toString('utf8')).toBe(ascii);
  });
});
