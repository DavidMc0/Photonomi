import { describe, expect, it } from "vitest";
import {
  buildAlbumFile,
  CHUNK_BYTES,
  decryptIndex,
  estimateChunks,
  firstChunkBytes,
  HEADER_BYTES,
  linkFragment,
  parseFragment,
  parseIndex,
  part,
  planPayment,
  readHeader,
  type PhotoInput,
} from "../src/lib/album";
import { decryptSegment, importAlbumKey, newAlbumKey } from "../src/lib/crypto";

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);

function photo(i: number, withOriginal = true): PhotoInput {
  const original = bytes(1000 + i, 0x30 + i);
  return {
    name: `photo-${i}.jpg`,
    taken: `2024-06-0${i + 1}T12:00:00`,
    width: 4000,
    height: 3000,
    type: "image/jpeg",
    size: original.length,
    thumb: bytes(100 + i, 0x10 + i),
    preview: bytes(500 + i, 0x20 + i),
    ...(withOriginal ? { original: async () => original } : {}),
  };
}

async function readBack(blob: Blob, key: CryptoKey) {
  const all = new Uint8Array(await blob.arrayBuffer());
  const indexLength = readHeader(all.subarray(0, HEADER_BYTES));
  const index = await decryptIndex(key, all.subarray(HEADER_BYTES, HEADER_BYTES + indexLength));
  const data = HEADER_BYTES + indexLength;
  const seg = ([offset, length]: [number, number]) => all.subarray(data + offset, data + offset + length);
  return { all, index, seg };
}

describe("album file", () => {
  it("round-trips every thumbnail, preview and original", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const photos = [photo(0), photo(1), photo(2)];
    const progress: number[] = [];
    const { blob, index } = await buildAlbumFile(key, "Holiday", photos, (done) => progress.push(done));
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const back = await readBack(blob, key);
    expect(back.index).toEqual(index);
    expect(back.index.title).toBe("Holiday");
    for (const [i, p] of back.index.photos.entries()) {
      expect(await decryptSegment(key, back.seg(p.thumb), part.thumb(i))).toEqual(photos[i]!.thumb);
      expect(await decryptSegment(key, back.seg(p.preview), part.preview(i))).toEqual(photos[i]!.preview);
      expect(await decryptSegment(key, back.seg(p.original!), part.original(i))).toEqual(await photos[i]!.original!());
    }
  });

  it("puts all thumbnails first, right after the index", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const { index } = await buildAlbumFile(key, "A", [photo(0), photo(1)]);
    const [a, b] = index.photos;
    expect(a!.thumb[0]).toBe(0);
    expect(b!.thumb[0]).toBe(a!.thumb[1]);
    expect(a!.preview[0]).toBe(b!.thumb[0] + b!.thumb[1]);
  });

  it("stores an optional credit", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const { blob, index } = await buildAlbumFile(key, "A", [photo(0)], undefined, "Photos by Sam");
    expect(index.credit).toBe("Photos by Sam");
    expect((await readBack(blob, key)).index.credit).toBe("Photos by Sam");
    const { index: none } = await buildAlbumFile(key, "A", [photo(0)]);
    expect("credit" in none).toBe(false);
  });

  it("keeps originals for some photos and not others", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const photos = [photo(0), photo(1, false), photo(2)];
    const { blob, index } = await buildAlbumFile(key, "Mixed", photos);
    expect(index.photos.map((p) => Boolean(p.original))).toEqual([true, false, true]);
    const back = await readBack(blob, key);
    expect(await decryptSegment(key, back.seg(back.index.photos[2]!.original!), part.original(2))).toEqual(await photos[2]!.original!());
  });

  it("leaves originals out when asked", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const { index } = await buildAlbumFile(key, "Previews only", [photo(0, false)]);
    expect(index.photos[0]!.original).toBeUndefined();
  });

  it("refuses a wrong key, a swapped segment and a changed byte", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const { blob } = await buildAlbumFile(key, "A", [photo(0), photo(1)]);
    const back = await readBack(blob, key);
    const [p0] = back.index.photos;

    const other = await importAlbumKey(newAlbumKey());
    await expect(decryptSegment(other, back.seg(p0!.thumb), part.thumb(0))).rejects.toThrow();
    await expect(decryptSegment(key, back.seg(p0!.thumb), part.thumb(1))).rejects.toThrow();
    const changed = back.seg(p0!.thumb).slice();
    changed[20]! ^= 1;
    await expect(decryptSegment(key, changed, part.thumb(0))).rejects.toThrow();
  });

  it("refuses an original whose size changed", async () => {
    const key = await importAlbumKey(newAlbumKey());
    const p = { ...photo(0), original: async () => bytes(5, 1) };
    await expect(buildAlbumFile(key, "A", [p])).rejects.toThrow(/changed size/);
  });

  it("rejects files that aren't albums and damaged indexes", () => {
    expect(() => readHeader(new TextEncoder().encode("not an album file"))).toThrow(/isn't a Photonomi album/);
    expect(() => parseIndex({ v: 1, title: "x", created: "", photos: [{ name: "a", thumb: [0, -1] }] })).toThrow(/damaged/);
    expect(() => parseIndex(null)).toThrow(/damaged/);
  });
});

describe("share links", () => {
  const address = "0123456789abcdef".repeat(4);

  it("round-trips address and key in 87 characters", () => {
    const key = newAlbumKey();
    const fragment = linkFragment(address, key);
    expect(fragment).toHaveLength(87);
    const parsed = parseFragment(`#${fragment}`)!;
    expect(parsed.address).toBe(address);
    expect(parsed.key).toEqual(key);
  });

  it("returns null for anything else", () => {
    expect(parseFragment("")).toBeNull();
    expect(parseFragment("#hello")).toBeNull();
    expect(parseFragment(`#${"a".repeat(43)}.${"b".repeat(42)}`)).toBeNull();
  });
});

describe("planPayment", () => {
  const mb = 1_000_000;

  it("counts data chunks plus overhead, with a minimum of three data chunks", () => {
    expect(estimateChunks(1)).toBe(6);
    expect(estimateChunks(18_855_936)).toBe(8);
    expect(estimateChunks(31_426_560)).toBe(11);
  });

  it("pays singly below the Merkle threshold", () => {
    expect(planPayment(150 * mb)).toMatchObject({ mode: "single", billed: 39 });
  });

  it("uses Merkle at a power of two, with nothing wasted", () => {
    const plan = planPayment(61 * CHUNK_BYTES);
    expect(plan).toMatchObject({ chunks: 64, mode: "merkle", billed: 64, spareBytes: 0 });
  });

  it("falls back to single payment just past a power of two", () => {
    expect(planPayment(270 * mb)).toMatchObject({ chunks: 68, mode: "single", billed: 68 });
  });

  it("uses Merkle for a 1 GB album, billed as 256", () => {
    const plan = planPayment(1000 * mb);
    expect(plan).toMatchObject({ chunks: 242, mode: "merkle", billed: 256 });
    expect(plan.spareBytes).toBeGreaterThan(50 * mb);
  });
});

describe("firstChunkBytes", () => {
  it("is a third of a file smaller than three chunks", () => {
    expect(firstChunkBytes(5_633_260)).toBe(1_877_753);
  });

  it("is one full chunk for larger files, never the SDK's 4 MiB read limit", () => {
    expect(firstChunkBytes(180_000_000)).toBe(CHUNK_BYTES);
    expect(firstChunkBytes(180_000_000)).toBeLessThan(4 * 1024 * 1024);
  });
});
