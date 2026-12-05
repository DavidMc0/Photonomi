import { describe, expect, it } from "vitest";
import { buildAlbumFile, type PhotoInput } from "../src/lib/album";
import { importAlbumKey, newAlbumKey } from "../src/lib/crypto";
import { openAlbum, pieces, readOriginal, readPreview, readSpan, readThumbnails, WrongKeyError, type RangeReader } from "../src/lib/open-album";

const fill = (n: number, v: number) => new Uint8Array(n).fill(v);

function photo(i: number, thumbSize = 3000): PhotoInput {
  const original = fill(20_000 + i, 0x40 + i);
  return {
    name: `p${i}.jpg`,
    width: 10,
    height: 10,
    type: "image/jpeg",
    size: original.length,
    thumb: fill(thumbSize, 0x10 + i),
    preview: fill(9000 + i, 0x20 + i),
    original: async () => original,
  };
}

/** A reader over an in-memory file that records every read. */
function memoryReader(file: Uint8Array): RangeReader & { reads: [number, number][] } {
  const reads: [number, number][] = [];
  return {
    size: file.length,
    reads,
    async read(start, length) {
      reads.push([start, length]);
      return file.slice(start, Math.min(file.length, start + length));
    },
  };
}

async function makeAlbum(photos: PhotoInput[]) {
  const raw = newAlbumKey();
  const { blob } = await buildAlbumFile(await importAlbumKey(raw), "Test album", photos);
  return { raw, file: new Uint8Array(await blob.arrayBuffer()) };
}

describe("pieces", () => {
  it("splits a range into reads of at most max bytes", () => {
    expect(pieces(10, 25, 10)).toEqual([[10, 10], [20, 10], [30, 5]]);
    expect(pieces(0, 5, 10)).toEqual([[0, 5]]);
    expect(pieces(0, 0, 10)).toEqual([]);
  });

  it("ends every read on a multiple of max, so no read crosses a chunk boundary", () => {
    expect(pieces(5, 20, 10)).toEqual([[5, 5], [10, 10], [20, 5]]);
    expect(pieces(12, 3, 10)).toEqual([[12, 3]]);
  });
});

describe("readSpan", () => {
  it("reassembles pieces read concurrently", async () => {
    const file = Uint8Array.from({ length: 1000 }, (_, i) => i & 0xff);
    const reader = memoryReader(file);
    expect(await readSpan(reader, 100, 750, 64)).toEqual(file.slice(100, 850));
    expect(reader.reads.every(([, len]) => len <= 64)).toBe(true);
  });
});

describe("openAlbum", () => {
  it("opens the index and every thumbnail with one read when they fit", async () => {
    const photos = [photo(0), photo(1), photo(2)];
    const { raw, file } = await makeAlbum(photos);
    const reader = memoryReader(file);
    const album = await openAlbum(reader, raw, 64 * 1024);
    expect(album.index.title).toBe("Test album");
    const thumbs = await readThumbnails(album);
    expect(thumbs).toEqual(photos.map((p) => p.thumb));
    expect(reader.reads).toEqual([[0, 64 * 1024]]);
  });

  it("reads past the first range when the index and thumbnails don't fit", async () => {
    const photos = [photo(0, 40_000), photo(1, 40_000)];
    const { raw, file } = await makeAlbum(photos);
    const reader = memoryReader(file);
    const album = await openAlbum(reader, raw, 16 * 1024);
    expect(await readThumbnails(album)).toEqual(photos.map((p) => p.thumb));
    expect(reader.reads.length).toBeGreaterThan(1);
  });

  it("reads previews and originals", async () => {
    const photos = [photo(0), photo(1)];
    const { raw, file } = await makeAlbum(photos);
    const album = await openAlbum(memoryReader(file), raw, 8 * 1024);
    expect(await readPreview(album, 1)).toEqual(photos[1]!.preview);
    const progress: number[] = [];
    expect(await readOriginal(album, 0, (done) => progress.push(done))).toEqual(await photos[0]!.original!());
    expect(progress.length).toBeGreaterThan(1);
  });

  it("reports a wrong key as WrongKeyError", async () => {
    const { file } = await makeAlbum([photo(0)]);
    await expect(openAlbum(memoryReader(file), newAlbumKey(), 64 * 1024)).rejects.toBeInstanceOf(WrongKeyError);
  });

  it("rejects a file that isn't an album", async () => {
    await expect(openAlbum(memoryReader(new TextEncoder().encode("hello world, not an album")), newAlbumKey(), 1024)).rejects.toThrow(/isn't a Photonomi album/);
  });

  it("rejects a truncated album", async () => {
    const { raw, file } = await makeAlbum([photo(0)]);
    const album = await openAlbum(memoryReader(file.slice(0, file.length - 100)), raw, 64 * 1024);
    await expect(readOriginal(album, 0)).rejects.toThrow(/incomplete/);
  });
});
