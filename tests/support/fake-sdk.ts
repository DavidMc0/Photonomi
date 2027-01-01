/**
 * Stands in for the SDK's client in page tests. It follows the order of the real core (ant-core
 * 0.17, `upload_unique_records`): prices for a group are saved in a checkpoint, then a second
 * checkpoint marks the payment as pending, and only then is anyone asked to pay. An upload that
 * carries on with a pending payment looks it up with `recover` and never asks for it again.
 * It also hides error details the way the real core does. Nothing reaches the network.
 */
import { AutonomiError, UploadError, type PaymentProvider, type UploadOptions, type UploadRecovery, type VerifiedStorageQuote } from "@withautonomi/ant-browser-sdk";
import { NETWORK, quotes } from "./quotes";

/** What a checkpoint holds. Opaque to the app, like the real one. */
interface State {
  /** Groups paid for and proven. */
  paid: number[];
  /** Prices fetched and not yet paid, by group. */
  prices: Record<number, VerifiedStorageQuote[]>;
  pending: { group: number; submissions: string[] } | null;
}

/** Where the page can be closed. "priced" is when the price is on screen. */
export type Moment = "before prices" | "priced" | "submitted" | "paid" | "stored";

const newState = (): State => ({ paid: [], prices: {}, pending: null });

export class FakeSdk {
  /** Quotes in each group of the album. Empty means everything is already stored. */
  groups: number[] = [6];
  /** Fail this many times after paying, as if storing was interrupted. */
  storeFailures = 0;
  /** Stop for good at this point, as when the page closes. Cleared once it happens. */
  closeAt: Moment | null = null;
  readonly uploads: { blob: Blob; options: UploadOptions }[] = [];
  #quoted = 0;
  #recoveries = new Map<UploadRecovery, { state: State; blob: Blob }>();
  #stored = new Map<Blob, Set<number>>();

  readonly client = {
    closed: false,
    close: () => undefined,
    upload: (blob: Blob, options: UploadOptions) => {
      this.uploads.push({ blob, options });
      const state: State = options.checkpoint === undefined ? newState() : JSON.parse(options.checkpoint);
      return this.#run(blob, state, options);
    },
    resumeUpload: (recovery: UploadRecovery, options: UploadOptions) => {
      const held = this.#recoveries.get(recovery);
      if (!held) throw new Error("Unknown recovery");
      return this.#run(held.blob, held.state, options);
    },
  };

  async #run(blob: Blob, state: State, options: UploadOptions) {
    const { payment, signal, onProgress } = options;
    if (!payment) throw new Error("No payment provider");
    const save = async () => options.onCheckpoint?.(JSON.stringify(state));
    const stored = this.#stored.get(blob) ?? new Set<number>();
    this.#stored.set(blob, stored);
    let costAtto = 0n;
    try {
      await this.#moment("before prices");
      onProgress?.({ operationId: "1", operation: "upload", status: "running", phase: "preparing", message: "Quoted record 1/6", completed: 1, total: 6, unit: "records" });
      if (state.pending) {
        const { group } = state.pending;
        await this.#recover(payment, state.prices[group]!, state.pending);
        this.#settle(state, group);
        await save();
      }
      for (const [group, count] of this.groups.entries()) {
        if (stored.has(group)) continue;
        if (!state.paid.includes(group)) {
          const prices = (state.prices[group] ??= quotes(count, 1000 * ++this.#quoted, 1000 * (group + 1)));
          await save();
          const pending = (state.pending = { group, submissions: [] as string[] });
          await save();
          const paying = payment.pay(NETWORK, prices, {
            report: () => undefined,
            submitted: async ({ transactionHash }) => {
              pending.submissions.push(transactionHash);
              await save();
              await this.#moment("submitted");
            },
            ...(signal ? { signal } : {}),
          });
          const receipt = await Promise.race([paying, this.#moment("priced").then(() => paying)]);
          costAtto += BigInt(receipt.totalAmount);
          this.#settle(state, group);
          await save();
          await this.#moment("paid");
        }
        onProgress?.({ operationId: "1", operation: "upload", status: "running", phase: "uploading", message: "Stored new record 1/6" });
        if (this.storeFailures-- > 0) throw new AutonomiError("UPLOAD_FAILED", "3 chunks failed to reach quorum");
        stored.add(group);
      }
      await this.#moment("stored");
      return { file: { address: "ab".repeat(32) }, storageCostAtto: costAtto.toString(), paymentMode: options.paymentMode ?? "single", records: 6, payments: [] };
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      const recovery = { discard: async () => undefined } as unknown as UploadRecovery; // Only identity and discard() are used.
      this.#recoveries.set(recovery, { state, blob });
      throw new UploadError(err instanceof AutonomiError ? err : new AutonomiError("PAYMENT_FAILED", "Storage payment failed: quote atto-tokens", err), recovery);
    }
  }

  #settle(state: State, group: number): void {
    state.paid.push(group);
    delete state.prices[group];
    state.pending = null;
  }

  #moment(moment: Moment): Promise<void> {
    if (this.closeAt !== moment) return Promise.resolve();
    this.closeAt = null;
    return new Promise(() => undefined);
  }

  async #recover(payment: PaymentProvider, group: VerifiedStorageQuote[], attempt: unknown) {
    try {
      if (!payment.recover) throw new Error("no recovery support");
      return await payment.recover(NETWORK, group, attempt, { report: () => undefined });
    } catch (err) {
      // The real core passes recovery errors through WebAssembly, which keeps only their text.
      throw new AutonomiError("UPLOAD_FAILED", `File upload failed: payment error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
