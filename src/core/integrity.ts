const hex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Whether bytes are exactly the git object the repository's tree names. */
export async function matchesBlob(bytes: Uint8Array<ArrayBuffer>, id: string): Promise<boolean> {
  const header = new TextEncoder().encode('blob ' + bytes.length + '\0');
  const object = new Uint8Array(header.length + bytes.length);
  object.set(header);
  object.set(bytes, header.length);
  return hex(await crypto.subtle.digest(id.length === 64 ? 'SHA-256' : 'SHA-1', object)) === id;
}

export interface LfsPointer {
  sha256: string;
  size: number;
}

/** Git LFS keeps a small text pointer in the tree instead of the file itself. */
export function lfsPointer(bytes: Uint8Array): LfsPointer | null {
  if (bytes.length > 1024) return null;
  const text = new TextDecoder().decode(bytes);
  if (!text.startsWith('version https://git-lfs.github.com/spec/v1\n')) return null;
  const sha256 = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1];
  const size = /^size (\d+)$/m.exec(text)?.[1];
  return sha256 && size ? { sha256, size: Number(size) } : null;
}

export async function matchesPointer(bytes: Uint8Array<ArrayBuffer>, pointer: LfsPointer): Promise<boolean> {
  return bytes.length === pointer.size && hex(await crypto.subtle.digest('SHA-256', bytes)) === pointer.sha256;
}
