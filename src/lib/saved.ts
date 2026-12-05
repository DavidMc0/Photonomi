/**
 * Private uploads made from this browser by the round-trip test. The DataMap is
 * the only way to read a private file back, so it is saved the moment an upload
 * finishes. Kept in localStorage only: it never leaves this browser.
 */
export interface SavedPrivateUpload {
  name: string;
  size: number;
  contentType: string;
  /** Canonical MessagePack DataMap, standard base64. */
  dataMap: string;
  /** SHA-256 of the original bytes, hex, to check a read-back against. */
  sha256: string;
  /** ISO date of the upload. */
  date: string;
  costAtto?: string;
  tx?: string;
}

const KEY = "photonomi.private-uploads";
const MAX_SAVED = 50;

const isSaved = (u: unknown): u is SavedPrivateUpload => {
  const v = u as SavedPrivateUpload;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.name === "string" &&
    Number.isSafeInteger(v.size) &&
    typeof v.contentType === "string" &&
    typeof v.dataMap === "string" &&
    v.dataMap.length > 0 &&
    typeof v.sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(v.sha256) &&
    typeof v.date === "string" &&
    (v.costAtto === undefined || typeof v.costAtto === "string") &&
    (v.tx === undefined || typeof v.tx === "string")
  );
};

/** Newest first. Unreadable or malformed storage reads as empty. */
export function loadSaved(): SavedPrivateUpload[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(isSaved) : [];
  } catch {
    return [];
  }
}

/**
 * Albums made in this browser. The link holds the album key, so this list is
 * as sensitive as the albums themselves; it stays in localStorage.
 */
export interface SavedAlbum {
  title: string;
  link: string;
  photos: number;
  size: number;
  /** ISO date of the upload. */
  date: string;
}

const ALBUMS_KEY = "photonomi.albums";

const isSavedAlbum = (u: unknown): u is SavedAlbum => {
  const v = u as SavedAlbum;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.title === "string" &&
    typeof v.link === "string" &&
    /^https?:\/\//.test(v.link) &&
    Number.isSafeInteger(v.photos) &&
    Number.isSafeInteger(v.size) &&
    typeof v.date === "string"
  );
};

export function loadAlbums(): SavedAlbum[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(ALBUMS_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(isSavedAlbum) : [];
  } catch {
    return [];
  }
}

export function saveAlbum(album: SavedAlbum): boolean {
  const list = [album, ...loadAlbums().filter((a) => a.link !== album.link)].slice(0, MAX_SAVED);
  try {
    localStorage.setItem(ALBUMS_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** Add to the front, replacing an earlier entry with the same DataMap. Returns false if storage refused it. */
export function savePrivateUpload(upload: SavedPrivateUpload): boolean {
  const list = [upload, ...loadSaved().filter((u) => u.dataMap !== upload.dataMap)].slice(0, MAX_SAVED);
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}
