/**
 * Album builder: add photos, make thumbnails and previews, then encrypt the
 * whole album into one file, pay once and upload it, and show the share link.
 * An upload that's interrupted can be finished later from a copy kept in this browser.
 */
import {
  createManualPaymentProvider,
  getBrowserCapabilities,
  UploadError,
  type ManualPaymentRequest,
  type PaymentProvider,
  type ProgressEvent,
  type PublicFile,
  type UploadRecovery,
  type UploadResult,
} from "@withautonomi/ant-browser-sdk";
import { familyAccount, refreshMember, rememberSaved, showMember, startFamilyAccount } from "./family-account";
import { buildAlbumFile, HEADER_BYTES, linkFragment, planPayment, planSinglePayment, type PhotoInput, type PaymentPlan } from "./lib/album";
import { toBase64Url } from "./lib/bytes";
import { closeClient, describeError, getClient } from "./lib/client";
import { importAlbumKey, newAlbumKey, SEGMENT_OVERHEAD } from "./lib/crypto";
import { readExif, stripGps, type ExifInfo } from "./lib/exif";
import type { FamilyGateway } from "./lib/family-gateway/client";
import { formatMoney, type Money } from "./lib/family-gateway/money";
import { newSpending } from "./lib/family-gateway/spending";
import { failureView, FamilyUpload, memberMessage, type Question } from "./lib/family-gateway/upload";
import { formatAnt, formatBytes } from "./lib/format";
import { renderVersions } from "./lib/images";
import { readProgress } from "./lib/progress";
import { UploadJournal } from "./lib/recovery/journal";
import { mayHavePaid, newProgress, type AlbumCopy, type SavedUpload, type UploadProgress } from "./lib/recovery/record";
import { freeSpace, isLowOnSpace } from "./lib/recovery/space";
import { recoveryStore } from "./lib/recovery/store";
import { holdAlbum } from "./lib/recovery/tab-lock";
import { loadAlbums, saveAlbum, type SavedAlbum } from "./lib/saved";
import { bindThemeToggles } from "./lib/theme";
import { $, applyState, bindCopy, setText } from "./lib/ui";

type WalletModule = typeof import("./lib/wallet");
let wallet: WalletModule | undefined;
const loadWallet = async (): Promise<WalletModule> => (wallet ??= await import("./lib/wallet"));

interface Photo {
  id: number;
  file: File;
  exif: ExifInfo;
  width: number;
  height: number;
  thumb: Blob;
  preview: Blob;
  thumbUrl: string;
  /** Sort key: date taken, else the file's modified time, as "YYYY-MM-DDTHH:MM:SS". */
  when: string;
  /** Upload the original file as well as the thumbnail and preview. */
  original: boolean;
}

bindThemeToggles();

const root = $("b");
const titleInput = $<HTMLInputElement>("b-title");
const creditInput = $<HTMLInputElement>("b-credit");
const originalsBox = $<HTMLInputElement>("b-originals");
const stripBox = $<HTMLInputElement>("b-strip");
const payBtn = $<HTMLButtonElement>("b-pay");
const problem = $("b-problem");

const photos: Photo[] = [];
let nextId = 0;
const queue: File[] = [];
let processing = false;
const skipped: string[] = [];

// ------------------------------------------------------------------ adding photos

const isJpeg = (f: File) => f.type === "image/jpeg" || /\.jpe?g$/i.test(f.name);
const isPng = (f: File) => f.type === "image/png" || /\.png$/i.test(f.name);

function addFiles(files: Iterable<File>): void {
  for (const f of files) {
    if (isJpeg(f) || isPng(f)) queue.push(f);
    else skipped.push(/\.hei[cf]$/i.test(f.name) ? `${f.name} (HEIC isn't supported yet)` : f.name);
  }
  showSkipped();
  void processQueue();
}

$<HTMLInputElement>("b-files").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  addFiles(Array.from(input.files ?? []));
  input.value = "";
});

const drop = $("b-drop");
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("is-over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("is-over");
  addFiles(Array.from(e.dataTransfer?.files ?? []));
});

async function processQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  const working = $("b-working");
  let done = 0;
  try {
    while (queue.length) {
      const file = queue.shift()!;
      working.hidden = false;
      setText(working, `Preparing ${file.name} (${++done} of ${done + queue.length})…`);
      try {
        const exif = readExif(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
        const r = await renderVersions(file);
        photos.push({
          id: nextId++,
          file,
          exif,
          width: r.width,
          height: r.height,
          thumb: r.thumb,
          preview: r.preview,
          thumbUrl: URL.createObjectURL(r.thumb),
          when: (exif.taken ?? localIso(new Date(file.lastModified))).slice(0, 19),
          // New photos follow the "include originals" box, unless it's a mix.
          original: originalsBox.indeterminate || originalsBox.checked,
        });
        photos.sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : a.id - b.id));
        render();
      } catch (err) {
        skipped.push(`${file.name} (couldn't read it: ${err instanceof Error ? err.message : String(err)})`);
        showSkipped();
      }
    }
  } finally {
    processing = false;
    working.hidden = true;
    render();
  }
}

/** "2025-08-18T22:46:21" in this device's time zone, like an EXIF date. */
function localIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function showSkipped(): void {
  const el = $("b-skipped");
  el.hidden = skipped.length === 0;
  setText(el, skipped.length ? `Skipped: ${skipped.join(", ")}.` : "");
}

// ------------------------------------------------------------------ grid and totals

function shortDate(when: string): string {
  const d = new Date(when);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function render(): void {
  const grid = $("b-grid");
  grid.replaceChildren(
    ...photos.map((p) => {
      const li = document.createElement("li");
      const frame = document.createElement("div");
      frame.className = "thumb";
      const img = document.createElement("img");
      img.src = p.thumbUrl;
      img.alt = p.file.name;
      img.loading = "lazy";
      const caption = document.createElement("span");
      caption.className = "caption";
      caption.textContent = `${shortDate(p.when)}${p.exif.taken ? "" : " (file date)"}`;
      frame.append(img, caption);
      if (p.exif.gps) {
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = p.original && !stripBox.checked ? "Has location" : "Location removed";
        badge.title = "This photo records where it was taken.";
        frame.append(badge);
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove";
      remove.textContent = "×";
      remove.title = `Remove ${p.file.name}`;
      remove.setAttribute("aria-label", `Remove ${p.file.name}`);
      remove.onclick = () => {
        URL.revokeObjectURL(p.thumbUrl);
        photos.splice(photos.indexOf(p), 1);
        render();
      };
      frame.append(remove);

      const keep = document.createElement("label");
      keep.className = "keep";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = p.original;
      box.onchange = () => {
        p.original = box.checked;
        render();
      };
      keep.append(box, ` Original (${formatBytes(p.file.size, { compact: true })})`);
      keep.title = "Upload the full-quality original as well as the preview";
      li.append(frame, keep);
      return li;
    }),
  );
  renderTotals();
}

/** Bytes of the album file for the current photos and options (the index is estimated). */
function albumBytes(): { thumbs: number; previews: number; originals: number; total: number } {
  const seg = (n: number) => n + SEGMENT_OVERHEAD;
  const thumbs = photos.reduce((s, p) => s + seg(p.thumb.size), 0);
  const previews = photos.reduce((s, p) => s + seg(p.preview.size), 0);
  const originals = photos.reduce((s, p) => s + (p.original ? seg(p.file.size) : 0), 0);
  const index = SEGMENT_OVERHEAD + 120 + photos.reduce((s, p) => s + 160 + p.file.name.length, 0);
  return { thumbs, previews, originals, total: HEADER_BYTES + index + thumbs + previews + originals };
}

function renderTotals(): void {
  $("b-summary").hidden = photos.length === 0;
  if (!photos.length) return;
  const sizes = albumBytes();
  const plan = planFor(sizes.total);
  const rows: [string, string][] = [
    ["Photos", String(photos.length)],
    ["Thumbnails", formatBytes(sizes.thumbs)],
    ["Previews", formatBytes(sizes.previews)],
    ["Originals", originalsText(sizes.originals)],
    ["Album file", formatBytes(sizes.total)],
  ];
  $("b-totals").replaceChildren(
    ...rows.map(([k, v]) => {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      const td = document.createElement("td");
      th.textContent = k;
      td.textContent = v;
      tr.append(th, td);
      return tr;
    }),
  );
  setText($("b-plan"), planText(plan));
  const kept = photos.filter((p) => p.original).length;
  originalsBox.checked = kept === photos.length;
  originalsBox.indeterminate = kept > 0 && kept < photos.length;
  stripBox.disabled = kept === 0;
  $<HTMLButtonElement>("b-start").disabled = processing || photos.length === 0;
}

function originalsText(bytes: number): string {
  const kept = photos.filter((p) => p.original).length;
  if (kept === 0) return "None (previews only)";
  return kept === photos.length ? formatBytes(bytes) : `${kept} of ${photos.length} photos, ${formatBytes(bytes)}`;
}

/** A Family account only makes single payments, and the choice is fixed before the price is known. */
const planFor = (bytes: number): PaymentPlan => (familyAccount() ? planSinglePayment(bytes) : planPayment(bytes));

function planText(plan: PaymentPlan): string {
  const spare = plan.spareBytes >= 1_000_000 ? ` You can add about ${formatBytes(plan.spareBytes, { compact: true })} more without paying for more storage.` : "";
  if (familyAccount()) return spare.trim();
  if (plan.mode === "merkle") {
    return `Stored as about ${plan.chunks} chunks in one batch payment, billed as ${plan.billed}.${spare}`;
  }
  return `Stored as about ${plan.chunks} chunks, paid in one go.${spare}`;
}

originalsBox.addEventListener("change", () => {
  for (const p of photos) p.original = originalsBox.checked;
  render();
});
stripBox.addEventListener("change", render);

// ------------------------------------------------------------------ encrypt, pay, upload

type Result = UploadResult<PublicFile>;

let request: ManualPaymentRequest | null = null;
let controller: AbortController | null = null;
/** The SDK's hold on the latest attempt. Quicker to resume than a saved checkpoint, but lost with the page. */
let recovery: UploadRecovery | null = null;
let paying = false;
/** The album being saved, and how far it has got. */
let journal: UploadJournal | null = null;
/** Lets other tabs finish the album. */
let letGo: () => void = () => undefined;
/** Set while an album started with a Family account connected is being saved. */
let family: FamilyUpload | null = null;
/** The price on screen for the Family account, if it can be accepted. */
let offer: Question | null = null;
/** What the wallet is known to have done in the latest attempt. */
let walletOutcome: "declined" | "not-found" | null = null;
/** The wallet has sent something in the latest attempt. */
let walletSent = false;
/** A payment that was missing has turned up, so the upload stopped to go back to it. */
let missingFound = false;
let copyWarning = "";

type State = "build" | "busy" | "quote" | "done" | "error";
let shown: State = "build";
const currentState = (): State => shown;

function setState(state: State): void {
  shown = state;
  applyState(root, state);
  $("b-unfinished").hidden = unfinished.length === 0 || (state !== "build" && state !== "done");
}

$("b-start").addEventListener("click", () => void start());

async function start(): Promise<void> {
  if (!photos.length || processing) return;
  const support = getBrowserCapabilities().operations.uploadBlob;
  if (!support.available) {
    return showError(`This browser can't upload files. It's missing: ${support.missing.join(", ")}. Try a current version of Chrome, Edge, Firefox or Safari.`, false);
  }
  controller = new AbortController();
  const { signal } = controller;
  const title = titleInput.value.trim() || "Photo album";
  const credit = creditInput.value.trim();
  const strip = stripBox.checked;
  showBusy("Encrypting the album…");
  try {
    const rawKey = newAlbumKey();
    const key = await importAlbumKey(rawKey);
    const inputs: PhotoInput[] = [];
    for (const p of photos) {
      inputs.push({
        name: p.file.name,
        ...(p.exif.taken ? { taken: p.exif.taken } : { modified: new Date(p.file.lastModified).toISOString() }),
        width: p.width,
        height: p.height,
        type: p.file.type || (isPng(p.file) ? "image/png" : "image/jpeg"),
        size: p.file.size,
        thumb: new Uint8Array(await p.thumb.arrayBuffer()),
        preview: new Uint8Array(await p.preview.arrayBuffer()),
        ...(p.original
          ? {
              original: async () => {
                const bytes = new Uint8Array(await p.file.arrayBuffer());
                return strip ? stripGps(bytes).bytes : bytes;
              },
            }
          : {}),
      });
    }
    const { blob } = await buildAlbumFile(
      key,
      title,
      inputs,
      (done, total) => {
        signal.throwIfAborted();
        updateBusy("Encrypting the album…", `${done} of ${total} parts`, done / total);
      },
      credit,
    );
    const plan = planFor(blob.size);
    const account = familyAccount();
    const album: AlbumCopy = {
      id: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
      file: blob,
      key: rawKey,
      title,
      credit,
      photos: photos.length,
      paymentMode: plan.mode,
      gateway: account?.connection.address ?? null,
      started: new Date().toISOString(),
    };
    const kept = await keepCopy(album);
    await track(album, newProgress(newSpending(blob.size)), kept, await holdAlbum(album.id));
    await upload();
  } catch (err) {
    fail(err);
  }
}

/** Keep a copy to finish the album from if the page closes. Without one it can still be saved, with a warning. */
async function keepCopy(album: AlbumCopy): Promise<boolean> {
  let kept = true;
  try {
    await recoveryStore.add({ album, progress: newProgress(newSpending(album.file.size)) });
  } catch (err) {
    console.warn("Couldn't keep a copy of the album:", err);
    kept = false;
  }
  copyWarning = kept
    ? ""
    : "There isn't enough space here to keep a spare copy of this album while it's being saved. If this page closes after you've paid, the album can't be finished and you'd have to pay again. Free up some space first, or keep this page open until it's done.";
  return kept;
}

/** Make this the album being saved. */
async function track(album: AlbumCopy, progress: UploadProgress, kept: boolean, release: (() => void) | null): Promise<void> {
  letGo = release ?? letGo;
  journal = new UploadJournal(album, progress, kept);
  const account = familyAccount();
  const usesFamily = album.gateway !== null && account?.connection.address === album.gateway && progress.payer !== "wallet";
  family = usesFamily ? familyUpload(account.gateway, progress) : null;
  if (kept && isLowOnSpace(await freeSpace(), album.file.size)) {
    copyWarning = "This device is low on space, so saving the album may be slow or stop partway. Free up some space before you pay if you can.";
  }
}

const familyUpload = (gateway: FamilyGateway, progress: UploadProgress): FamilyUpload =>
  new FamilyUpload(gateway, progress, () => save({ payment: "confirmed", missing: null }));

/** Save progress without waiting. If that fails, a reload looks the payment up again, which is safe. */
function save(change: Partial<UploadProgress>): void {
  journal?.update(change).catch((err: unknown) => console.warn("Couldn't save the album's progress:", err));
}

/** Upload the album, or carry on from where it got to. Never pays without asking. */
async function upload(): Promise<void> {
  const current = journal;
  if (!current) return;
  const { album } = current;
  const { payment: stage, payer } = current.progress;
  controller ??= new AbortController();
  const { signal } = controller;
  // Once a payment may have been made, it has to be followed until its outcome is known.
  paying = stage !== "none";
  request = null;
  walletOutcome = null;
  walletSent = false;
  const checkpoint = current.begin();
  // The SDK's own hold includes the latest payment, so it's only right once that was agreed.
  const retained = paying ? recovery : null;
  if (!retained) void recovery?.discard().catch(() => undefined);
  recovery = null;
  showBusy("Connecting to Autonomi…");
  try {
    // These only ever look up a payment already made. Each new one is put to the user below.
    const lookUp = family && payer === "family" ? family.payment : payer === "wallet" ? await walletLookUp() : undefined;
    const payment = createManualPaymentProvider({
      ...(lookUp ? { payment: lookUp } : {}),
      onRequest: (next) => {
        current.priced().catch((err: unknown) => console.warn("Couldn't save the album's progress:", err));
        return family && current.progress.payer !== "wallet" ? checkFamilyPrice(next, family) : showQuote(next);
      },
    });
    const options = {
      payment,
      signal,
      onProgress,
      onCheckpoint: (value: string) => current.checkpoint(value),
      // A wallet that has sent something hasn't declined, whatever it says next.
      onPaymentSubmitted: () => void (walletSent = true),
    };
    const client = await getClient();
    signal.throwIfAborted();
    const result = (await (retained
      ? client.resumeUpload(retained, options)
      : client.upload(album.file, {
          ...options,
          ...(checkpoint === null ? {} : { checkpoint }),
          visibility: "public",
          name: "album.photonomi",
          contentType: "application/octet-stream",
          paymentMode: album.paymentMode,
        }))) as Result;
    finished(result);
  } catch (err) {
    fail(err);
  } finally {
    controller = null;
    request = null;
    paying = false;
  }
}

function fail(err: unknown): void {
  if (err instanceof UploadError && err.recovery) recovery = err.recovery;
  const info = describeError(err);
  if (info.cancelled) return leave();
  const progress = journal?.progress;
  if (family && progress?.payer !== "wallet") {
    // The details are full of terms members never see, so they only go to the console.
    console.warn("Family account upload stopped:", err);
    if (missingFound) {
      missingFound = false;
      // The stopped attempt was for the payment that isn't needed.
      void recovery?.discard().catch(() => undefined);
      recovery = null;
      return showError("An earlier payment for this album has gone through, so you don't need to pay again. Resume the upload to finish it.", true);
    }
    const { outcome, spending } = family;
    const view = failureView(outcome, info);
    if (outcome?.status === "refused" || outcome?.status === "reverted") save({ payment: "none", payer: family.paid ? "family" : null, spending });
    const canResume = journal?.progress.payment !== "none" && view.next !== "new-price";
    showError(view.text, canResume);
    if (view.next === "check") setText($("b-resume"), "Check again");
    $("b-retry").hidden = canResume;
    $("b-back").hidden = !view.canLeave;
    return;
  }
  let text = `${info.message} (${info.code})`;
  if (info.connection) text = "Your browser couldn't connect to Autonomi. Networks that block UDP traffic, like some offices and VPNs, can cause this.";
  if (walletOutcome === "declined") {
    text = "You declined the payment in your wallet, so nothing was paid.";
    save({ payment: "none", payer: progress?.walletPaid ? "wallet" : null });
  }
  if (walletOutcome === "not-found") {
    text = "Photonomi can't tell whether your wallet made this payment. Look for it in your wallet's activity. If it's still on its way, wait a minute, then resume.";
  }
  const asked = journal !== null && journal.progress.payment !== "none";
  showError(text, asked || (walletOutcome === null && recovery !== null));
  $("b-retry").hidden = journal === null || (walletOutcome === null && !$("b-resume").hidden);
}

function cancel(): void {
  if (paying) return;
  request?.cancel("Cancelled before payment");
  controller?.abort(new DOMException("Upload cancelled", "AbortError"));
}
$("b-cancel").addEventListener("click", cancel);
$("b-quote-cancel").addEventListener("click", cancel);

function onProgress(e: ProgressEvent): void {
  if (e.status !== "running" || root.dataset.state === "quote") return;
  const view = readProgress(e);
  if (family && journal?.progress.payer !== "wallet") {
    const plain: Partial<Record<string, string>> = {
      lookup: "Getting the price. This can take a minute or two…",
      preparing: "Getting the price. This can take a minute or two…",
      staging: "Preparing the album…",
      uploading: "Saving your album…",
    };
    updateBusy(plain[e.phase ?? ""] ?? $("b-status").textContent ?? "", "", view.fraction);
    return;
  }
  const status: Partial<Record<string, string>> = {
    initializing: "Connecting to Autonomi…",
    connecting: "Connecting to Autonomi…",
    lookup: "Getting storage prices. This can take a minute or two…",
    preparing: "Getting storage prices. This can take a minute or two…",
    staging: "Preparing the album for upload…",
    approval: "Approve the ANT amount in your wallet…",
    payment: "Confirm the payment in your wallet…",
    uploading: "Storing the album on the network…",
  };
  updateBusy(status[e.phase ?? ""] ?? $("b-status").textContent ?? "", e.message, view.fraction);
}

function showQuote(next: ManualPaymentRequest): void {
  request = next;
  paying = false;
  const price = formatAnt(next.totalAmountAtto);
  setText($("b-price"), next.merkle ? `Up to ${price}` : price);
  const further = journal?.progress.walletPaid ? " You've already paid for part of this album. This is a further payment." : "";
  setText(
    $("b-price-detail"),
    journal ? `${journal.album.photos} photos, ${formatBytes(journal.album.file.size)}, ${next.merkle ? "one batch payment" : `${next.quotes.length} storage quotes`}.${further}` : "",
  );
  setText($("b-copy-warning"), copyWarning);
  $("b-copy-warning").hidden = !copyWarning;
  problem.hidden = true;
  setState("quote");
}

// ------------------------------------------------------------------ paying from a Family account

const payerChoice = $<HTMLFieldSetElement>("b-payer");
const familyPayBtn = $<HTMLButtonElement>("b-family-pay");

const choosePayer = (choice: "family" | "wallet"): void => {
  $("b-family").hidden = choice !== "family";
  $("b-wallet").hidden = choice !== "wallet";
};
for (const radio of payerChoice.querySelectorAll<HTMLInputElement>("input")) {
  radio.addEventListener("change", () => choosePayer(radio.value === "wallet" ? "wallet" : "family"));
}

/** Price the next payment. Pay straight away if it's within what was agreed; otherwise ask. */
async function checkFamilyPrice(next: ManualPaymentRequest, upload: FamilyUpload): Promise<void> {
  request = next;
  offer = null;
  // The first price offers both ways to pay. Later ones only interrupt if there's something to ask.
  if (journal?.progress.payer === null) showFamilyQuote(next);
  familyPayBtn.disabled = true;
  try {
    const check = await upload.check(next);
    if (request !== next || next.status !== "pending") return;
    if (check.action === "pay") return await payFromFamily(next, upload);
    if (check.action === "already-paid") return useMissingPayment(next);
    if (check.action === "new-price") return void next.cancel(new Error(`The price can't be used: ${check.code}`));
    showFamilyQuote(next);
    showMember(check.member);
    showOffer(check);
    if (check.affordable) offer = check;
    else familyProblem(`This album could cost about ${formatMoney(check.offer.estimate)} in total, but you have ${formatMoney(check.member.allowanceLeft)} left. Try fewer photos, or ask the person who runs your Family account.`);
  } catch (err) {
    if (request !== next) return;
    showFamilyQuote(next);
    setText($("b-family-price"), "not available");
    familyProblem(memberMessage(err));
  }
  setText(familyPayBtn, offer ? "Save album" : "Check again");
  familyPayBtn.disabled = false;
}

function showFamilyQuote(next: ManualPaymentRequest): void {
  if (root.dataset.state === "quote") return;
  showQuote(next);
  payerChoice.hidden = journal?.progress.payer !== null;
  payerChoice.querySelector<HTMLInputElement>('input[value="family"]')!.checked = true;
  choosePayer("family");
  $("b-family-warning").hidden = familyAccount()?.connection.savedBefore ?? false;
  $("b-family-problem").hidden = true;
  setText($("b-family-price"), "checking…");
  setText($("b-family-detail"), family?.paid ? alreadyPaidText(family.paid) : "");
  setText(familyPayBtn, "Save album");
}

function showOffer({ offer: { price, paid, estimate, cap }, retryOf }: Question): void {
  const inParts = estimate.minorUnits > price.minorUnits;
  setText($("b-family-price"), `${inParts ? "About " : ""}${formatMoney(estimate)}`);
  const size = journal ? `${journal.album.photos} ${journal.album.photos === 1 ? "photo" : "photos"}, ${formatBytes(journal.album.file.size)}.` : "";
  const limit = inParts ? ` Large albums are paid for in parts, so this is an estimate. It won't go over ${formatMoney(cap)} without asking you again.` : "";
  const already = paid.minorUnits > 0 ? ` ${alreadyPaidText(paid)}` : "";
  const retry = retryOf ? " This is a new price, because your last payment didn't go through and nothing was taken for it." : "";
  const further = family?.paidInFull ? " The earlier payment wasn't enough to finish it, so this is a further payment." : "";
  setText($("b-family-detail"), size + limit + already + further + retry);
  $("b-family-problem").hidden = true;
}

const alreadyPaidText = (paid: Money): string => `${formatMoney(paid)} of this has already been paid, and can't be refunded if you cancel.`;

function familyProblem(text: string): void {
  setText($("b-family-problem"), text);
  $("b-family-problem").hidden = false;
}

familyPayBtn.addEventListener("click", () => {
  if (!request || !family || request.status !== "pending") return;
  if (!offer) return void checkFamilyPrice(request, family);
  void acceptFamilyPrice(request, family, offer);
});

async function acceptFamilyPrice(next: ManualPaymentRequest, upload: FamilyUpload, accepted: Question): Promise<void> {
  familyPayBtn.disabled = true;
  try {
    // The price may have been on screen for a while.
    if (journal?.progress.missing && (await upload.missingPaymentFound())) return useMissingPayment(next);
    if (request !== next || next.status !== "pending") return;
    upload.agree(accepted);
    await payFromFamily(next, upload);
  } catch (err) {
    if (request === next) familyProblem(memberMessage(err));
  } finally {
    familyPayBtn.disabled = false;
  }
}

/** Pay for what's been agreed, once it's on record that a payment may have been made. */
async function payFromFamily(next: ManualPaymentRequest, upload: FamilyUpload): Promise<void> {
  const current = journal;
  if (!current) return;
  paying = true;
  request = null;
  offer = null;
  showBusy("Paying from your Family account…");
  const before = current.progress;
  try {
    await current.update({ payment: "asked", payer: "family", spending: upload.spending });
  } catch (err) {
    // If the record might not be kept, a reload could pay again, so don't pay at all.
    upload.notPaid();
    save({ payment: before.payment, payer: before.payer, spending: upload.spending });
    next.cancel(err);
    return;
  }
  next.pay(upload.payment).catch(() => undefined);
}

/** A payment the gateway didn't have before has gone through. Go back to it instead of paying again. */
function useMissingPayment(next: ManualPaymentRequest): void {
  const missing = journal?.progress.missing;
  const gateway = familyAccount()?.gateway;
  if (!missing || !gateway) return;
  save({ payment: "asked", payer: "family", checkpoint: missing.checkpoint, spending: missing.spending, missing: null });
  family = familyUpload(gateway, { ...journal!.progress });
  missingFound = true;
  next.cancel(new Error("An earlier payment went through"));
}

$("b-retry").addEventListener("click", () => void getNewPrice());

/** Upload the same encrypted file again with new prices, keeping everything already paid for. */
async function getNewPrice(): Promise<void> {
  const current = journal;
  if (!current) return;
  const { checkpoint, spending, walletPaid } = current.progress;
  if (walletOutcome === "not-found" && !confirm("Only carry on if your wallet shows this payment failed or was never made. If it went through, or is still on its way, you'd pay twice.")) return;
  const outcome = family?.outcome;
  const missing = outcome?.status === "not_found" && checkpoint !== null ? { missing: { paymentId: outcome.paymentId, checkpoint, spending } } : {};
  family?.startAgain();
  const byFamily = family?.paid ? "family" : null;
  save({ payment: "none", payer: walletPaid ? "wallet" : byFamily, ...(family ? { spending: family.spending } : {}), ...missing });
  closeClient();
  await upload();
}

payBtn.addEventListener("click", () => void pay());

async function pay(): Promise<void> {
  const req = request;
  if (!req || req.status !== "pending") return;
  payBtn.disabled = true;
  problem.hidden = true;
  setText(payBtn, "Connecting wallet…");
  try {
    const w = await loadWallet();
    const funds = await w.connectWallet(req.network);
    const cost = BigInt(req.totalAmountAtto);
    const who = `${funds.account.slice(0, 6)}…${funds.account.slice(-4)}`;
    if (funds.ant < cost) throw new w.WalletProblem(`This album costs ${formatAnt(cost)}, but wallet ${who} has ${formatAnt(funds.ant)} on Arbitrum One. Add ANT and click Pay again.`);
    if (funds.eth === 0n) throw new w.WalletProblem(`Wallet ${who} has no ETH on Arbitrum One for the network fee. Add a little and click Pay again.`);
    if (req.status !== "pending") return;
    paying = true;
    request = null;
    try {
      // If the record might not be kept, a reload could pay again, so this has to work first.
      await journal?.update({ payment: "asked", payer: "wallet" });
    } catch (err) {
      save({ payment: "none", payer: journal?.progress.walletPaid ? "wallet" : null });
      paying = false;
      request = req;
      throw err;
    }
    showBusy("Approve the ANT amount in your wallet…");
    req.pay(w.walletPayment()).then(
      () => save({ payment: "confirmed", walletPaid: true }),
      (err: unknown) => {
        if (!walletSent && w.isUserRejection(err)) walletOutcome = "declined";
      },
    );
  } catch (err) {
    setText(problem, err instanceof Error ? err.message : String(err));
    problem.hidden = false;
  } finally {
    setText(payBtn, "Connect wallet & pay");
    payBtn.disabled = false;
  }
}

$("b-resume").addEventListener("click", () => {
  // Start from a fresh client: after a long failed attempt, the old one can have
  // every seed in its failed-connection cache and give up at once. Recovery
  // handles survive close() and resume on a new client in the same page.
  closeClient();
  family?.askAgain();
  void upload();
});
$("b-back").addEventListener("click", leave);

/** Stop working on this album. Its copy is kept if any of it has been paid for, or may have been. */
function leave(): void {
  void recovery?.discard().catch(() => undefined);
  if (journal && !journal.mayHavePaid) void forgetCopy(journal);
  closeUpload();
  setState("build");
  void showUnfinished();
}

function closeUpload(): void {
  recovery = null;
  journal = null;
  family = null;
  offer = null;
  copyWarning = "";
  letGo();
  letGo = () => undefined;
}

async function forgetCopy(finishedWith: UploadJournal): Promise<void> {
  try {
    await finishedWith.remove();
  } catch (err) {
    console.warn("Couldn't delete the album's spare copy:", err);
  }
  await showUnfinished();
}

/** Looks up a payment already sent from the user's own wallet, noting if it can't be found. */
async function walletLookUp(): Promise<PaymentProvider> {
  const w = await loadWallet();
  const provider = w.walletRecovery();
  const noting = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (err) {
      // A wallet that couldn't be reached says nothing about the payment.
      if (!(err instanceof w.WalletProblem)) walletOutcome = "not-found";
      throw err;
    }
  };
  const { recover, recoverMerkle } = provider;
  return {
    ...provider,
    ...(recover ? { recover: (...args) => noting(recover(...args)) } : {}),
    ...(recoverMerkle ? { recoverMerkle: (...args) => noting(recoverMerkle(...args)) } : {}),
  };
}

// ------------------------------------------------------------------ finishing an interrupted album

let unfinished: SavedUpload[] = [];
/** An album is being read back, so a second click does nothing. */
let taking = false;

async function showUnfinished(): Promise<void> {
  try {
    const current = journal?.album.id;
    unfinished = (await recoveryStore.list()).filter(({ album }) => album.id !== current);
  } catch {
    unfinished = []; // No storage, so nothing was kept.
  }
  $("b-unfinished-list").replaceChildren(
    ...unfinished.map(({ album }) => {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = `${album.title} · ${album.photos} ${album.photos === 1 ? "photo" : "photos"} · ${formatBytes(album.file.size)} · ${album.started.slice(0, 10)}`;
      li.append(span, unfinishedButton("Finish saving", "small-button", () => finishSaved(album.id)), unfinishedButton("Delete", "secondary small-button", () => deleteSaved(album.id)));
      return li;
    }),
  );
  setState(currentState());
}

function unfinishedButton(label: string, className: string, work: () => Promise<void>): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.onclick = () => void work();
  return button;
}

function unfinishedNote(text: string): void {
  setText($("b-unfinished-note"), text);
  $("b-unfinished-note").hidden = !text;
}

/** Take an album for this tab and read it again, in case another tab has moved it on. */
async function takeSaved(id: string): Promise<{ saved: SavedUpload; release: () => void } | null> {
  if (taking || journal) return null;
  taking = true;
  unfinishedNote("");
  const release = await holdAlbum(id);
  if (!release) {
    taking = false;
    unfinishedNote("This album is being saved in another tab. Finish it there, or close that tab first.");
    return null;
  }
  const list = await recoveryStore.list().catch(() => []);
  const saved = list.find(({ album }) => album.id === id);
  taking = false;
  if (saved && !journal) return { saved, release };
  release();
  await showUnfinished();
  return null;
}

async function finishSaved(id: string): Promise<void> {
  const taken = await takeSaved(id);
  if (!taken) return;
  const { album, progress } = taken.saved;
  if (progress.payer === "family" && familyAccount()?.connection.address !== album.gateway) {
    taken.release();
    return unfinishedNote("This album was being paid for by a Family account that isn't connected. Open Photonomi from your gateway page to connect it, then finish the album.");
  }
  await track(album, progress, true, taken.release);
  closeClient();
  await upload();
}

async function deleteSaved(id: string): Promise<void> {
  const taken = await takeSaved(id);
  if (!taken) return;
  const { album, progress } = taken.saved;
  const paid = mayHavePaid(progress) ? " You may have already paid for some of it, and that can't be refunded." : "";
  if (confirm(`Delete the unfinished album "${album.title}" from this browser? It can't be finished afterwards.${paid}`)) await recoveryStore.remove(id);
  taken.release();
  await showUnfinished();
}

// ------------------------------------------------------------------ done

let lastRecovery: { title: string; credit?: string; link: string; address: string; key: string; created: string } | null = null;

function finished(result: Result): void {
  const done = journal;
  if (!done) return;
  const { album: copy, progress } = done;
  const address = result.file.address;
  const link = new URL(`a/#${linkFragment(address, copy.key)}`, location.href).href;
  const album: SavedAlbum = { title: copy.title, link, photos: copy.photos, size: copy.file.size, date: new Date().toISOString() };
  // The copy is the only other way back to the album, so it stays until the link is safe.
  const linkSaved = saveAlbum(album);
  lastRecovery = { title: copy.title, ...(copy.credit ? { credit: copy.credit } : {}), link, address, key: toBase64Url(copy.key), created: album.date };
  $<HTMLInputElement>("b-link").value = link;
  $<HTMLAnchorElement>("b-open").href = link;
  const byFamily = progress.payer === "wallet" ? null : family;
  setText(
    $("b-paid"),
    byFamily ? familyPaidText(byFamily.paid) : result.storageCostAtto === "0" ? (progress.payer === "wallet" ? "You'd already paid for this album, so there was nothing more to pay." : "Already on the network, so there was nothing to pay.") : `Paid ${formatAnt(result.storageCostAtto)} for storage (${result.paymentMode} payment, ${result.records} records).`,
  );
  closeUpload();
  void (linkSaved ? forgetCopy(done) : showUnfinished());
  renderHistory();
  setState("done");
  if (byFamily) {
    rememberSaved();
    void refreshMember();
  }
}

const familyPaidText = (paid: Money | null): string =>
  paid ? `Paid about ${formatMoney(paid)} from your Family account.` : "This album was already saved, so there was nothing to pay.";

bindCopy($<HTMLButtonElement>("b-copy"), () => $<HTMLInputElement>("b-link").value);

$("b-recovery").addEventListener("click", () => {
  if (!lastRecovery) return;
  const file = {
    photonomi: 1,
    about: "Recovery file for a Photonomi album. The link (or the address and key) opens the album; keep this file private.",
    ...lastRecovery,
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  a.download = `${lastRecovery.title.replace(/[^\w -]+/g, "").trim() || "album"} - Photonomi recovery.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
});

$("b-new").addEventListener("click", () => {
  for (const p of photos) URL.revokeObjectURL(p.thumbUrl);
  photos.length = 0;
  skipped.length = 0;
  titleInput.value = "";
  originalsBox.checked = true;
  originalsBox.indeterminate = false;
  showSkipped();
  render();
  setState("build");
});

function renderHistory(): void {
  const list = loadAlbums();
  $("b-history").hidden = list.length === 0;
  $("b-history-list").replaceChildren(
    ...list.map((a) => {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = `${a.title} · ${a.photos} photos · ${formatBytes(a.size)} · ${a.date.slice(0, 10)}`;
      const open = document.createElement("a");
      open.href = a.link;
      open.target = "_blank";
      open.rel = "noopener";
      open.textContent = "Open";
      li.append(span, open);
      return li;
    }),
  );
}

// ------------------------------------------------------------------ status

function showBusy(status: string): void {
  updateBusy(status, "", undefined);
  setState("busy");
}

function updateBusy(status: string, detail: string, fraction: number | undefined): void {
  setText($("b-status"), status);
  setText($("b-detail"), detail);
  $("b-bar").classList.toggle("is-indeterminate", fraction === undefined);
  $("b-bar-fill").style.width = fraction === undefined ? "" : `${Math.min(100, fraction * 100)}%`;
  $("b-cancel").hidden = paying;
  $("b-keep-open").hidden = !paying;
  if (root.dataset.state !== "busy") setState("busy");
}

function showError(message: string, canResume: boolean): void {
  setText($("b-error"), message);
  $("b-resume").hidden = !canResume;
  setText($("b-resume"), "Resume upload");
  $("b-retry").hidden = true;
  $("b-back").hidden = false;
  setState("error");
}

renderHistory();
render();
setState("build");
void startFamilyAccount(render);
void showUnfinished();
