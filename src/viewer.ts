/**
 * Album viewer: read the address and key from the link's fragment, open the
 * album file by range, show the grid, open previews, download originals.
 */
import { SDK_LIMITS, type ProgressEvent } from "@withautonomi/ant-browser-sdk";
import { firstChunkBytes, parseFragment, type AlbumPhoto } from "./lib/album";
import { describeError, getClient } from "./lib/client";
import { formatBytes } from "./lib/format";
import { openAlbum, readOriginal, readPreview, readThumbnails, WrongKeyError, type OpenAlbum } from "./lib/open-album";
import { bindThemeToggles } from "./lib/theme";
import { $, applyState, setText } from "./lib/ui";
import { albumZipPlan, ZipWriter, zipFileName } from "./lib/zip";
import { clampView, FIT, TAP_SCALE, zoomAbout, type View } from "./lib/zoom";

const root = $("v");
const box = $<HTMLDialogElement>("v-box");
const boxImg = $<HTMLImageElement>("v-img");
bindThemeToggles();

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
    const t2 = performance.now();
    // Read in whole chunks: a read that crosses a chunk boundary fetches both chunks.
    const chunk = Math.min(SDK_LIMITS.maxRangeBytes, firstChunkBytes(reader.size));
    album = await openAlbum(reader, link.key, chunk);
    const t3 = performance.now();
    showHeader(album);
    setStatus("Decrypting photos…");
    const thumbs = await readThumbnails(album);
    thumbUrls = thumbs.map((b) => URL.createObjectURL(new Blob([b as Uint8Array<ArrayBuffer>], { type: "image/jpeg" })));
    renderGrid(album.index.photos);
    setState("album");
    const t4 = performance.now();
    const timing = $("v-timing");
    timing.hidden = false;
    setText(
      timing,
      `Opened in ${secs(t4 - t0)}: connecting ${secs(t1 - t0)}, finding the album ${secs(t2 - t1)}, first read ${secs(t3 - t2)}, thumbnails ${secs(t4 - t3)}. Album file ${formatBytes(reader.size)}.`,
    );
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
  const { title, photos, credit } = a.index;
  setText($("v-title"), title);
  document.title = `${title} · Photonomi`;
  const dates = photos.map((p) => { const d = photoDate(p); return d && localDay(d); }).filter((d): d is string => Boolean(d)).sort();
  const span = dates.length ? dateRange(dates[0]!, dates[dates.length - 1]!) : "";
  setText($("v-meta"), [`${photos.length} ${photos.length === 1 ? "photo" : "photos"}`, span].filter(Boolean).join(" · "));
  const by = $("v-credit");
  by.hidden = !credit;
  setText(by, credit ? `Photos by ${credit}` : "");
  showZipButton(a);
}

/**
 * When a photo was taken: the camera's wall-clock time, shown as the camera
 * recorded it, or failing that the file's modified time in this time zone.
 */
function photoDate(p: AlbumPhoto): Date | undefined {
  const d = p.taken ? new Date(p.taken.slice(0, 19)) : p.modified ? new Date(p.modified) : undefined;
  return d && !Number.isNaN(d.getTime()) ? d : undefined;
}

/** "2025-08-18": the date's day in this time zone. */
function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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
  resetView();
  // The thumbnail shows at once, sharpened by the preview when it arrives.
  boxImg.src = thumbUrls[current]!;
  boxImg.alt = photo.name;
  const date = photoDate(photo);
  const when = date ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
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
  if (fullscreenElement()) void (document.exitFullscreen?.() ?? fsDoc.webkitExitFullscreen?.());
  if (box.open) box.close();
}

box.addEventListener("close", () => {
  current = -1;
  resetView();
  box.classList.remove("chrome-hidden");
  history.replaceState(null, "", `#${location.hash.slice(1).split("/")[0]}`);
});
$("v-close").addEventListener("click", close);
$("v-prev").addEventListener("click", () => show(current - 1));
$("v-next").addEventListener("click", () => show(current + 1));
box.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") show(current - 1);
  else if (e.key === "ArrowRight") show(current + 1);
});

// ------------------------------------------------------------------ gestures
// One handler for mouse, touch and pen: swipe between photos, tap to hide or
// show the controls, double-tap or pinch or wheel to zoom, drag to pan.

let view: View = FIT;
const pointers = new Map<number, { x: number; y: number }>();
/** Where the current gesture started. */
let gesture: { x: number; y: number; time: number; view: View; dist?: number; mid?: { x: number; y: number }; moved: boolean } | null = null;
let lastTap = 0;
let tapTimer: number | undefined;
boxImg.draggable = false;

function applyView(next: View, animate = false): void {
  const r = boxImg.getBoundingClientRect();
  view = clampView(next, r.width / view.scale, r.height / view.scale);
  boxImg.style.transition = animate ? "transform 0.2s ease-out" : "none";
  boxImg.style.transform = view.scale === 1 ? "" : `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  box.classList.toggle("is-zoomed", view.scale > 1);
}

function resetView(): void {
  view = FIT;
  boxImg.style.transition = "none";
  boxImg.style.transform = "";
  box.classList.remove("is-zoomed");
}

/** A point relative to the centre of the image's box (unscaled). */
function fromCentre(x: number, y: number): { x: number; y: number } {
  const r = box.getBoundingClientRect();
  return { x: x - (r.left + r.width / 2), y: y - (r.top + r.height / 2) };
}

const isControl = (t: EventTarget | null) => t instanceof Element && t.closest("button, figcaption") !== null;

box.addEventListener("pointerdown", (e) => {
  if (isControl(e.target)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  box.setPointerCapture(e.pointerId);
  const pts = [...pointers.values()];
  if (pts.length === 1) {
    gesture = { x: e.clientX, y: e.clientY, time: performance.now(), view, moved: false };
  } else if (pts.length === 2) {
    const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
    gesture = { x: 0, y: 0, time: 0, view, dist: Math.hypot(a.x - b.x, a.y - b.y), mid: fromCentre((a.x + b.x) / 2, (a.y + b.y) / 2), moved: true };
  }
});

box.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const pts = [...pointers.values()];
  if (pts.length === 2 && gesture.dist && gesture.mid) {
    const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
    const mid = fromCentre((a.x + b.x) / 2, (a.y + b.y) / 2);
    const scale = gesture.view.scale * (Math.hypot(a.x - b.x, a.y - b.y) / gesture.dist);
    const zoomed = zoomAbout(gesture.view, scale, gesture.mid.x, gesture.mid.y);
    applyView({ scale: zoomed.scale, x: zoomed.x + mid.x - gesture.mid.x, y: zoomed.y + mid.y - gesture.mid.y });
  } else if (pts.length === 1) {
    const dx = e.clientX - gesture.x;
    const dy = e.clientY - gesture.y;
    if (Math.hypot(dx, dy) > 8) gesture.moved = true;
    // Zoomed in: drag to look around. At fit, the drag is a swipe, handled on release.
    if (gesture.view.scale > 1) applyView({ ...gesture.view, x: gesture.view.x + dx, y: gesture.view.y + dy });
  }
});

function endPointer(e: PointerEvent): void {
  if (!pointers.delete(e.pointerId) || !gesture) return;
  if (pointers.size > 0) {
    // One finger lifted from a pinch: carry on as a drag from here.
    const [p] = [...pointers.values()] as [{ x: number; y: number }];
    gesture = { x: p.x, y: p.y, time: 0, view, moved: true };
    return;
  }
  const g = gesture;
  gesture = null;
  if (e.type === "pointercancel") return;
  const dx = e.clientX - g.x;
  if (!g.moved && performance.now() - g.time < 300) return tapped(e.clientX, e.clientY);
  if (g.view.scale === 1 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - g.y)) show(current + (dx < 0 ? 1 : -1));
}
box.addEventListener("pointerup", endPointer);
box.addEventListener("pointercancel", endPointer);

/** One tap shows or hides the controls; two quick taps zoom in or back out. */
function tapped(x: number, y: number): void {
  const now = performance.now();
  if (now - lastTap < 300) {
    clearTimeout(tapTimer);
    lastTap = 0;
    if (view.scale > 1) applyView(FIT, true);
    else {
      const p = fromCentre(x, y);
      applyView(zoomAbout(FIT, TAP_SCALE, p.x, p.y), true);
    }
    return;
  }
  lastTap = now;
  tapTimer = window.setTimeout(() => box.classList.toggle("chrome-hidden"), 300);
}

box.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const p = fromCentre(e.clientX, e.clientY);
    applyView(zoomAbout(view, view.scale * Math.exp(-e.deltaY * 0.002), p.x, p.y));
  },
  { passive: false },
);

// ------------------------------------------------------------------ full screen

type FullscreenTarget = HTMLElement & { webkitRequestFullscreen?: () => void };
type FullscreenDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
const fsDoc = document as FullscreenDoc;
// The Fullscreen API refuses a <dialog> element, so the stage inside it goes full screen.
const fsTarget = $("v-stage") as FullscreenTarget;
const fsButton = $<HTMLButtonElement>("v-fullscreen");
// iPhone Safari only allows video full screen; there the button stays hidden and pinch-zoom still works.
fsButton.hidden = !(document.fullscreenEnabled || typeof fsTarget.webkitRequestFullscreen === "function");
const fullscreenElement = () => document.fullscreenElement ?? fsDoc.webkitFullscreenElement ?? null;

fsButton.addEventListener("click", () => {
  if (fullscreenElement()) {
    void (document.exitFullscreen?.() ?? fsDoc.webkitExitFullscreen?.());
  } else if (fsTarget.requestFullscreen) {
    fsTarget.requestFullscreen({ navigationUI: "hide" }).catch(() => {
      fsButton.hidden = true;
    });
  } else {
    fsTarget.webkitRequestFullscreen?.();
  }
});

function onFullscreenChange(): void {
  const on = fullscreenElement() === fsTarget;
  box.classList.toggle("is-fullscreen", on);
  // Full screen starts clean: tap to bring the controls back.
  box.classList.toggle("chrome-hidden", on);
  fsButton.setAttribute("aria-label", on ? "Exit full screen" : "Full screen");
}
document.addEventListener("fullscreenchange", onFullscreenChange);
document.addEventListener("webkitfullscreenchange", onFullscreenChange);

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

// ------------------------------------------------------------------ whole album as a zip

const zipButton = $<HTMLButtonElement>("v-zip");
const zipCancel = $<HTMLButtonElement>("v-zip-cancel");
const zipBar = $("v-zip-bar");
const zipStatus = $("v-zip-status");
let zipping: AbortController | null = null;

/** Above this, warn that a browser without a save picker holds the whole zip in memory. */
const MEMORY_WARNING_BYTES = 300_000_000;

type SaveTarget = { write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> };
type SavePicker = (options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<{ createWritable(): Promise<SaveTarget> }>;

function zipSummary(a: OpenAlbum): string {
  const { items, previews } = albumZipPlan(a.index.photos);
  const photos = `${items.length} ${items.length === 1 ? "photo" : "photos"}`;
  if (previews === 0) return `A zip of all ${photos}, full quality.`;
  if (previews === items.length) return `A zip of all ${photos}. This album was shared as previews, so they're up to 2048 pixels.`;
  return `A zip of all ${photos}. ${previews} were shared as previews only (up to 2048 pixels); the rest are full quality.`;
}

function showZipButton(a: OpenAlbum): void {
  zipButton.disabled = a.index.photos.length === 0;
  const { size } = albumZipPlan(a.index.photos);
  setText($("v-zip-size"), `· ${formatBytes(size, { compact: true })}`);
  setText(zipStatus, zipSummary(a));
}

zipButton.addEventListener("click", () => void downloadZip());
zipCancel.addEventListener("click", () => zipping?.abort(new DOMException("Download cancelled", "AbortError")));

/** Settle with the promise, or reject as soon as the signal aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

async function downloadZip(): Promise<void> {
  if (!album || zipping) return;
  const a = album;
  const { items, size } = albumZipPlan(a.index.photos);
  const fileName = zipFileName(a.index.title);
  const controller = (zipping = new AbortController());
  const { signal } = controller;

  // Ask where to save first, while the click still counts as a user action. With a
  // save picker the zip streams to disk; without one it's built in memory.
  let target: SaveTarget | null = null;
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: fileName, types: [{ description: "Zip archive", accept: { "application/zip": [".zip"] } }] });
      target = await handle.createWritable();
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") {
        zipping = null;
        return;
      }
      target = null; // Picker refused (e.g. no user activation): fall back to memory.
    }
  }
  const parts: Uint8Array[] = [];
  const zip = new ZipWriter(target ? (b) => target!.write(b) : (b) => void parts.push(b));

  zipButton.disabled = true;
  zipCancel.hidden = false;
  zipBar.hidden = false;
  const fill = zipBar.firstElementChild as HTMLElement;
  fill.style.width = "0%";
  const note = !target && size > MEMORY_WARNING_BYTES ? " Your browser keeps the whole zip in memory until it's saved, which can fail on a phone." : "";
  setText($("v-zip-label"), "Downloading album…");
  setText(zipStatus, `Starting…${note}`);

  const fetchItem = (k: number): Promise<Uint8Array> => {
    const it = items[k]!;
    return it.original ? readOriginal(a, it.index) : readPreview(a, it.index);
  };
  let written = 0;
  try {
    // Fetch the next photo while this one is written.
    let next: Promise<Uint8Array> | null = fetchItem(0);
    for (let k = 0; k < items.length; k++) {
      const bytes = await untilAborted(next!, signal);
      next = k + 1 < items.length ? fetchItem(k + 1) : null;
      next?.catch(() => undefined); // Reported when awaited; don't leave it unhandled if we stop first.
      await zip.add(items[k]!.name, bytes, items[k]!.when);
      written += items[k]!.size;
      const pct = Math.min(100, Math.round((written / size) * 100));
      fill.style.width = `${pct}%`;
      setText(zipStatus, `Photo ${k + 1} of ${items.length} · ${pct}%${note}`);
    }
    await zip.finish();
    if (target) {
      await target.close();
    } else {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(parts as Uint8Array<ArrayBuffer>[], { type: "application/zip" }));
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    }
    fill.style.width = "100%";
    setText(zipStatus, `Saved ${fileName} ✓`);
  } catch (err) {
    await target?.abort().catch(() => undefined);
    const info = describeError(err);
    setText(zipStatus, info.cancelled ? "Download cancelled." : `Download failed: ${info.message}`);
  } finally {
    parts.length = 0;
    if (zipping === controller) zipping = null;
    zipButton.disabled = false;
    zipCancel.hidden = true;
    zipBar.hidden = true;
    setText($("v-zip-label"), "Download album");
  }
}

// A different album pasted into the same tab.
window.addEventListener("hashchange", () => {
  const key = location.hash.slice(1).split("/")[0];
  if (album && previousKey === key) return;
  previousKey = key;
  zipping?.abort(new DOMException("Download cancelled", "AbortError"));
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
