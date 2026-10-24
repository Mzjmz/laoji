import 'server-only';
import { deflateRawSync, crc32 as zlibCrc32 } from 'node:zlib';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
/** general purpose bit 11：文件名与注释为 UTF-8。 */
const FLAG_UTF8 = 0x0800;
const METHOD_DEFLATE = 8;
const VERSION = 20;

export interface ZipFile {
  /** 相对路径，用 / 分隔。拒绝绝对路径与 .. */
  name: string;
  data: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

/** ZIP/ISO-HDLC CRC-32。Node 无 zlib.crc32 时走这张表。 */
export function crc32Software(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Node ≥22 用 zlib.crc32，否则用自带表。 */
export function crc32(data: Buffer): number {
  if (typeof zlibCrc32 === 'function') return zlibCrc32(data) >>> 0;
  return crc32Software(data);
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n & 0xffff);
  return b;
}
function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time =
    (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (Math.floor(d.getUTCSeconds() / 2) & 0x1f);
  const date = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

/** 只接受相对路径。空段、.、..、盘符与前导 / 都拒绝。 */
export function normalizeZipName(name: string): string {
  const slash = name.replace(/\\/g, '/');
  if (slash.startsWith('/') || /^[A-Za-z]:/.test(slash)) throw new Error('zip absolute path');
  const parts = slash.split('/');
  if (parts.some((p) => p.length === 0 || p === '.' || p === '..')) throw new Error('zip bad path');
  return parts.join('/');
}

/**
 * 用 zlib.deflateRaw 写最小 ZIP：local header + central directory + EOCD。
 * 空列表得到 22 字节的合法空归档。
 */
export function buildZip(files: readonly ZipFile[], modifiedAt = new Date()): Buffer {
  if (files.length > 0xffff) throw new Error('zip too many entries');
  const dt = dosDateTime(modifiedAt);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(normalizeZipName(file.name), 'utf8');
    if (nameBuf.length > 0xffff) throw new Error('zip name too long');
    const raw = file.data;
    if (raw.length > 0xffffffff) throw new Error('zip entry too large');
    const sum = crc32(raw);
    const compressed = deflateRawSync(raw);
    const local = Buffer.concat([
      u32(SIG_LOCAL),
      u16(VERSION),
      u16(FLAG_UTF8),
      u16(METHOD_DEFLATE),
      u16(dt.time),
      u16(dt.date),
      u32(sum),
      u32(compressed.length),
      u32(raw.length),
      u16(nameBuf.length),
      u16(0),
      nameBuf,
      compressed,
    ]);
    locals.push(local);
    centrals.push(
      Buffer.concat([
        u32(SIG_CENTRAL),
        u16(VERSION),
        u16(VERSION),
        u16(FLAG_UTF8),
        u16(METHOD_DEFLATE),
        u16(dt.time),
        u16(dt.date),
        u32(sum),
        u32(compressed.length),
        u32(raw.length),
        u16(nameBuf.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBuf,
      ]),
    );
    offset += local.length;
  }
  const central = centrals.length > 0 ? Buffer.concat(centrals) : Buffer.alloc(0);
  const eocd = Buffer.concat([
    u32(SIG_EOCD),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(central.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, central, eocd]);
}
