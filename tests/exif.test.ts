import { describe, expect, it } from "vitest";
import { exifDate, readExif, stripGps } from "../src/lib/exif";

/** Build a JPEG with one EXIF block: orientation, date taken and (optionally) a GPS position. */
function jpeg({ le = true, gps = true, orientation = 6, xmpGps = false } = {}): Uint8Array {
  const tiff: number[] = [];
  const u16 = (v: number) => (le ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff]);
  const u32 = (v: number) => (le ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24] : [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  const entry = (tag: number, type: number, count: number, value: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...value, ...Array(4 - value.length).fill(0)];
  const str = (s: string) => [...s].map((c) => c.charCodeAt(0)).concat(0);

  // Layout: header 8, IFD0 at 8 (3 entries), Exif IFD, GPS IFD, then out-of-line values.
  const ifd0At = 8;
  const ifd0Len = 2 + 3 * 12 + 4;
  const exifAt = ifd0At + ifd0Len;
  const exifLen = 2 + 2 * 12 + 4;
  const gpsAt = exifAt + exifLen;
  const gpsLen = 2 + 2 * 12 + 4;
  const dateAt = gpsAt + gpsLen;
  const date = str("2024:06:30 20:59:15");
  const offsetAt = dateAt + date.length;
  const offset = str("+02:00");
  const latAt = offsetAt + offset.length;
  const lat = [...u32(43), ...u32(1), ...u32(28), ...u32(1), ...u32(2012), ...u32(100)];

  tiff.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(ifd0At));
  tiff.push(...u16(3), ...entry(0x0112, 3, 1, u16(orientation)), ...entry(0x8769, 4, 1, u32(exifAt)), ...entry(0x8825, 4, 1, u32(gpsAt)), ...u32(0));
  tiff.push(...u16(2), ...entry(0x9003, 2, date.length, u32(dateAt)), ...entry(0x9011, 2, offset.length, u32(offsetAt)), ...u32(0));
  if (gps) tiff.push(...u16(2), ...entry(0x0001, 2, 2, str("N")), ...entry(0x0002, 5, 3, u32(latAt)), ...u32(0));
  else tiff.push(...u16(0), ...Array(2 * 12).fill(0), ...u32(0));
  tiff.push(...date, ...offset, ...lat);

  const app1 = [...str("Exif"), 0, ...tiff];
  const segments = [0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff, ...app1];
  if (xmpGps) {
    const xmp = [...str("http://ns.adobe.com/xap/1.0/"), ...[...'<rdf:Description exif:GPSLatitude="43,28.2N" exif:GPSLongitude="3,46.6W"/>'].map((c) => c.charCodeAt(0))];
    segments.push(0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 0xff, ...xmp);
  }
  // A token scan segment and end of image.
  segments.push(0xff, 0xda, 0x00, 0x02, 0x12, 0x34, 0xff, 0xd9);
  return new Uint8Array(segments);
}

describe("readExif", () => {
  it("reads date taken with offset, orientation and GPS (little-endian)", () => {
    expect(readExif(jpeg())).toEqual({ taken: "2024-06-30T20:59:15+02:00", orientation: 6, gps: true });
  });

  it("reads big-endian EXIF the same way", () => {
    expect(readExif(jpeg({ le: false }))).toEqual({ taken: "2024-06-30T20:59:15+02:00", orientation: 6, gps: true });
  });

  it("reports no GPS when the GPS IFD has no position", () => {
    expect(readExif(jpeg({ gps: false })).gps).toBe(false);
  });

  it("finds GPS in XMP", () => {
    expect(readExif(jpeg({ gps: false, xmpGps: true })).gps).toBe(true);
  });

  it("returns only gps:false for files without EXIF", () => {
    expect(readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toEqual({ gps: false });
    expect(readExif(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toEqual({ gps: false });
  });

  it("survives truncated EXIF", () => {
    const cut = jpeg().subarray(0, 40);
    expect(() => readExif(cut)).not.toThrow();
  });
});

describe("stripGps", () => {
  it("removes the position and keeps everything else in place", () => {
    const original = jpeg({ xmpGps: true });
    const { bytes, removed } = stripGps(original);
    expect(removed).toBe(true);
    expect(bytes.length).toBe(original.length);
    expect(readExif(bytes)).toEqual({ taken: "2024-06-30T20:59:15+02:00", orientation: 6, gps: false });
    // The latitude rationals are gone from the bytes.
    const lat = [0x2b, 0, 0, 0, 1, 0, 0, 0, 0x1c, 0, 0, 0];
    const has = (b: Uint8Array) => b.some((_, i) => lat.every((v, k) => b[i + k] === v));
    expect(has(original)).toBe(true);
    expect(has(bytes)).toBe(false);
    // Image data is untouched.
    expect(Array.from(bytes.subarray(-8))).toEqual(Array.from(original.subarray(-8)));
  });

  it("blanks the network country code in a Samsung trailer", () => {
    const trailer = [...new TextEncoder().encode("Image_UTC_Data1729461413231\0\0MCC_Data338\0\0\x01SEFH")];
    const original = new Uint8Array([...jpeg({ gps: false }), ...trailer]);
    const { bytes, removed } = stripGps(original);
    expect(removed).toBe(true);
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text).toContain("MCC_Data000\0");
    expect(text).toContain("Image_UTC_Data1729461413231");
    expect(bytes.length).toBe(original.length);
    // Already blank: nothing more to do.
    expect(stripGps(bytes).removed).toBe(false);
  });

  it("leaves a file without GPS unchanged", () => {
    const original = jpeg({ gps: false });
    const { bytes, removed } = stripGps(original);
    expect(removed).toBe(false);
    expect(Array.from(bytes)).toEqual(Array.from(original));
  });

  it("doesn't modify its input", () => {
    const original = jpeg();
    const copy = original.slice();
    stripGps(original);
    expect(Array.from(original)).toEqual(Array.from(copy));
  });
});

describe("exifDate", () => {
  it("converts EXIF dates and ignores blank ones", () => {
    expect(exifDate("2024:04:14 12:00:18")).toBe("2024-04-14T12:00:18");
    expect(exifDate("2024:04:14 12:00:18", "-05:00")).toBe("2024-04-14T12:00:18-05:00");
    expect(exifDate("0000:00:00 00:00:00")).toBeUndefined();
    expect(exifDate("    :  :     :  :  ")).toBeUndefined();
    expect(exifDate(undefined)).toBeUndefined();
  });
});
