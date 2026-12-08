import { describe, expect, it } from "vitest";
import { crc32 } from "../src/lib/exif";
import type { AlbumPhoto } from "../src/lib/album";
import { SEGMENT_OVERHEAD } from "../src/lib/crypto";
import { albumZipPlan, dosDateTime, previewName, uniqueNames, ZipWriter, zipFileName } from "../src/lib/zip";

async function build(files: { name: string; bytes: Uint8Array; when?: string }[]): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const zip = new ZipWriter((b) => void parts.push(b.slice()));
  for (const f of files) await zip.add(f.name, f.bytes, f.when);
  await zip.finish();
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return out;
}

/** Read a stored zip back through its central directory, as an unzip tool would. */
function read(zip: Uint8Array): { name: string; bytes: Uint8Array; time: number; date: number }[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    expect(v.getUint16(at + 8, true) & 0x0800).toBe(0x0800);
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const bytes = zip.subarray(start, start + size);
    expect(crc32(bytes)).toBe(crc);
    out.push({ name, bytes, time: v.getUint16(at + 12, true), date: v.getUint16(at + 14, true) });
    at += 46 + nameLen;
  }
  return out;
}

describe("ZipWriter", () => {
  it("writes stored entries an unzip tool can read back", async () => {
    const a = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
    const b = new Uint8Array(70_000).map((_, i) => i % 251);
    const files = read(await build([
      { name: "IMG_1.jpg", bytes: a, when: "2024-06-30T20:59:15+02:00" },
      { name: "Café über.jpg", bytes: b },
    ]));
    expect(files.map((f) => f.name)).toEqual(["IMG_1.jpg", "Café über.jpg"]);
    expect([...files[0]!.bytes]).toEqual([...a]);
    expect(files[1]!.bytes).toEqual(b);
    expect(files[0]!.date).toBe(dosDateTime("2024-06-30T20:59:15").date);
  });

  it("writes a valid empty zip", async () => {
    expect(read(await build([]))).toEqual([]);
  });
});

describe("dosDateTime", () => {
  it("uses the wall-clock digits, ignoring any offset", () => {
    const { time, date } = dosDateTime("2024-06-30T20:59:15+02:00");
    expect(date >> 9).toBe(2024 - 1980);
    expect((date >> 5) & 15).toBe(6);
    expect(date & 31).toBe(30);
    expect(time >> 11).toBe(20);
    expect((time >> 5) & 63).toBe(59);
    expect((time & 31) * 2).toBe(14);
  });

  it("falls back to 1 Jan 1980 for missing or out-of-range dates", () => {
    const epoch = { time: 0, date: (1 << 5) | 1 };
    expect(dosDateTime()).toEqual(epoch);
    expect(dosDateTime("1975-01-01T00:00:00")).toEqual(epoch);
    expect(dosDateTime("not a date")).toEqual(epoch);
  });
});

describe("uniqueNames", () => {
  it("numbers repeats, ignoring case, and strips path separators", () => {
    expect(uniqueNames(["a.jpg", "A.JPG", "a.jpg", "b", "b", "x/y.jpg", ""])).toEqual([
      "a.jpg",
      "A (2).JPG",
      "a (3).jpg",
      "b",
      "b (2)",
      "x_y.jpg",
      "photo",
    ]);
  });
});

describe("zipFileName", () => {
  it("makes a safe file name from the title", () => {
    expect(zipFileName("Summer: 2026 / Skye")).toBe("Summer 2026 Skye.zip");
    expect(zipFileName("  ")).toBe("Photonomi album.zip");
  });
});

describe("albumZipPlan", () => {
  const photo = (over: Partial<AlbumPhoto>): AlbumPhoto => ({ name: "a.jpg", width: 1, height: 1, type: "image/jpeg", size: 5000, thumb: [0, 10], preview: [10, 2000], ...over });

  it("takes originals where included and previews elsewhere, with unique names", async () => {
    const { items, size, previews } = albumZipPlan([
      photo({ name: "a.jpg", original: [0, 5028], taken: "2024-06-30T20:59:15+02:00" }),
      photo({ name: "a.png" }),
      photo({ name: "a (preview).jpg", original: [0, 5028] }),
    ]);
    // The PNG has no original, so it becomes "a (preview).jpg", and the later photo already named that gets "(2)".
    expect(items.map((i) => [i.name, i.original, i.size])).toEqual([
      ["a.jpg", true, 5000],
      ["a (preview).jpg", false, 2000 - SEGMENT_OVERHEAD],
      ["a (preview) (2).jpg", true, 5000],
    ]);
    expect(items[0]!.when).toBe("2024-06-30T20:59:15+02:00");
    expect(previews).toBe(1);

    // The estimate matches the zip actually written.
    const parts: Uint8Array[] = [];
    const zip = new ZipWriter((b) => void parts.push(b));
    for (const it of items) await zip.add(it.name, new Uint8Array(it.size), it.when);
    await zip.finish();
    expect(parts.reduce((n, p) => n + p.length, 0)).toBe(size);
  });

  it("names previews as JPEGs", () => {
    expect(previewName("IMG_1.HEIC")).toBe("IMG_1 (preview).jpg");
    expect(previewName("noext")).toBe("noext (preview).jpg");
  });
});
