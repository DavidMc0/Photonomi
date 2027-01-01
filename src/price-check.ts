/** Developer tool on the test page: how much do prices vary between the groups of a large album? Pays nothing. */
import { closeClient, describeError, getClient } from "./lib/client";
import { MARGIN_PERCENT } from "./lib/family-gateway/spending";
import { formatAnt } from "./lib/format";
import { priceOnly, sampleAlbum, spreadReport, type PriceSample } from "./lib/price-spread";
import { $, bindCopy, setText } from "./lib/ui";

const startBtn = $<HTMLButtonElement>("pc-start");
const stopBtn = $<HTMLButtonElement>("pc-stop");
let controller: AbortController | null = null;
let rows: { at: string; sample: PriceSample }[] = [];

startBtn.addEventListener("click", () => void run());
stopBtn.addEventListener("click", () => controller?.abort());
bindCopy($<HTMLButtonElement>("pc-copy"), markdown);

async function run(): Promise<void> {
  const groups = numberFrom("pc-groups");
  const rounds = numberFrom("pc-rounds");
  const minutes = numberFrom("pc-minutes");
  controller = new AbortController();
  const { signal } = controller;
  rows = [];
  show();
  startBtn.disabled = true;
  stopBtn.hidden = false;
  try {
    const album = sampleAlbum(groups);
    for (let round = 0; round < rounds; round++) {
      if (round > 0) {
        status(`Waiting ${minutes} min before round ${round + 1} of ${rounds}. Keep this page open.`);
        await wait(minutes * 60_000, signal);
      }
      for (const [group, files] of album.entries()) {
        status(`Round ${round + 1} of ${rounds}: getting prices for group ${group + 1} of ${groups}. This can take a minute or two.`);
        const price = await priceOnly(await getClient(), files, signal);
        signal.throwIfAborted();
        rows.push({ at: new Date().toISOString().slice(11, 19), sample: { ...price, group, round } });
        show();
      }
      closeClient(); // The next round finds its nodes afresh, as an upload would.
    }
    status("Finished. Nothing was paid.");
  } catch (err) {
    closeClient();
    status(signal.aborted ? "Stopped. Nothing was paid." : `Stopped: ${describeError(err).message} Nothing was paid.`);
  } finally {
    controller = null;
    startBtn.disabled = false;
    stopBtn.hidden = true;
  }
}

/** A whole number from an input, kept within its own min and max. */
function numberFrom(id: string): number {
  const input = $<HTMLInputElement>(id);
  const value = Math.round(Number(input.value) || Number(input.defaultValue));
  return Math.min(Number(input.max), Math.max(Number(input.min), value));
}

const status = (text: string): void => setText($("pc-status"), text);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
}

const cells = ({ at, sample }: (typeof rows)[number]): string[] => [
  String(sample.round + 1),
  `${at} UTC`,
  sample.group === 0 ? "1 (the price shown)" : String(sample.group + 1),
  String(sample.records),
  formatAnt(sample.attoPerRecord),
];

function show(): void {
  $("pc-results").hidden = rows.length === 0;
  $("pc-rows").replaceChildren(
    ...rows.map((row) => {
      const tr = document.createElement("tr");
      for (const text of cells(row)) tr.append(Object.assign(document.createElement("td"), { textContent: text }));
      return tr;
    }),
  );
  setText($("pc-summary"), summary());
}

function summary(): string {
  const report = spreadReport(rows.map((r) => r.sample));
  if (!report) return "";
  return `Later groups cost up to ${report.averagePercent}% more than the first on average, and ${report.worstPercent}% more at worst. The buffer is ${MARGIN_PERCENT}%, and has to cover the average.`;
}

function markdown(): string {
  const table = [["Round", "Time", "Group", "Records", "Price per record"], ["---", "---", "---", "---", "---"], ...rows.map(cells)];
  return [`### Price spread, ${new Date().toISOString().slice(0, 10)}`, "", ...table.map((r) => `| ${r.join(" | ")} |`), "", summary()].join("\n");
}
