/**
 * A minimal zip writer for the whole-album download. Photos are stored, not
 * compressed (JPEGs don't shrink), one at a time, and each piece goes straight
 * to a sink, so only one photo is held at once when the sink writes to disk.
 *
 * No Zip64: an album file is at most 1 GB, well under the 4 GiB limit of plain zip.
 */
import type { AlbumPhoto } from "./album";
import { SEGMENT_OVERHEAD } from "./crypto";
import { crc32 } from "./exif";

export type Sink = (bytes: Uint8Array) => Promise<void> | void;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const VERSION = 20; // 2.0: enough for stored entries.
const UTF8 = 0x0800; // General purpose flag bit 11: names are UTF-8.
const LIMIT = 0xffffffff;

interface Entry {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

export class ZipWriter {
  private readonly entries: Entry[] = [];
  private offset = 0;

  constructor(private readonly sink: Sink) {}

  /** Add one file. `when` is "YYYY-MM-DDTHH:MM:SS…" local wall-clock time, or undefined for none. */
  async add(name: string, bytes: Uint8Array, when?: string): Promise<void> {
    const encoded = new TextEncoder().encode(name);
    const { time, date } = dosDateTime(when);
    const entry: Entry = { name: encoded, crc: crc32(bytes), size: bytes.length, offset: this.offset, time, date };
    if (this.offset + 30 + encoded.length + bytes.length > LIMIT) throw new Error("The album is too large for a zip file.");

    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, LOCAL, true);
    head.setUint16(4, VERSION, true);
    head.setUint16(6, UTF8, true);
    head.setUint16(8, 0, true); // stored
    head.setUint16(10, time, true);
    head.setUint16(12, date, true);
    head.setUint32(14, entry.crc, true);
    head.setUint32(18, bytes.length, true);
    head.setUint32(22, bytes.length, true);
    head.setUint16(26, encoded.length, true);
    head.setUint16(28, 0, true);
    await this.write(new Uint8Array(head.buffer));
    await this.write(encoded);
    await this.write(bytes);
    this.entries.push(entry);
  }

  /** Write the central directory. The zip is complete once this resolves. */
  async finish(): Promise<void> {
    const start = this.offset;
    for (const e of this.entries) {
      const rec = new DataView(new ArrayBuffer(46));
      rec.setUint32(0, CENTRAL, true);
      rec.setUint16(4, VERSION, true); // made by
      rec.setUint16(6, VERSION, true); // needed
      rec.setUint16(8, UTF8, true);
      rec.setUint16(10, 0, true);
      rec.setUint16(12, e.time, true);
      rec.setUint16(14, e.date, true);
      rec.setUint32(16, e.crc, true);
      rec.setUint32(20, e.size, true);
      rec.setUint32(24, e.size, true);
      rec.setUint16(28, e.name.length, true);
      // Extra, comment, disk, internal and external attributes stay 0.
      rec.setUint32(42, e.offset, true);
      await this.write(new Uint8Array(rec.buffer));
      await this.write(e.name);
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, END, true);
    end.setUint16(8, this.entries.length, true);
    end.setUint16(10, this.entries.length, true);
    end.setUint32(12, this.offset - start, true);
    end.setUint32(16, start, true);
    await this.write(new Uint8Array(end.buffer));
  }

  private async write(bytes: Uint8Array): Promise<void> {
    await this.sink(bytes);
    this.offset += bytes.length;
  }
}

/** Zip's MS-DOS time and date fields, from local wall-clock digits. Before 1980 or unknown: 1 Jan 1980. */
export function dosDateTime(when?: string): { time: number; date: number } {
  const m = when ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(when) : null;
  if (!m) return { time: 0, date: (1 << 5) | 1 };
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  if (y < 1980 || y > 2107) return { time: 0, date: (1 << 5) | 1 };
  return { time: (h << 11) | (mi << 5) | (s >> 1), date: ((y - 1980) << 9) | (mo << 5) | d };
}

/** Make names unique within the zip: "a.jpg", "a (2).jpg", … Case-insensitive, as on Windows and macOS. */
export function uniqueNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const clean = name.replace(/[/\\]/g, "_") || "photo";
    const dot = clean.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""];
    let candidate = clean;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** A safe zip file name from an album title. */
export function zipFileName(title: string): string {
  const clean = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
  return `${clean || "Photonomi album"}.zip`;
}

export interface ZipItem {
  /** The photo's index in the album. */
  index: number;
  /** Its name in the zip. */
  name: string;
  /** Bytes it adds to the zip (not counting headers). */
  size: number;
  /** The original when the album has it, otherwise the preview. */
  original: boolean;
  /** Local wall-clock time for the zip entry, if known. */
  when?: string;
}

/** Bytes of zip headers per entry, besides its name: local header plus central record. */
const ENTRY_OVERHEAD = 30 + 46;

/** What the zip holds for each photo: its original if the album includes it, otherwise its preview. */
export function albumZipPlan(photos: readonly AlbumPhoto[]): { items: ZipItem[]; size: number; previews: number } {
  const names = uniqueNames(photos.map((p) => (p.original ? p.name : previewName(p.name))));
  const items = photos.map((p, index): ZipItem => {
    const when = p.taken ?? localWallClock(p.modified);
    return {
      index,
      name: names[index]!,
      size: p.original ? p.size : p.preview[1] - SEGMENT_OVERHEAD,
      original: Boolean(p.original),
      ...(when ? { when } : {}),
    };
  });
  const size = items.reduce((n, it) => n + it.size + ENTRY_OVERHEAD + 2 * new TextEncoder().encode(it.name).length, 22);
  return { items, size, previews: items.filter((it) => !it.original).length };
}

/** "IMG_1.HEIC" → "IMG_1 (preview).jpg": previews are always JPEG. */
export function previewName(name: string): string {
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name} (preview).jpg`;
}

/** An ISO time (UTC) as "YYYY-MM-DDTHH:MM:SS" in this time zone. */
function localWallClock(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
