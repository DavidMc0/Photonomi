/**
 * Just enough EXIF for Photonomi: when a JPEG was taken, how it's rotated, and
 * whether it records a location, plus removing that location from an original.
 *
 * Thumbnails and previews are re-encoded from pixels and carry no metadata at
 * all; this module is only needed for originals, which are otherwise uploaded
 * byte for byte.
 */

export interface ExifInfo {
  /** "2024-04-14T12:00:18", with "+02:00" appended when the camera recorded its offset. */
  taken?: string;
  /** EXIF orientation, 1–8. Browsers apply it when decoding. */
  orientation?: number;
  /** The file records a GPS position (in EXIF or XMP). */
  gps: boolean;
}

const TAG_ORIENTATION = 0x0112;
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;
const TAG_DATE_TAKEN = 0x9003;
const TAG_OFFSET_TAKEN = 0x9011;
/** GPS tags that place the photo: latitude, longitude, altitude, destination, area. */
const GPS_POSITION_TAGS = new Set([0x02, 0x04, 0x06, 0x14, 0x16, 0x1c]);

const TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

interface Entry {
  tag: number;
  type: number;
  count: number;
  /** Absolute position of the 12-byte entry. */
  at: number;
  /** Absolute position of the value: inside the entry when it fits in 4 bytes. */
  value: number;
  /** Value length in bytes. */
  size: number;
}

interface Tiff {
  view: DataView;
  /** Absolute position of the TIFF header. */
  base: number;
  /** End of the APP1 segment, so reads never run past it. */
  end: number;
  le: boolean;
}

const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPngBytes = (bytes: Uint8Array): boolean => PNG_SIGNATURE.every((b, i) => bytes[i] === b);

/** PNG chunks: [type, absolute start of the chunk (its length field), data length]. */
function pngChunks(bytes: Uint8Array): [string, number, number][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: [string, number, number][] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (at + 12 + length > bytes.length) break;
    out.push([type, at, length]);
    if (type === "IEND") break;
    at += 12 + length;
  }
  return out;
}

function tiffAt(view: DataView, base: number, end: number): Tiff | null {
  if (base + 8 > end) return null;
  const order = view.getUint16(base);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const le = order === 0x4949;
  return view.getUint16(base + 2, le) === 42 ? { view, base, end, le } : null;
}

/**
 * Every EXIF block in the file: APP1 segments in a JPEG, eXIf chunks in a PNG.
 * MPO files (some Sony cameras) hold a second image with its own EXIF after the
 * first, so this scans the whole JPEG. FF E1 can't occur inside compressed image
 * data, where FF is always followed by 00.
 */
function exifSegments(bytes: Uint8Array): Tiff[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (isPngBytes(bytes)) {
    return pngChunks(bytes)
      .filter(([type]) => type === "eXIf")
      .map(([, at, length]) => tiffAt(view, at + 8, at + 8 + length))
      .filter((t): t is Tiff => t !== null);
  }
  const found: Tiff[] = [];
  for (let i = 0; i + 18 < bytes.length; i++) {
    if (bytes[i] !== 0xff || bytes[i + 1] !== 0xe1) continue;
    if (!EXIF_ID.every((b, k) => bytes[i + 4 + k] === b)) continue;
    const end = Math.min(bytes.length, i + 2 + view.getUint16(i + 2));
    const t = tiffAt(view, i + 10, end);
    if (!t) continue;
    found.push(t);
    i = end - 1;
  }
  return found;
}

function readIfd(t: Tiff, offset: number): Entry[] {
  const start = t.base + offset;
  if (offset < 8 || start + 2 > t.end) return [];
  const count = t.view.getUint16(start, t.le);
  const entries: Entry[] = [];
  for (let n = 0; n < count; n++) {
    const at = start + 2 + n * 12;
    if (at + 12 > t.end) break;
    const type = t.view.getUint16(at + 2, t.le);
    const valueCount = t.view.getUint32(at + 4, t.le);
    const size = (TYPE_SIZES[type] ?? 1) * valueCount;
    const value = size <= 4 ? at + 8 : t.base + t.view.getUint32(at + 8, t.le);
    if (value + size > t.end) continue;
    entries.push({ tag: t.view.getUint16(at, t.le), type, count: valueCount, at, value, size });
  }
  return entries;
}

function ascii(t: Tiff, e: Entry | undefined): string | undefined {
  if (!e || e.type !== 2) return undefined;
  let s = "";
  for (let i = 0; i < e.size; i++) {
    const c = t.view.getUint8(e.value + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim() || undefined;
}

function short(t: Tiff, e: Entry | undefined): number | undefined {
  if (!e) return undefined;
  if (e.type === 3) return t.view.getUint16(e.value, t.le);
  if (e.type === 4) return t.view.getUint32(e.value, t.le);
  return undefined;
}

const pointer = (t: Tiff, entries: Entry[], tag: number) => short(t, entries.find((e) => e.tag === tag));

/** "2024:04:14 12:00:18" → "2024-04-14T12:00:18". Blank or zeroed camera dates read as undefined. */
export function exifDate(raw: string | undefined, offset?: string): string | undefined {
  const m = raw && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw);
  if (!m || m[1] === "0000") return undefined;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  return offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? iso + offset : iso;
}

function xmpHasGps(bytes: Uint8Array): boolean {
  return xmpGpsRanges(bytes).length > 0;
}

/**
 * Byte ranges of GPS values in XMP, e.g. exif:GPSLatitude="…" or
 * <exif:GPSLatitude>…</…>, wherever the XMP sits: a JPEG APP1 segment, a PNG
 * iTXt chunk, or a second image inside the file. The pattern is specific
 * enough that compressed image data won't match it by chance.
 */
function xmpGpsRanges(bytes: Uint8Array): [number, number][] {
  const ranges: [number, number][] = [];
  const text = latin1(bytes, 0, bytes.length);
  const re = /exif:GPS(?:Latitude|Longitude|Altitude|DestLatitude|DestLongitude|AreaInformation)\w*(?:="([^"]*)"|>([^<]*)<)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const value = m[1] ?? m[2] ?? "";
    if (!value.trim()) continue;
    const valueAt = m.index + m[0].length - value.length - 1;
    ranges.push([valueAt, valueAt + value.length]);
  }
  return ranges;
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let s = "";
  for (let i = start; i < end; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 0x8000)));
  return s;
}

/** Read the first EXIF block. Pass the file's first 256 KB or so; EXIF sits at the start. */
export function readExif(bytes: Uint8Array): ExifInfo {
  const [t] = exifSegments(bytes);
  const info: ExifInfo = { gps: xmpHasGps(bytes) };
  if (!t) return info;
  const ifd0 = readIfd(t, t.view.getUint32(t.base + 4, t.le));
  const orientation = short(t, ifd0.find((e) => e.tag === TAG_ORIENTATION));
  if (orientation && orientation >= 1 && orientation <= 8) info.orientation = orientation;
  const exifAt = pointer(t, ifd0, TAG_EXIF_IFD);
  if (exifAt) {
    const exif = readIfd(t, exifAt);
    const taken = exifDate(
      ascii(t, exif.find((e) => e.tag === TAG_DATE_TAKEN)),
      ascii(t, exif.find((e) => e.tag === TAG_OFFSET_TAKEN)),
    );
    if (taken) info.taken = taken;
  }
  const gpsAt = pointer(t, ifd0, TAG_GPS_IFD);
  if (gpsAt && readIfd(t, gpsAt).some((e) => GPS_POSITION_TAGS.has(e.tag))) info.gps = true;
  return info;
}

/**
 * A copy of a JPEG with its location removed: every GPS IFD is emptied (entries
 * and their values zeroed), XMP GPS values blanked, and the mobile network
 * country code in Samsung's trailer set to 000. Byte offsets don't move, so the
 * image data and every other tag stay exactly as they were.
 */
export function stripGps(bytes: Uint8Array): { bytes: Uint8Array<ArrayBuffer>; removed: boolean } {
  const out = new Uint8Array(bytes);
  let removed = false;
  for (const t of exifSegments(out)) {
    const ifd0 = readIfd(t, t.view.getUint32(t.base + 4, t.le));
    const gpsAt = pointer(t, ifd0, TAG_GPS_IFD);
    if (!gpsAt) continue;
    const entries = readIfd(t, gpsAt);
    if (entries.length === 0) continue;
    for (const e of entries) if (e.value !== e.at + 8) out.fill(0, e.value, e.value + e.size);
    const start = t.base + gpsAt;
    // Count, entries and next-IFD pointer: an IFD with no entries and no successor.
    out.fill(0, start, Math.min(t.end, start + 2 + entries.length * 12 + 4));
    removed = true;
  }
  for (const [from, to] of xmpGpsRanges(out)) {
    out.fill(0x20, from, to);
    removed = true;
  }
  for (const [from, to] of samsungMccRanges(out)) {
    out.fill(0x30, from, to);
    removed = true;
  }
  // PNG chunks carry a CRC of their contents; refresh it for any chunk changed.
  if (removed && isPngBytes(out)) {
    const view = new DataView(out.buffer);
    for (const [type, at, length] of pngChunks(out)) {
      if (type === "IDAT") continue;
      view.setUint32(at + 8 + length, crc32(out.subarray(at + 4, at + 8 + length)));
    }
  }
  return { bytes: out, removed };
}

let crcTable: Uint32Array | undefined;

/** CRC-32 as used by PNG (and zip). */
export function crc32(bytes: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let crc = 0xffffffff;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const MCC_TAG = [..."MCC_Data"].map((c) => c.charCodeAt(0));

/**
 * Samsung phones append a trailer after the image with a "MCC_Data" record: the
 * mobile country code of the network the phone was on (e.g. "338"), which gives
 * away the country. Returns the byte ranges of its digits, unless already 000.
 */
function samsungMccRanges(bytes: Uint8Array): [number, number][] {
  const ranges: [number, number][] = [];
  const from = Math.max(0, bytes.length - 1024 * 1024);
  for (let i = from; i + MCC_TAG.length < bytes.length; i++) {
    if (!MCC_TAG.every((c, k) => bytes[i + k] === c)) continue;
    let end = i + MCC_TAG.length;
    while (end < bytes.length && end - i - MCC_TAG.length < 4 && bytes[end]! >= 0x30 && bytes[end]! <= 0x39) end++;
    const start = i + MCC_TAG.length;
    if (end > start && bytes.subarray(start, end).some((b) => b !== 0x30)) ranges.push([start, end]);
  }
  return ranges;
}
