import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** 8-bit grayscale PNG. */
export function encodePng(width: number, height: number, pixel: (x: number, y: number) => number) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = pixel(x, y);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  return Buffer.concat([SIG, chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Reads only what encodePng writes. Throws on anything damaged. */
export function decodePng(buf: Buffer) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0;
  const data: Buffer[] = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const body = buf.subarray(off + 4, off + 8 + len);
    if (body.length !== len + 4 || buf.readUInt32BE(off + 8 + len) !== crc32(body)) throw new Error('damaged PNG chunk');
    const type = body.subarray(0, 4).toString();
    if (type === 'IHDR') { width = body.readUInt32BE(4); height = body.readUInt32BE(8); }
    if (type === 'IDAT') data.push(body.subarray(4));
    if (type === 'IEND') {
      const raw = inflateSync(Buffer.concat(data));
      if (!width || raw.length !== (width + 1) * height) throw new Error('truncated PNG');
      return { width, height, pixel: (x: number, y: number) => raw[y * (width + 1) + 1 + x] };
    }
    off += len + 12;
  }
  throw new Error('truncated PNG');
}
