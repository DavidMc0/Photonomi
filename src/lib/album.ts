/**
 * The album file: everything an album holds, in one upload.
 *
 *   "PHNMALB1"  8-byte magic
 *   u32 BE      length of the index segment
 *   index       encrypted JSON (AlbumIndex), part "index"
 *   data        thumbnails, then previews, then originals; each its own segment
 *
 * Spans in the index are [offset, length] relative to the start of the data
 * area, so the index doesn't depend on its own length. Thumbnails come first so
 * the viewer's first read usually returns the index and the whole grid.
 */
import { fromBase64Url, toBase64Url } from "./bytes";
import { decryptSegment, encryptSegment, KEY_BYTES, SEGMENT_OVERHEAD } from "./crypto";

const MAGIC = "PHNMALB1";
export const HEADER_BYTES = 12;

/** [offset, length] of a segment, relative to the data area. */
export type Span = [number, number];

export interface AlbumPhoto {
  name: string;
  /** From EXIF, e.g. "2024-06-30T20:59:15+02:00". */
  taken?: string;
  /** The file's last-modified time (ISO, UTC), for photos with no EXIF date. */
  modified?: string;
  /** Pixel size of the original, after rotation. */
  width: number;
  height: number;
  /** MIME type of the original. */
  type: string;
  /** Original's size in bytes. */
  size: number;
  thumb: Span;
  preview: Span;
  /** Absent when the album was uploaded without originals. */
  original?: Span;
}

export interface AlbumIndex {
  v: 1;
  title: string;
  /** Optional credit, e.g. "Photos by Sam Lee", shown in the viewer. */
  credit?: string;
  /** ISO date the album was made. */
  created: string;
  photos: AlbumPhoto[];
}

export interface PhotoInput {
  name: string;
  taken?: string;
  modified?: string;
  width: number;
  height: number;
  type: string;
  size: number;
  thumb: Uint8Array;
  preview: Uint8Array;
  /** Read the original (location already removed if wanted). Must return exactly `size` bytes. */
  original?: () => Promise<Uint8Array>;
}

export const part = {
  thumb: (i: number) => `t${i}`,
  preview: (i: number) => `p${i}`,
  original: (i: number) => `o${i}`,
};

/** Lay out the data area and return the index, without encrypting anything. */
export function planAlbum(title: string, photos: readonly PhotoInput[], created = new Date(), credit?: string): AlbumIndex {
  let at = 0;
  const span = (plainLength: number): Span => {
    const s: Span = [at, plainLength + SEGMENT_OVERHEAD];
    at += s[1];
    return s;
  };
  const thumbs = photos.map((p) => span(p.thumb.length));
  const previews = photos.map((p) => span(p.preview.length));
  const originals = photos.map((p) => (p.original ? span(p.size) : undefined));
  return {
    v: 1,
    title,
    ...(credit ? { credit } : {}),
    created: created.toISOString(),
    photos: photos.map((p, i) => ({
      name: p.name,
      ...(p.taken ? { taken: p.taken } : {}),
      ...(p.modified ? { modified: p.modified } : {}),
      width: p.width,
      height: p.height,
      type: p.type,
      size: p.size,
      thumb: thumbs[i]!,
      preview: previews[i]!,
      ...(originals[i] ? { original: originals[i] } : {}),
    })),
  };
}

/** Total bytes of the album file for a planned index. */
export function albumFileSize(index: AlbumIndex, indexSegmentLength: number): number {
  const end = index.photos.reduce((max, p) => Math.max(max, ...[p.thumb, p.preview, p.original].map((s) => (s ? s[0] + s[1] : 0))), 0);
  return HEADER_BYTES + indexSegmentLength + end;
}

/**
 * Encrypt everything into one Blob, one part at a time so originals never all
 * sit in memory at once. `onProgress` counts parts done out of the total.
 */
export async function buildAlbumFile(
  key: CryptoKey,
  title: string,
  photos: readonly PhotoInput[],
  onProgress?: (done: number, total: number) => void,
  credit?: string,
): Promise<{ blob: Blob; index: AlbumIndex }> {
  const index = planAlbum(title, photos, new Date(), credit);
  const indexSegment = await encryptSegment(key, new TextEncoder().encode(JSON.stringify(index)), "index");
  const header = new Uint8Array(HEADER_BYTES);
  header.set([...MAGIC].map((c) => c.charCodeAt(0)));
  new DataView(header.buffer).setUint32(8, indexSegment.length);

  const parts: BlobPart[] = [header, indexSegment];
  const total = photos.length * 2 + photos.filter((p) => p.original).length;
  let done = 0;
  const tick = () => onProgress?.(++done, total);
  for (const [i, p] of photos.entries()) {
    parts.push(await encryptSegment(key, p.thumb, part.thumb(i)));
    tick();
  }
  for (const [i, p] of photos.entries()) {
    parts.push(await encryptSegment(key, p.preview, part.preview(i)));
    tick();
  }
  for (const [i, p] of photos.entries()) {
    if (!p.original) continue;
    const bytes = await p.original();
    if (bytes.length !== p.size) throw new Error(`${p.name} changed size while the album was being made`);
    parts.push(await encryptSegment(key, bytes, part.original(i)));
    tick();
  }
  const blob = new Blob(parts, { type: "application/octet-stream" });
  if (blob.size !== albumFileSize(index, indexSegment.length)) throw new Error("Album layout mismatch");
  return { blob, index };
}

/** Length of the index segment, from the first 12 bytes. Rejects anything that isn't an album file. */
export function readHeader(bytes: Uint8Array): number {
  if (bytes.length < HEADER_BYTES || String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) {
    throw new Error("This isn't a Photonomi album");
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8);
}

export async function decryptIndex(key: CryptoKey, segment: Uint8Array): Promise<AlbumIndex> {
  const plain = await decryptSegment(key, segment, "index");
  return parseIndex(JSON.parse(new TextDecoder().decode(plain)));
}

const isSpan = (s: unknown): s is Span =>
  Array.isArray(s) && s.length === 2 && s.every((n) => Number.isSafeInteger(n) && n >= 0) && (s[1] as number) >= SEGMENT_OVERHEAD;

/** Check an index's shape before trusting any offset in it. */
export function parseIndex(value: unknown): AlbumIndex {
  const v = value as AlbumIndex;
  const ok =
    typeof v === "object" &&
    v !== null &&
    v.v === 1 &&
    typeof v.title === "string" &&
    (v.credit === undefined || typeof v.credit === "string") &&
    typeof v.created === "string" &&
    Array.isArray(v.photos) &&
    v.photos.every(
      (p) =>
        typeof p === "object" &&
        p !== null &&
        typeof p.name === "string" &&
        (p.taken === undefined || typeof p.taken === "string") &&
        (p.modified === undefined || typeof p.modified === "string") &&
        Number.isSafeInteger(p.width) &&
        Number.isSafeInteger(p.height) &&
        typeof p.type === "string" &&
        Number.isSafeInteger(p.size) &&
        isSpan(p.thumb) &&
        isSpan(p.preview) &&
        (p.original === undefined || isSpan(p.original)),
    );
  if (!ok) throw new Error("The album index is damaged");
  return v;
}

// ------------------------------------------------------------------ share links

/** The fragment of a share link: base64url address and key, 43 characters each. */
export function linkFragment(addressHex: string, key: Uint8Array): string {
  if (!/^[0-9a-f]{64}$/.test(addressHex)) throw new Error("Not a file address");
  if (key.length !== KEY_BYTES) throw new Error("Not an album key");
  const address = new Uint8Array(addressHex.match(/../g)!.map((h) => parseInt(h, 16)));
  return `${toBase64Url(address)}.${toBase64Url(key)}`;
}

/** Read a link's fragment (with or without "#"), or null if it isn't an album link. */
export function parseFragment(fragment: string): { address: string; key: Uint8Array<ArrayBuffer> } | null {
  const m = /^#?([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(fragment.trim());
  if (!m) return null;
  try {
    const address = Array.from(fromBase64Url(m[1]!), (b) => b.toString(16).padStart(2, "0")).join("");
    return { address, key: fromBase64Url(m[2]!) };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ payment sizing

/** Self-encryption's largest chunk. */
export const CHUNK_BYTES = 4_190_208;
/** Extra records the network estimate counted beyond the data chunks (FINDINGS.md). */
export const CHUNK_OVERHEAD = 3;
/** ant-core switches to Merkle batch payment at this many chunks. */
export const MERKLE_THRESHOLD = 64;
/** Use single payments when a Merkle batch would bill more than this many times the chunks used. */
const MAX_MERKLE_WASTE = 1.25;

export interface PaymentPlan {
  chunks: number;
  mode: "single" | "merkle";
  /** Chunks paid for: a Merkle batch is billed for the next power of two. */
  billed: number;
  /** Bytes that could be added without paying for more chunks. */
  spareBytes: number;
}

/**
 * Size of a file's first chunk. Self-encryption splits a file smaller than three
 * full chunks into three equal parts, and a larger one into full chunks from the
 * start. A first read that stops here costs one chunk fetch, not two.
 */
export function firstChunkBytes(fileSize: number): number {
  return fileSize < 3 * CHUNK_BYTES ? Math.max(1, Math.floor(fileSize / 3)) : CHUNK_BYTES;
}

export const estimateChunks = (bytes: number): number => Math.max(3, Math.ceil(bytes / CHUNK_BYTES)) + CHUNK_OVERHEAD;

const nextPowerOfTwo = (n: number): number => 2 ** Math.ceil(Math.log2(n));

/** How an upload of this size would be paid for, choosing single payment when Merkle padding would waste too much. */
export function planPayment(bytes: number): PaymentPlan {
  const single = planSinglePayment(bytes);
  const { chunks } = single;
  if (chunks < MERKLE_THRESHOLD) return single;
  const padded = nextPowerOfTwo(chunks);
  if (padded / chunks > MAX_MERKLE_WASTE) return single;
  return { chunks, mode: "merkle", billed: padded, spareBytes: spareBytes(padded, bytes) };
}

/** The same, for payers that only make single payments, such as a Family account. */
export function planSinglePayment(bytes: number): PaymentPlan {
  const chunks = estimateChunks(bytes);
  return { chunks, mode: "single", billed: chunks, spareBytes: spareBytes(chunks, bytes) };
}

const spareBytes = (billed: number, bytes: number): number => Math.max(0, (billed - CHUNK_OVERHEAD) * CHUNK_BYTES - bytes);
