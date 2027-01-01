/**
 * Measures how much storage prices vary between the groups of a large album, to choose
 * MARGIN_PERCENT in `family-gateway/spending.ts`. Only ever fetches prices: there's no wallet or
 * gateway here to pay with, and each request is cancelled as soon as it has a price.
 *
 * In single mode the SDK won't price an album's second group until the first is paid for. So a
 * sample album is made of separate groups of tiny files, each priced as if it came first. Prices
 * depend on which nodes are asked, not on the size of a record (see FINDINGS.md), so tiny files
 * give the same answer as photos.
 */
import { createManualPaymentProvider, type AutonomiClient } from "@withautonomi/ant-browser-sdk";
import { RECORDS_PER_PAYMENT } from "./family-gateway/spending";

/** A small file is stored as three chunks and a list of them. */
const RECORDS_PER_FILE = 4;
const FILE_BYTES = 4096;

export interface GroupPrice {
  readonly records: number;
  readonly attoPerRecord: bigint;
}

export interface PriceSample extends GroupPrice {
  /** 0 is the group a member sees the price of. The rest are only estimated from it. */
  readonly group: number;
  readonly round: number;
}

/** How far later groups rose above the first, in whole percent, rounded up. Below zero means they were cheaper. */
export interface SpreadReport {
  /** All later groups together, which is what the buffer has to cover. */
  readonly averagePercent: number;
  /** The single most expensive later group. */
  readonly worstPercent: number;
}

/** Random files, so nothing is already stored. Price the same ones each time. */
export function sampleAlbum(groups: number): File[][] {
  return Array.from({ length: groups }, (_, group) =>
    Array.from({ length: RECORDS_PER_PAYMENT / RECORDS_PER_FILE }, (_, i) => new File([crypto.getRandomValues(new Uint8Array(FILE_BYTES))], `sample-${group}-${i}.bin`)),
  );
}

/** Price one group, then cancel. */
export async function priceOnly(client: Pick<AutonomiClient, "uploadBatch">, files: readonly File[], signal?: AbortSignal): Promise<GroupPrice> {
  const prices: GroupPrice[] = [];
  const payment = createManualPaymentProvider({
    onRequest: (request) => {
      const records = request.quotes.length;
      if (records > 0) prices.push({ records, attoPerRecord: BigInt(request.totalAmountAtto) / BigInt(records) });
      request.cancel("Only checking the price");
    },
  });
  try {
    // Nothing can be paid, so there's no progress worth keeping.
    await client.uploadBatch([...files], { payment, paymentMode: "single", retainOnFailure: false, onCheckpoint: () => undefined, ...(signal ? { signal } : {}) });
  } catch (err) {
    if (!prices[0]) throw err;
  }
  if (!prices[0]) throw new Error("The network didn't give a price");
  return prices[0];
}

/** The highest rise over every round an album could have been agreed in. Null without a first and a later group. */
export function spreadReport(samples: readonly PriceSample[]): SpreadReport | null {
  const rises = samples
    .filter((s) => s.group === 0 && s.attoPerRecord > 0n)
    .flatMap((first) => {
      const later = samples.filter((s) => s.group > 0 && s.round >= first.round).map((s) => s.attoPerRecord);
      if (later.length === 0) return [];
      const total = later.reduce((sum, price) => sum + price, 0n);
      const highest = later.reduce((max, price) => (price > max ? price : max));
      return [{ average: percentAbove(total, first.attoPerRecord * BigInt(later.length)), worst: percentAbove(highest, first.attoPerRecord) }];
    });
  if (rises.length === 0) return null;
  return { averagePercent: Math.max(...rises.map((r) => r.average)), worstPercent: Math.max(...rises.map((r) => r.worst)) };
}

function percentAbove(price: bigint, base: bigint): number {
  const scaled = (price - base) * 100n;
  // BigInt division rounds towards zero, so only a rise needs rounding up.
  return Number(scaled > 0n ? (scaled + base - 1n) / base : scaled / base);
}
