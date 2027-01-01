/**
 * Stands in for the SDK's client in page tests: asks for payment one group at a time, keeps
 * an unresolved payment locked until it's recovered, and hides error details the way the real
 * core does. Nothing reaches the network.
 */
import { AutonomiError, UploadError, type PaymentProvider, type UploadOptions, type UploadRecovery } from "@withautonomi/ant-browser-sdk";
import { NETWORK, quotes } from "./quotes";

interface Upload {
  next: number;
  pending: boolean;
  costAtto: bigint;
}

export class FakeSdk {
  /** Quotes in each group of the album. Empty means everything is already stored. */
  groups: number[] = [6];
  /** Fail this many times after paying, as if storing was interrupted. */
  storeFailures = 0;
  readonly uploads: { blob: Blob; options: UploadOptions }[] = [];
  #quoted = 0;
  #states = new Map<UploadRecovery, Upload>();
  #quotes = new Map<number, ReturnType<typeof quotes>>();

  readonly client = {
    closed: false,
    close: () => undefined,
    upload: (blob: Blob, options: UploadOptions) => {
      this.uploads.push({ blob, options });
      this.#quotes.clear(); // A new upload gets fresh quotes.
      return this.#run({ next: 0, pending: false, costAtto: 0n }, options);
    },
    resumeUpload: (recovery: UploadRecovery, options: UploadOptions) => {
      const state = this.#states.get(recovery);
      if (!state) throw new Error("Unknown recovery");
      return this.#run(state, options);
    },
  };

  async #run(state: Upload, options: UploadOptions) {
    const { payment, signal, onProgress } = options;
    const context = { report: () => undefined, submitted: () => undefined, ...(signal ? { signal } : {}) };
    try {
      onProgress?.({ operationId: "1", operation: "upload", status: "running", phase: "preparing", message: "Quoted record 1/6", completed: 1, total: 6, unit: "records" });
      for (; state.next < this.groups.length; state.next++) {
        const group = this.#quotesFor(state.next);
        const receipt = state.pending ? await this.#recover(payment!, group) : await this.#pay(payment!, group, state, context);
        state.pending = false;
        state.costAtto += BigInt(receipt.totalAmount);
        onProgress?.({ operationId: "1", operation: "upload", status: "running", phase: "uploading", message: "Stored new record 1/6" });
      }
      if (this.storeFailures-- > 0) throw new AutonomiError("UPLOAD_FAILED", "3 chunks failed to reach quorum");
      return { file: { address: "ab".repeat(32) }, storageCostAtto: state.costAtto.toString(), paymentMode: options.paymentMode, records: 6, payments: [] };
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      const recovery = { discard: async () => undefined } as unknown as UploadRecovery; // Only identity and discard() are used.
      this.#states.set(recovery, state);
      throw new UploadError(err instanceof AutonomiError ? err : new AutonomiError("PAYMENT_FAILED", "Storage payment failed: quote atto-tokens", err), recovery);
    }
  }

  #quotesFor(group: number) {
    let found = this.#quotes.get(group);
    if (!found) {
      found = quotes(this.groups[group]!, 1000 * ++this.#quoted, 1000 * (group + 1));
      this.#quotes.set(group, found);
    }
    return found;
  }

  #pay(payment: PaymentProvider, group: ReturnType<typeof quotes>, state: Upload, context: Parameters<PaymentProvider["pay"]>[2]) {
    state.pending = true; // Journaled before the wallet is asked, as in the real core.
    return payment.pay(NETWORK, group, context);
  }

  async #recover(payment: PaymentProvider, group: ReturnType<typeof quotes>) {
    try {
      return await payment.recover!(NETWORK, group, {}, { report: () => undefined });
    } catch (err) {
      // The real core passes recovery errors through WebAssembly, which keeps only their text.
      throw new AutonomiError("UPLOAD_FAILED", `File upload failed: payment error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
