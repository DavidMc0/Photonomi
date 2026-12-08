/**
 * Milestone 2: the private round trip. Upload one photo privately through the
 * browser wallet, then read it back from its DataMap, both whole and by range,
 * and record the timings that go into FINDINGS.md.
 */
import {
  createManualPaymentProvider,
  getBrowserCapabilities,
  UploadError,
  type AutonomiClient,
  type ManualPaymentRequest,
  type PaymentProvider,
  type PrivateFile,
  type PrivateFileReference,
  type ProgressEvent,
  type PublicFile,
  type UploadRecovery,
  type UploadResult,
} from "@withautonomi/ant-browser-sdk";
import { bytesEqual, fromBase64, sha256Hex, toBase64 } from "./lib/bytes";
import { describeError, getClient } from "./lib/client";
import { formatAnt, formatBytes } from "./lib/format";
import { readProgress } from "./lib/progress";
import { loadSaved, savePrivateUpload, type SavedPrivateUpload } from "./lib/saved";
import { bindThemeToggles } from "./lib/theme";
import { $, applyState, bindCopy, setText } from "./lib/ui";

type WalletModule = typeof import("./lib/wallet");
let wallet: WalletModule | undefined;
const loadWallet = async (): Promise<WalletModule> => (wallet ??= await import("./lib/wallet"));

type Result = UploadResult<PublicFile | PrivateFile>;
type AttemptOptions = { payment: PaymentProvider; signal: AbortSignal; onProgress: (e: ProgressEvent) => void };
type Attempt = (client: AutonomiClient, options: AttemptOptions) => Promise<Result>;

const RANGE_BYTES = 64 * 1024;

bindThemeToggles();

const root = $("rt");
const fileInput = $<HTMLInputElement>("rt-file");
const payBtn = $<HTMLButtonElement>("rt-pay");
const problem = $("rt-problem");

let picked: File | null = null;
let pickedHash: Promise<string> | null = null;
let request: ManualPaymentRequest | null = null;
let controller: AbortController | null = null;
let recovery: UploadRecovery | null = null;
let paying = false;
let busy = false;
let startedAt = 0;
let quotedAt = 0;
let paidAt = 0;

// ------------------------------------------------------------------ measurements

interface Row {
  label: string;
  value: string;
}
const rows: Row[] = [];

function record(label: string, value: string): void {
  rows.push({ label, value });
  const tr = document.createElement("tr");
  const th = document.createElement("th");
  const td = document.createElement("td");
  th.textContent = label;
  td.textContent = value;
  tr.append(th, td);
  $("rt-rows").append(tr);
  $("rt-results").hidden = false;
}

const ms = (start: number, end = performance.now()) => `${Math.round(end - start).toLocaleString("en-US")} ms`;

function rate(bytes: number, start: number, end = performance.now()): string {
  const seconds = (end - start) / 1000;
  return seconds > 0 ? `${formatBytes(bytes / seconds)}/s` : "";
}

function markdown(): string {
  const lines = [
    `### Round trip, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    `Browser: ${navigator.userAgent}`,
    "",
    "| Measurement | Value |",
    "| --- | --- |",
    ...rows.map((r) => `| ${r.label} | ${r.value.replace(/\|/g, "\\|")} |`),
  ];
  return lines.join("\n");
}

// ------------------------------------------------------------------ connection

let connectMeasured = false;

/** The page's one client. The first call is the cold connect, and is timed. */
async function client(): Promise<AutonomiClient> {
  if (connectMeasured) return getClient();
  const start = performance.now();
  const c = await getClient((e) => showProgress(e));
  if (!connectMeasured) {
    connectMeasured = true;
    record("Cold connect", ms(start));
  }
  return c;
}

// ------------------------------------------------------------------ upload

function setState(state: "pick" | "busy" | "quote" | "done" | "error"): void {
  applyState(root, state);
}

fileInput.addEventListener("change", () => {
  picked = fileInput.files?.[0] ?? null;
  pickedHash = picked ? sha256Hex(picked) : null;
  $<HTMLButtonElement>("rt-start").disabled = !picked;
  setText($("rt-picked"), picked ? `${picked.name} · ${formatBytes(picked.size)}` : "");
});

$("rt-start").addEventListener("click", () => {
  if (!picked || busy) return;
  const support = getBrowserCapabilities().operations.uploadBlob;
  if (!support.available) {
    return showError(`This browser can't upload files. It's missing: ${support.missing.join(", ")}.`, false);
  }
  const file = picked;
  record("Photo", `${file.name} (${formatBytes(file.size)})`);
  void run((c, options) => c.upload(file, { ...options, visibility: "private" }));
});

$("rt-resume").addEventListener("click", () => {
  const retained = recovery;
  if (!retained || busy) return;
  void run((c, options) => c.resumeUpload(retained, options));
});

function cancel(): void {
  if (paying) return;
  request?.cancel("Cancelled before payment");
  controller?.abort(new DOMException("Upload cancelled", "AbortError"));
}
$("rt-cancel").addEventListener("click", cancel);
$("rt-quote-cancel").addEventListener("click", cancel);
$("rt-another").addEventListener("click", () => setState("pick"));

payBtn.addEventListener("click", () => void pay());

async function run(attempt: Attempt): Promise<void> {
  busy = true;
  paying = false;
  request = null;
  controller = new AbortController();
  const { signal } = controller;
  startedAt = performance.now();
  quotedAt = 0;
  paidAt = 0;
  showBusy("Connecting to Autonomi…");

  const payment = createManualPaymentProvider({ onRequest: (next) => showQuote(next) });
  try {
    const c = await client();
    signal.throwIfAborted();
    const result = await attempt(c, { payment, signal, onProgress: showProgress });
    recovery = null;
    await finished(result);
  } catch (err) {
    if (err instanceof UploadError && err.recovery) recovery = err.recovery;
    const info = describeError(err);
    showError(info.cancelled ? "Cancelled." : `${info.message} (${info.code})`, Boolean(recovery));
  } finally {
    busy = false;
    paying = false;
    request = null;
    controller = null;
  }
}

function showQuote(next: ManualPaymentRequest): void {
  request = next;
  if (!quotedAt) {
    quotedAt = performance.now();
    record("Encrypt + get quotes", ms(startedAt, quotedAt));
  }
  const price = formatAnt(next.totalAmountAtto);
  setText($("rt-price"), next.merkle ? `Up to ${price}` : price);
  setText($("rt-quotes"), next.merkle ? "Merkle payment" : `${next.quotes.length} quotes`);
  problem.hidden = true;
  setState("quote");
}

async function pay(): Promise<void> {
  const pending = request;
  if (!pending || pending.status !== "pending") return;
  payBtn.disabled = true;
  problem.hidden = true;
  try {
    const w = await loadWallet();
    const funds = await w.connectWallet(pending.network);
    const cost = BigInt(pending.totalAmountAtto);
    if (funds.ant < cost) {
      throw new w.WalletProblem(`This upload costs ${formatAnt(cost)}, but the wallet has ${formatAnt(funds.ant)} on Arbitrum One.`);
    }
    if (funds.eth === 0n) throw new w.WalletProblem("The wallet has no ETH on Arbitrum One for the network fee.");
    if (pending.status !== "pending") return;
    paying = true;
    request = null;
    showBusy("Approve the ANT amount in your wallet…");
    // A failed payment also fails the upload, which shows the error.
    pending.pay(w.walletPayment()).then(
      () => (paidAt = performance.now()),
      () => undefined,
    );
  } catch (err) {
    setText(problem, err instanceof Error ? err.message : String(err));
    problem.hidden = false;
  } finally {
    payBtn.disabled = false;
  }
}

async function finished(result: Result): Promise<void> {
  const end = performance.now();
  const file = result.file as PrivateFile;
  if (paidAt) record("Payment confirmed → stored", ms(paidAt, end));
  record("Upload total (incl. wallet prompts)", ms(startedAt, end));
  record("Cost", result.storageCostAtto === "0" ? "Nothing to pay (already stored)" : formatAnt(result.storageCostAtto));
  record("Payment mode", result.paymentMode);
  record("Records stored", String(result.records));
  record("Chunks", String(file.chunks.length));
  record("DataMap size", `${file.dataMap.length.toLocaleString("en-US")} bytes`);

  const saved: SavedPrivateUpload = {
    name: picked?.name ?? file.name,
    size: file.size,
    contentType: file.contentType,
    dataMap: toBase64(file.dataMap),
    sha256: (await pickedHash) ?? "",
    date: new Date().toISOString(),
    costAtto: result.storageCostAtto,
    ...(result.transactionHash ? { tx: result.transactionHash } : {}),
  };
  const kept = savePrivateUpload(saved);
  renderSaved();
  setText(
    $("rt-done-note"),
    kept
      ? "Its DataMap is saved in this browser (see below). Save the .datamap file too: it's the only key to this photo."
      : "This browser wouldn't save the DataMap. Save the .datamap file now: it's the only key to this photo.",
  );
  $("rt-done-save").onclick = () => saveDataMap(saved);
  setState("done");
  await readBack(saved);
}

// ------------------------------------------------------------------ read back

interface ReadTarget {
  name: string;
  contentType: string;
  dataMap: Uint8Array;
  /** Hex SHA-256 of the original, when known. */
  sha256?: string;
}

async function readBack(target: ReadTarget | SavedPrivateUpload): Promise<void> {
  const t: ReadTarget = typeof target.dataMap === "string" ? { ...target, dataMap: fromBase64(target.dataMap) } : (target as ReadTarget);
  const ref: PrivateFileReference = { dataMap: t.dataMap, name: t.name, contentType: t.contentType };
  setText($("rt-read-status"), `Reading ${t.name} back from its DataMap…`);
  $("rt-read-status").hidden = false;
  try {
    const c = await client();

    // Range reads first, so they aren't served from chunks the full download already fetched.
    let start = performance.now();
    const reader = await c.openFile(ref);
    record("Open from DataMap", ms(start));
    const ranges: { label: string; at: number; bytes: Uint8Array }[] = [];
    try {
      const size = reader.size;
      const spots: [string, number][] = [
        ["start", 0],
        ["middle", Math.max(0, Math.floor(size / 2) - RANGE_BYTES / 2)],
        ["end", Math.max(0, size - RANGE_BYTES)],
      ];
      for (const [label, at] of spots) {
        start = performance.now();
        const bytes = await reader.read(at, RANGE_BYTES);
        record(`readRange ${formatBytes(bytes.length)} at ${label}`, ms(start));
        ranges.push({ label, at, bytes });
      }
    } finally {
      reader.close();
    }

    start = performance.now();
    const whole = await c.download(ref, { onProgress: showProgress });
    const end = performance.now();
    record("Full download", `${ms(start, end)} (${rate(whole.bytes.length, start, end)})`);

    const rangesMatch = ranges.every((r) => bytesEqual(r.bytes, whole.bytes.subarray(r.at, r.at + r.bytes.length)));
    record("Range reads match the download", rangesMatch ? "Yes" : "NO");
    const hash = await sha256Hex(whole.bytes);
    record("Matches the original (SHA-256)", t.sha256 ? (hash === t.sha256 ? "Yes" : "NO") : `Original unknown; SHA-256 ${hash.slice(0, 16)}…`);

    const img = $<HTMLImageElement>("rt-image");
    if (img.src) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(whole.blob);
    img.alt = t.name;
    $("rt-image-wrap").hidden = !t.contentType.startsWith("image/");
    setText($("rt-read-status"), `Read ${t.name} back: ${formatBytes(whole.bytes.length)}.`);
  } catch (err) {
    const info = describeError(err);
    setText($("rt-read-status"), `Read-back failed: ${info.message} (${info.code})`);
  }
}

$("rt-datamap").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const name = file.name.replace(/\.datamap$/i, "");
  record("Read back from .datamap file", name);
  await readBack({ name, contentType: /\.jpe?g$/i.test(name) ? "image/jpeg" : "application/octet-stream", dataMap: new Uint8Array(await file.arrayBuffer()) });
});

// ------------------------------------------------------------------ saved uploads

function saveDataMap(entry: SavedPrivateUpload): void {
  const blob = new Blob([fromBase64(entry.dataMap)], { type: "application/octet-stream" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${entry.name}.datamap`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function renderSaved(): void {
  const list = loadSaved();
  const ul = $("rt-saved-list");
  ul.replaceChildren();
  $("rt-saved").hidden = list.length === 0;
  for (const entry of list) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${entry.name} · ${formatBytes(entry.size)} · ${entry.date.slice(0, 16).replace("T", " ")}`;
    const read = document.createElement("button");
    read.type = "button";
    read.textContent = "Read back";
    read.onclick = () => {
      record("Read back saved upload", entry.name);
      void readBack(entry);
    };
    const save = document.createElement("button");
    save.type = "button";
    save.className = "secondary";
    save.textContent = ".datamap";
    save.onclick = () => saveDataMap(entry);
    li.append(label, read, save);
    ul.append(li);
  }
}

// ------------------------------------------------------------------ status

function showBusy(status: string): void {
  setText($("rt-status"), status);
  setText($("rt-detail"), "");
  $("rt-bar-fill").style.width = "";
  $("rt-bar").classList.add("is-indeterminate");
  $("rt-cancel").hidden = paying;
  setState("busy");
}

function showProgress(e: ProgressEvent): void {
  if (e.status !== "running") return;
  // Progress from earlier steps can arrive while the price is on screen; keep the price up.
  if (root.dataset.state === "quote") return;
  const view = readProgress(e);
  setText($("rt-detail"), e.message);
  const bar = $("rt-bar");
  bar.classList.toggle("is-indeterminate", view.fraction === undefined);
  $("rt-bar-fill").style.width = view.fraction === undefined ? "" : `${view.fraction * 100}%`;
  if (busy) {
    const phase = (e as { phase?: string }).phase;
    const status: Record<string, string> = {
      connecting: "Connecting to Autonomi…",
      lookup: "Getting storage prices…",
      preparing: "Getting storage prices…",
      staging: "Encrypting the photo…",
      approval: "Approve the ANT amount in your wallet…",
      payment: "Confirm the payment in your wallet…",
      uploading: "Storing the photo on the network…",
    };
    if (phase && status[phase]) setText($("rt-status"), status[phase]);
    $("rt-cancel").hidden = paying;
  }
}

function showError(message: string, canResume: boolean): void {
  setText($("rt-error"), message);
  $("rt-resume").hidden = !canResume;
  setState("error");
}

$("rt-again").addEventListener("click", () => {
  void recovery?.discard().catch(() => undefined);
  recovery = null;
  setState("pick");
});

bindCopy($<HTMLButtonElement>("rt-copy"), markdown);
renderSaved();
setState("pick");
