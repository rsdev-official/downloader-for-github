/**
 * A small ZIP writer on the browser's own compressor. Each file is packed the
 * moment it arrives, so only compressed data is held while the rest downloads.
 * Limits without ZIP64: 65,535 entries and 4 GiB; job.ts stays far below both.
 */

const GZIP_HEADER = 10;
const GZIP_TRAILER = 8;
/** Above this, packed data moves out of the page's heap into a Blob. */
const SPILL = 256 * 1024;

export const FILE = 0o100644;
export const EXECUTABLE = 0o100755;
export const SYMLINK = 0o120000;

export interface ZipEntry {
  path: string;
  mode: number;
  crc: number;
  size: number;
  packedSize: number;
  deflated: boolean;
  data: BlobPart;
}

export async function pack(path: string, bytes: Uint8Array<ArrayBuffer>, mode: number = FILE): Promise<ZipEntry> {
  // A browser whose compressor misbehaves still gets a valid, merely larger, archive.
  const { crc, deflate } = await compress(bytes).catch(() => ({ crc: crc32(bytes), deflate: null }));
  const deflated = deflate !== null && deflate.length < bytes.length;
  const body = deflated ? deflate : bytes;
  return {
    path,
    mode,
    crc,
    size: bytes.length,
    packedSize: body.length,
    deflated,
    data: body.length > SPILL ? new Blob([body]) : body.slice(),
  };
}

/** gzip is DEFLATE between a fixed header and a CRC-32 trailer: the two things a ZIP entry needs, computed natively. */
async function compress(bytes: Uint8Array<ArrayBuffer>): Promise<{ crc: number; deflate: Uint8Array<ArrayBuffer> }> {
  const gzip = new CompressionStream('gzip');
  // Written by hand: in an extension's isolated world WebKit rejects the chunks of its own Blob and Response streams.
  const writer = gzip.writable.getWriter();
  const written = Promise.all([writer.write(bytes), writer.close()]);
  const [packed] = await Promise.all([new Response(gzip.readable).arrayBuffer(), written]);
  const head = new Uint8Array(packed);
  const trailer = new DataView(packed, packed.byteLength - GZIP_TRAILER);
  if (head[0] !== 0x1f || head[1] !== 0x8b || head[3] !== 0 || trailer.getUint32(4, true) !== bytes.length) {
    throw new Error('Unexpected gzip layout');
  }
  return { crc: trailer.getUint32(0, true), deflate: new Uint8Array(packed, GZIP_HEADER, packed.byteLength - GZIP_HEADER - GZIP_TRAILER) };
}

export function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function dosTime(date: Date): [time: number, day: number] {
  return [
    (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  ];
}

export function assemble(entries: readonly ZipEntry[], date: Date = new Date()): Blob {
  const [time, day] = dosTime(date);
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    const common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, 20, true); // needs ZIP 2.0
    common.setUint16(2, 0x0800, true); // names are UTF-8
    common.setUint16(4, entry.deflated ? 8 : 0, true);
    common.setUint16(6, time, true);
    common.setUint16(8, day, true);
    common.setUint32(10, entry.crc, true);
    common.setUint32(14, entry.packedSize, true);
    common.setUint32(18, entry.size, true);
    common.setUint16(22, name.length, true);

    parts.push(signature(0x04034b50), common.buffer, name, entry.data);

    const tail = new DataView(new ArrayBuffer(14));
    const permissions = entry.mode === SYMLINK ? SYMLINK | 0o777 : entry.mode;
    tail.setUint32(6, permissions * 0x10000, true);
    tail.setUint32(10, offset, true);
    directory.push(signature(0x02014b50), new Uint8Array([20, 3]), common.buffer, tail.buffer, name);

    offset += 30 + name.length + entry.packedSize;
    directorySize += 46 + name.length;
  }

  const end = new DataView(new ArrayBuffer(18));
  end.setUint16(4, entries.length, true);
  end.setUint16(6, entries.length, true);
  end.setUint32(8, directorySize, true);
  end.setUint32(12, offset, true);
  return new Blob([...parts, ...directory, signature(0x06054b50), end.buffer], { type: 'application/zip' });
}

function signature(value: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, value, true);
  return view.buffer;
}
