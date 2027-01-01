import { describe, expect, it, vi } from "vitest";
import type { PaymentProvider, UploadBatchOptions } from "@withautonomi/ant-browser-sdk";
import { priceOnly, sampleAlbum, spreadReport, type PriceSample } from "../src/lib/price-spread";
import { NETWORK, quotes } from "./support/quotes";

const sample = (group: number, round: number, attoPerRecord: bigint): PriceSample => ({ group, round, records: 64, attoPerRecord });

describe("fetching a price", () => {
  /** Asks the provider to pay, as the SDK does, and fails the upload if it doesn't. */
  const clientOf = (pay: (payment: PaymentProvider) => Promise<unknown>) => ({
    uploadBatch: vi.fn(async (_files: readonly unknown[], options?: UploadBatchOptions) => {
      await pay(options!.payment!);
      throw new Error("Should not get this far");
    }),
  });

  it("reads the price per record and cancels before anything is paid", async () => {
    const outcomes: string[] = [];
    const client = clientOf((payment) =>
      payment.pay(NETWORK, quotes(4), { report: () => undefined, submitted: () => void outcomes.push("submitted") }).catch((err: unknown) => {
        outcomes.push("cancelled");
        throw err;
      }),
    );
    expect(await priceOnly(client, [])).toEqual({ records: 4, attoPerRecord: 300n });
    expect(outcomes).toEqual(["cancelled"]);
    expect(client.uploadBatch.mock.lastCall![1]).toMatchObject({ paymentMode: "single", retainOnFailure: false });
  });

  it("passes on a failure to get a price", async () => {
    await expect(priceOnly(clientOf(() => Promise.reject(new Error("no route"))), [])).rejects.toThrow("no route");
  });
});

describe("the sample album", () => {
  it("has groups of 16 different files, which is 64 records each", async () => {
    const groups = sampleAlbum(2);
    expect(groups.map((g) => g.length)).toEqual([16, 16]);
    const contents = await Promise.all(groups.flat().map((f) => f.text()));
    expect(new Set(contents).size).toBe(32);
  });
});

describe("the buffer needed", () => {
  it("compares later groups with the first, from each time an album could have been agreed", () => {
    const report = spreadReport([sample(0, 0, 100n), sample(1, 0, 110n), sample(2, 0, 90n), sample(0, 1, 200n), sample(1, 1, 150n), sample(2, 1, 130n)]);
    // Agreed in round 0: later prices 110, 90, 150, 130 average 120 against 100. Agreed in round 1: 140 against 200.
    expect(report).toEqual({ averagePercent: 20, worstPercent: 50 });
  });

  it("rounds up, and goes below zero when later groups are cheaper", () => {
    expect(spreadReport([sample(0, 0, 300n), sample(1, 0, 301n)])).toEqual({ averagePercent: 1, worstPercent: 1 });
    expect(spreadReport([sample(0, 0, 100n), sample(1, 0, 80n)])).toEqual({ averagePercent: -20, worstPercent: -20 });
  });

  it("says nothing until there's a first and a later group to compare", () => {
    expect(spreadReport([sample(0, 0, 100n)])).toBeNull();
    expect(spreadReport([sample(1, 0, 100n)])).toBeNull();
  });
});
