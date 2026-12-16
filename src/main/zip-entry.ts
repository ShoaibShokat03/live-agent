import zlib from 'node:zlib';

/** One text file out of a .zip/.docx held in memory. */
export function readZipEntry(zip: Buffer, name: string, maxBytes = 60e6): string {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This file is damaged');
  let p = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0 && zip.readUInt32LE(p) === 0x02014b50; i--) {
    const method = zip.readUInt16LE(p + 10), size = zip.readUInt32LE(p + 20), nameLen = zip.readUInt16LE(p + 28);
    if (zip.toString('utf8', p + 46, p + 46 + nameLen) === name) {
      const at = zip.readUInt32LE(p + 42);
      const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
      const body = zip.subarray(start, start + size);
      return (method === 8 ? zlib.inflateRawSync(body, { maxOutputLength: maxBytes }) : body).toString('utf8');
    }
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  throw new Error('This file has no readable text inside');
}
