/**
 * Album builder: add photos, make thumbnails and previews, then encrypt the
 * whole album into one file, pay once and upload it, and show the share link.
 */
import {
  createManualPaymentProvider,
  getBrowserCapabilities,
  UploadError,
  type ManualPaymentRequest,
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
import { formatMoney, type Money } from "./lib/family-gateway/money";
import { failureView, FamilyUpload, memberMessage, type Question } from "./lib/family-gateway/upload";
import { formatAnt, formatBytes } from "./lib/format";
import { renderVersions } from "./lib/images";
import { readProgress } from "./lib/progress";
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
let recovery: UploadRecovery | null = null;
let paying = false;
/** Set while an album started with a Family account connected is being saved. */
let family: FamilyUpload | null = null;
/** Who pays for this album. Fixed by its first payment. */
let payer: "family" | "wallet" | null = null;
/** The price on screen for the Family account, if it can be accepted. */
let offer: Question | null = null;
/** Starts the current album's upload from the beginning, with the same encrypted file. */
let startUpload: Attempt | null = null;
/** The album being uploaded: its key and summary, kept for resume. */
let pending: { key: Uint8Array<ArrayBuffer>; title: string; credit: string; photos: number; size: number; plan: PaymentPlan } | null = null;

function setState(state: "build" | "busy" | "quote" | "done" | "error"): void {
  applyState(root, state);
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
    family = account && new FamilyUpload(account.gateway, blob.size);
    payer = null;
    pending = { key: rawKey, title, credit, photos: photos.length, size: blob.size, plan };
    startUpload = (client, options) =>
      client.upload(blob, { ...options, visibility: "public", name: "album.photonomi", contentType: "application/octet-stream", paymentMode: plan.mode });
    await upload(startUpload);
  } catch (err) {
    fail(err);
  }
}

type AttemptOptions = { payment: ReturnType<typeof createManualPaymentProvider>; signal: AbortSignal; onProgress: (e: ProgressEvent) => void };
type Attempt = (client: Awaited<ReturnType<typeof getClient>>, options: AttemptOptions) => Promise<UploadResult<PublicFile | import("@withautonomi/ant-browser-sdk").PrivateFile>>;

async function upload(attempt: Attempt): Promise<void> {
  controller ??= new AbortController();
  const { signal } = controller;
  // Once a Family payment may have been made, cancelling would lose track of it.
  paying = Boolean(family?.outcome);
  request = null;
  showBusy("Connecting to Autonomi…");
  const payment = createManualPaymentProvider({
    // Lets a resumed upload look up a payment already made. It's never used to pay without asking.
    ...(family && payer === "family" ? { payment: family.payment } : {}),
    onRequest: (next) => (family && payer !== "wallet" ? checkFamilyPrice(next, family) : showQuote(next)),
  });
  try {
    const client = await getClient();
    signal.throwIfAborted();
    const result = (await attempt(client, { payment, signal, onProgress })) as Result;
    recovery = null;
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
  if (info.cancelled) {
    void recovery?.discard().catch(() => undefined);
    recovery = null;
    forgetUpload();
    setState("build");
    return;
  }
  if (family && payer !== "wallet") {
    // The details are full of terms members never see, so they only go to the console.
    console.warn("Family account upload stopped:", err);
    const view = failureView(family.outcome, info);
    const canResume = recovery !== null && (view.next === "resume" || view.next === "check");
    showError(view.text, canResume);
    if (view.next === "check") setText($("b-resume"), "Check again");
    // With nothing to resume, such as when the network couldn't be reached, start again instead.
    $("b-retry").hidden = !(view.next === "new-price" || (view.next === "resume" && !canResume));
    $("b-back").hidden = !view.canLeave;
    return;
  }
  let text = `${info.message} (${info.code})`;
  if (info.connection) text = "Your browser couldn't connect to Autonomi. Networks that block UDP traffic, like some offices and VPNs, can cause this.";
  showError(text, Boolean(recovery));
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
  if (family && payer !== "wallet") {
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
  const price = formatAnt(next.totalAmountAtto);
  setText($("b-price"), next.merkle ? `Up to ${price}` : price);
  setText(
    $("b-price-detail"),
    pending ? `${pending.photos} photos, ${formatBytes(pending.size)}, ${next.merkle ? "one batch payment" : `${next.quotes.length} storage quotes`}.` : "",
  );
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
  if (payer === null) showFamilyQuote(next);
  familyPayBtn.disabled = true;
  try {
    const check = await upload.check(next);
    if (request !== next || next.status !== "pending") return;
    if (check.action === "pay") return payFromFamily(next, upload);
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
  paying = false;
  payerChoice.hidden = payer !== null;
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
  const size = pending ? `${pending.photos} ${pending.photos === 1 ? "photo" : "photos"}, ${formatBytes(pending.size)}.` : "";
  const limit = inParts ? ` Large albums are paid for in parts, so this is an estimate. It won't go over ${formatMoney(cap)} without asking you again.` : "";
  const already = paid.minorUnits > 0 ? ` ${alreadyPaidText(paid)}` : "";
  const retry = retryOf ? " This is a new price, because your last payment didn't go through and nothing was taken for it." : "";
  setText($("b-family-detail"), size + limit + already + retry);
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
  family.agree(offer);
  payFromFamily(request, family);
});

function payFromFamily(next: ManualPaymentRequest, upload: FamilyUpload): void {
  payer = "family";
  paying = true;
  request = null;
  offer = null;
  showBusy("Paying from your Family account…");
  next.pay(upload.payment).catch(() => undefined);
}

$("b-retry").addEventListener("click", () => {
  if (!startUpload || !family) return;
  // The old attempt keeps its failed payment's quotes, so a new price needs a new upload.
  // Only offered once that payment has definitely failed.
  void recovery?.discard().catch(() => undefined);
  recovery = null;
  family.startAgain();
  if (!family.paid) payer = null;
  closeClient();
  void upload(startUpload);
});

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
    payer = "wallet";
    request = null;
    showBusy("Approve the ANT amount in your wallet…");
    req.pay(w.walletPayment()).catch(() => undefined);
  } catch (err) {
    setText(problem, err instanceof Error ? err.message : String(err));
    problem.hidden = false;
  } finally {
    setText(payBtn, "Connect wallet & pay");
    payBtn.disabled = false;
  }
}

$("b-resume").addEventListener("click", () => {
  const retained = recovery;
  if (!retained) return;
  // Start from a fresh client: after a long failed attempt, the old one can have
  // every seed in its failed-connection cache and give up at once. Recovery
  // handles survive close() and resume on a new client in the same page.
  closeClient();
  family?.askAgain();
  void upload((client, options) => client.resumeUpload(retained, options));
});
$("b-back").addEventListener("click", () => {
  void recovery?.discard().catch(() => undefined);
  recovery = null;
  forgetUpload();
  setState("build");
});

/** Let go of the encrypted album and its Family payments, once there's no going back to them. */
function forgetUpload(): void {
  family = null;
  payer = null;
  offer = null;
  startUpload = null;
}

// ------------------------------------------------------------------ done

let lastRecovery: { title: string; credit?: string; link: string; address: string; key: string; created: string } | null = null;

function finished(result: Result): void {
  if (!pending) return;
  const address = result.file.address;
  const link = new URL(`a/#${linkFragment(address, pending.key)}`, location.href).href;
  const album: SavedAlbum = { title: pending.title, link, photos: pending.photos, size: pending.size, date: new Date().toISOString() };
  saveAlbum(album);
  lastRecovery = { title: pending.title, ...(pending.credit ? { credit: pending.credit } : {}), link, address, key: toBase64Url(pending.key), created: album.date };
  $<HTMLInputElement>("b-link").value = link;
  $<HTMLAnchorElement>("b-open").href = link;
  const byFamily = payer === "wallet" ? null : family;
  setText(
    $("b-paid"),
    byFamily ? familyPaidText(byFamily.paid) : result.storageCostAtto === "0" ? "Already on the network, so there was nothing to pay." : `Paid ${formatAnt(result.storageCostAtto)} for storage (${result.paymentMode} payment, ${result.records} records).`,
  );
  pending = null;
  forgetUpload();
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
