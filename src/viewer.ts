/**
 * Album viewer: read the address and key from the link's fragment, open the
 * album file by range, show the grid, open previews, download originals.
 */
import { SDK_LIMITS, type ProgressEvent } from "@withautonomi/ant-browser-sdk";
import { parseFragment, type AlbumPhoto } from "./lib/album";
import { describeError, getClient } from "./lib/client";
import { formatBytes } from "./lib/format";
import { openAlbum, readOriginal, readPreview, readThumbnails, WrongKeyError, type OpenAlbum } from "./lib/open-album";
import { $, applyState, setText } from "./lib/ui";

const root = $("v");
const box = $<HTMLDialogElement>("v-box");
const boxImg = $<HTMLImageElement>("v-img");

let album: OpenAlbum | null = null;
let thumbUrls: string[] = [];
/** Decrypted previews, by photo index. Kept so going back and forth is instant. */
const previews = new Map<number, Promise<string>>();
let current = -1;

function setState(state: "loading" | "album" | "error" | "nolink"): void {
  applyState(root, state);
}

// ------------------------------------------------------------------ open

async function open(): Promise<void> {
  // A trailing "/N" names a photo; base64url never contains "/".
  const link = parseFragment(location.hash.split("/")[0] ?? "");
  if (!link) {
    setText($("v-title"), "No album in this link");
    setText($("v-error"), "A Photonomi album link ends in # followed by a long code. Check that the whole link was copied.");
    setState("nolink");
    return;
  }
  setState("loading");
  setText($("v-title"), "Opening album…");
  const t0 = performance.now();
  try {
    setStatus("Connecting to Autonomi…");
    const client = await getClient(onProgress);
    const t1 = performance.now();
    setStatus("Fetching the album…");
    const reader = await client.openFile(link.address);
    album = await openAlbum(reader, link.key, SDK_LIMITS.maxRangeBytes);
    showHeader(album);
    setStatus("Decrypting photos…");
    const thumbs = await readThumbnails(album);
    thumbUrls = thumbs.map((b) => URL.createObjectURL(new Blob([b as Uint8Array<ArrayBuffer>], { type: "image/jpeg" })));
    renderGrid(album.index.photos);
    setState("album");
    const t2 = performance.now();
    const timing = $("v-timing");
    timing.hidden = false;
    setText(timing, `Opened in ${secs(t2 - t0)} (connecting ${secs(t1 - t0)}, album ${secs(t2 - t1)}).`);
    openFromHash();
  } catch (err) {
    showError(err);
  }
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function setStatus(status: string): void {
  setText($("v-status"), status);
  setText($("v-detail"), "");
}

function onProgress(e: ProgressEvent): void {
  if (e.status === "running" && root.dataset.state === "loading") setText($("v-detail"), e.message);
}

function showHeader(a: OpenAlbum): void {
  const { title, photos } = a.index;
  setText($("v-title"), title);
  document.title = `${title} · Photonomi`;
  const dates = photos.map((p) => p.taken?.slice(0, 10)).filter((d): d is string => Boolean(d)).sort();
  const span = dates.length ? dateRange(dates[0]!, dates[dates.length - 1]!) : "";
  setText($("v-meta"), [`${photos.length} ${photos.length === 1 ? "photo" : "photos"}`, span].filter(Boolean).join(" · "));
}

function dateRange(from: string, to: string): string {
  const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`;
}

function showError(err: unknown): void {
  let text: string;
  if (err instanceof WrongKeyError) text = err.message;
  else {
    const info = describeError(err);
    text = info.connection
      ? "Your browser couldn't connect to Autonomi. Networks that block UDP traffic, like some offices and VPNs, can cause this. Try another network."
      : `The album couldn't be opened: ${info.message}`;
  }
  setText($("v-title"), "Couldn't open the album");
  setText($("v-error"), text);
  setState("error");
}

$("v-retry").addEventListener("click", () => void open());

// ------------------------------------------------------------------ grid

function renderGrid(photos: AlbumPhoto[]): void {
  $("v-grid").replaceChildren(
    ...photos.map((p, i) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tile";
      button.setAttribute("aria-label", `Open ${p.name}`);
      const img = document.createElement("img");
      img.src = thumbUrls[i]!;
      img.alt = p.name;
      img.loading = "lazy";
      button.append(img);
      button.addEventListener("click", () => show(i));
      li.append(button);
      return li;
    }),
  );
}

// ------------------------------------------------------------------ lightbox

function preview(i: number): Promise<string> {
  let p = previews.get(i);
  if (!p && album) {
    p = readPreview(album, i).then((b) => URL.createObjectURL(new Blob([b as Uint8Array<ArrayBuffer>], { type: "image/jpeg" })));
    p.catch(() => previews.delete(i));
    previews.set(i, p);
  }
  return p ?? Promise.reject(new Error("No album open"));
}

function show(i: number): void {
  if (!album) return;
  const photos = album.index.photos;
  current = (i + photos.length) % photos.length;
  const photo = photos[current]!;
  // The thumbnail shows at once, sharpened by the preview when it arrives.
  boxImg.src = thumbUrls[current]!;
  boxImg.alt = photo.name;
  const when = photo.taken ? new Date(photo.taken.slice(0, 19)).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  setText($("v-caption"), [photo.name, when].filter(Boolean).join(" · "));
  const dl = $<HTMLButtonElement>("v-original");
  dl.hidden = !photo.original;
  dl.disabled = false;
  setText(dl, photo.original ? `Download original (${formatBytes(photo.size, { compact: true })})` : "");
  setText($("v-dl-status"), "");
  history.replaceState(null, "", `#${location.hash.slice(1).split("/")[0]}/${current + 1}`);
  if (!box.open) box.showModal();

  const status = $("v-img-status");
  const shown = current;
  const slow = setTimeout(() => {
    if (current === shown) {
      status.hidden = false;
      setText(status, "Loading the full-size preview…");
    }
  }, 400);
  preview(shown).then(
    (url) => {
      clearTimeout(slow);
      if (current === shown) {
        boxImg.src = url;
        status.hidden = true;
      }
    },
    (err) => {
      clearTimeout(slow);
      if (current === shown) {
        status.hidden = false;
        setText(status, `Couldn't load the preview: ${describeError(err).message}`);
      }
    },
  );
  // Fetch the neighbours so the next swipe is instant.
  void preview((shown + 1) % photos.length).catch(() => undefined);
  void preview((shown - 1 + photos.length) % photos.length).catch(() => undefined);
}

function close(): void {
  if (box.open) box.close();
}

box.addEventListener("close", () => {
  current = -1;
  history.replaceState(null, "", `#${location.hash.slice(1).split("/")[0]}`);
});
$("v-close").addEventListener("click", close);
$("v-prev").addEventListener("click", () => show(current - 1));
$("v-next").addEventListener("click", () => show(current + 1));
box.addEventListener("click", (e) => {
  if (swiped) {
    swiped = false;
    return;
  }
  if (e.target === box) close();
});
box.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") show(current - 1);
  else if (e.key === "ArrowRight") show(current + 1);
});

// Swipe or drag left and right: touch, mouse and pen.
let startX: number | null = null;
let swiped = false;
boxImg.draggable = false;
box.addEventListener("pointerdown", (e) => {
  if (e.target instanceof HTMLButtonElement) return;
  startX = e.clientX;
  swiped = false;
});
box.addEventListener("pointerup", (e) => {
  if (startX === null) return;
  const dx = e.clientX - startX;
  startX = null;
  if (Math.abs(dx) > 50) {
    swiped = true;
    show(current + (dx < 0 ? 1 : -1));
  }
});
box.addEventListener("pointercancel", () => (startX = null));

/** A link ending in /N opens photo N. */
function openFromHash(): void {
  const n = Number(location.hash.split("/")[1]);
  if (album && Number.isInteger(n) && n >= 1 && n <= album.index.photos.length) show(n - 1);
}

// ------------------------------------------------------------------ originals

$("v-original").addEventListener("click", async () => {
  if (!album || current < 0) return;
  const i = current;
  const photo = album.index.photos[i]!;
  const button = $<HTMLButtonElement>("v-original");
  const status = $("v-dl-status");
  button.disabled = true;
  setText(status, "Downloading…");
  try {
    const bytes = await readOriginal(album, i, (done, total) => setText(status, `Downloading… ${Math.round((done / total) * 100)}%`));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: photo.type }));
    a.download = photo.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
    setText(status, "Saved ✓");
  } catch (err) {
    setText(status, `Download failed: ${describeError(err).message}`);
  } finally {
    button.disabled = false;
  }
});

// A different album pasted into the same tab.
window.addEventListener("hashchange", () => {
  const key = location.hash.slice(1).split("/")[0];
  if (album && previousKey === key) return;
  previousKey = key;
  for (const url of thumbUrls) URL.revokeObjectURL(url);
  for (const p of previews.values()) void p.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
  previews.clear();
  thumbUrls = [];
  album = null;
  close();
  void open();
});
let previousKey = location.hash.slice(1).split("/")[0];

void open();
