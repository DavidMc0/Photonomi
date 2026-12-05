/**
 * Album encryption. Each album has one random 256-bit key, carried only in the
 * share link's fragment. Every part of the album file (index, each thumbnail,
 * preview and original) is a separate AES-256-GCM segment, so the viewer can
 * fetch and decrypt any one of them on its own.
 *
 * Segment layout: 12-byte random IV, then ciphertext with its 16-byte tag.
 * The additional data names the part ("index", "t3", "o12"…), so a segment
 * can't be swapped for another part of the same album.
 */

export const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Bytes a segment adds to its plaintext. */
export const SEGMENT_OVERHEAD = IV_BYTES + TAG_BYTES;

const encoder = new TextEncoder();

/** Web Crypto wants ArrayBuffer-backed views. */
function own(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
}

export function newAlbumKey(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(KEY_BYTES));
}

export async function importAlbumKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== KEY_BYTES) throw new Error("An album key is 32 bytes");
  return crypto.subtle.importKey("raw", own(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSegment(key: CryptoKey, plain: Uint8Array, part: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(part) }, key, own(plain));
  const out = new Uint8Array(IV_BYTES + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), IV_BYTES);
  return out;
}

/** Rejects if the key is wrong, the bytes were changed, or the segment belongs to another part. */
export async function decryptSegment(key: CryptoKey, segment: Uint8Array, part: string): Promise<Uint8Array<ArrayBuffer>> {
  if (segment.length < SEGMENT_OVERHEAD) throw new Error("Segment too short");
  const seg = own(segment);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: seg.subarray(0, IV_BYTES), additionalData: encoder.encode(part) },
    key,
    seg.subarray(IV_BYTES),
  );
  return new Uint8Array(plain);
}
