/**
 * Remote blob envelope: ASCII "AUO1" | flags u8 | payload.
 * flags bit 0 is reserved for E2E encryption (rejected until implemented).
 */
const MAGIC = [0x41, 0x55, 0x4f, 0x31];
const HEADER = 5;
const FLAG_ENCRYPTED = 0x01;

export function frameBlob(payload: Uint8Array, flags = 0): Uint8Array {
  const out = new Uint8Array(HEADER + payload.length);
  out.set(MAGIC, 0);
  out[4] = flags;
  out.set(payload, HEADER);
  return out;
}

export function unframeBlob(blob: Uint8Array): Uint8Array {
  if (blob.length < HEADER || MAGIC.some((b, i) => blob[i] !== b)) {
    throw new Error("invalid sync blob header");
  }
  const flags = blob[4]!;
  if (flags & FLAG_ENCRYPTED) throw new Error("encrypted sync blobs are not supported yet");
  if (flags !== 0) throw new Error(`unknown sync blob flags: ${flags}`);
  return blob.subarray(HEADER);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  let out = "";
  for (const b of digest) out += b.toString(16).padStart(2, "0");
  return out;
}

export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
