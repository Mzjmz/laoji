import { inflateRawSync } from 'node:zlib';
import { crc32Software } from '@/server/export/zip';

const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

/** 解析 central directory，用 inflateRaw 核对内容与 CRC。 */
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
