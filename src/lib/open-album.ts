/**
 * Reading an album file by range. The first read takes up to one maximum range
 * from the start of the file, which usually covers the header, the index and
 * every thumbnail, so the grid appears after one network fetch.
 */
import { decryptIndex, HEADER_BYTES, part, readHeader, type AlbumIndex, type Span } from "./album";
import { decryptSegment, importAlbumKey } from "./crypto";

/** What the viewer needs from a file reader (the SDK's PublicFileReader fits). */
export interface RangeReader {
  readonly size: number;
  read(start: number, length: number): Promise<Uint8Array>;
}

/** The link's key didn't open the album: a mistyped or truncated link. */
export class WrongKeyError extends Error {
  constructor() {
    super("This link's key doesn't open the album. Check that the whole link was copied.");
    this.name = "WrongKeyError";
  }
}

/**
 * Split [start, start + length) into reads that end on multiples of `max`. With
 * `max` set to the file's chunk size, each read fetches exactly one chunk.
 */
export function pieces(start: number, length: number, max: number): [number, number][] {
  const out: [number, number][] = [];
  const end = start + length;
  for (let at = start; at < end; ) {
    const next = Math.min(end, (Math.floor(at / max) + 1) * max);
    out.push([at, next - at]);
    at = next;
  }
  return out;
}

/** Read a byte range of any size, a few pieces at a time. */
export async function readSpan(reader: RangeReader, start: number, length: number, max: number, concurrency = 4, onPiece?: (done: number, total: number) => void): Promise<Uint8Array> {
  const list = pieces(start, length, max);
  const out = new Uint8Array(length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < list.length) {
      const [at, len] = list[next++]!;
      const bytes = await reader.read(at, len);
      if (bytes.length !== len) throw new Error("The network returned a short read");
      out.set(bytes, at - start);
      onPiece?.(++done, list.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return out;
}

export interface OpenAlbum {
  index: AlbumIndex;
  key: CryptoKey;
  reader: RangeReader;
  /** Absolute position of the data area. */
  dataStart: number;
  /** Bytes [0, head.length) of the file, from the first read. */
  head: Uint8Array;
  /** Largest single read. */
  maxRead: number;
}

/** `firstRead` defaults to `maxRead`; the viewer passes the first chunk's size so the first read fetches one chunk. */
export async function openAlbum(reader: RangeReader, rawKey: Uint8Array, maxRead: number, firstRead = maxRead): Promise<OpenAlbum> {
  const key = await importAlbumKey(rawKey);
  let head = await reader.read(0, Math.min(reader.size, maxRead, firstRead));
  const indexLength = readHeader(head);
  const dataStart = HEADER_BYTES + indexLength;
  if (dataStart > reader.size) throw new Error("The album file is incomplete");
  if (dataStart > head.length) {
    const rest = await readSpan(reader, head.length, dataStart - head.length, maxRead);
    const joined = new Uint8Array(dataStart);
    joined.set(head);
    joined.set(rest, head.length);
    head = joined;
  }
  let index: AlbumIndex;
  try {
    index = await decryptIndex(key, head.subarray(HEADER_BYTES, dataStart));
  } catch (err) {
    if (err instanceof Error && err.message === "The album index is damaged") throw err;
    throw new WrongKeyError();
  }
  return { index, key, reader, dataStart, head, maxRead };
}

/** Bytes of one segment, from the first read when it's there, otherwise from the network. */
export async function readSegment(album: OpenAlbum, [offset, length]: Span, onPiece?: (done: number, total: number) => void): Promise<Uint8Array> {
  const start = album.dataStart + offset;
  if (start + length > album.reader.size) throw new Error("The album file is incomplete");
  if (start + length <= album.head.length) return album.head.subarray(start, start + length);
  return readSpan(album.reader, start, length, album.maxRead, 4, onPiece);
}

/** The data-area span covering every thumbnail (they're stored together, first). */
export function thumbnailsSpan(index: AlbumIndex): Span | null {
  if (!index.photos.length) return null;
  const start = Math.min(...index.photos.map((p) => p.thumb[0]));
  const end = Math.max(...index.photos.map((p) => p.thumb[0] + p.thumb[1]));
  return [start, end - start];
}

/** Every thumbnail's plain bytes, in index order, with at most one extra network read. */
export async function readThumbnails(album: OpenAlbum): Promise<Uint8Array[]> {
  const span = thumbnailsSpan(album.index);
  if (!span) return [];
  const region = await readSegment(album, span);
  return Promise.all(
    album.index.photos.map((p, i) => decryptSegment(album.key, region.subarray(p.thumb[0] - span[0], p.thumb[0] - span[0] + p.thumb[1]), part.thumb(i))),
  );
}

export async function readPreview(album: OpenAlbum, i: number): Promise<Uint8Array> {
  const photo = album.index.photos[i];
  if (!photo) throw new Error("No such photo");
  return decryptSegment(album.key, await readSegment(album, photo.preview), part.preview(i));
}

export async function readOriginal(album: OpenAlbum, i: number, onPiece?: (done: number, total: number) => void): Promise<Uint8Array> {
  const photo = album.index.photos[i];
  if (!photo?.original) throw new Error("This album doesn't include originals");
  return decryptSegment(album.key, await readSegment(album, photo.original, onPiece), part.original(i));
}
