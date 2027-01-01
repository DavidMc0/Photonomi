/**
 * Pays for storage through a Family Gateway, as an SDK PaymentProvider.
 *
 * The gateway names each payment after its quotes, so repeating a request finds the original
 * payment instead of making another. Anything short of a clear answer is "unknown", which the
 * SDK must see as a rejection: reporting a failure would invite a second payment.
 */
import { createPaymentSubmission, type PaymentNetwork, type PaymentProvider, type VerifiedStorageQuote } from "@withautonomi/ant-browser-sdk";
import { sha256Hex } from "../bytes";
import type { FamilyGateway } from "./client";
import { isTemporary, paymentAfter, problemOf } from "./errors";
import { PROTOCOL_VERSION, type GatewayErrorCode, type Payment, type PaymentRequest } from "./protocol";

/** How the latest payment stands. The SDK turns errors into text on some paths, so this is reported separately. */
export type PaymentOutcome =
  | { readonly status: "confirmed" }
  /** The gateway said no before sending anything. */
  | { readonly status: "refused"; readonly code: GatewayErrorCode }
  /** Sent, but it failed on the network and nothing was spent from the allowance. */
  | { readonly status: "reverted" }
  /** Looked up later, and the gateway has no record of it. */
  | { readonly status: "not_found"; readonly paymentId: string }
  /** It may or may not have been paid. Never pay again in this state. */
  | { readonly status: "unknown" };

export class FamilyPaymentError extends Error {
  constructor(readonly outcome: Exclude<PaymentOutcome, { status: "confirmed" }>) {
    super(`Family account payment: ${outcome.status}`);
    this.name = "FamilyPaymentError";
  }
}

export interface FamilyPaymentOptions {
  readonly gateway: FamilyGateway;
  readonly onOutcome: (outcome: PaymentOutcome) => void;
  /** The reverted payment that a payment would retry, if the member has agreed to that. */
  readonly retryOf?: (paymentId: string) => string | null;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Waits before repeating a payment request that got no reply. */
const RETRY_DELAYS_MS = [1000, 2000, 4000];
const POLL_MS = 1500;
/** About three minutes. Arbitrum usually confirms in seconds. */
const MAX_POLLS = 120;

export function paymentRequest(
  { chainId, paymentTokenAddress, paymentVaultAddress }: PaymentNetwork,
  quotes: readonly VerifiedStorageQuote[],
  agreedRetryOf: string | null = null,
): PaymentRequest {
  return {
    protocolVersion: PROTOCOL_VERSION,
    paymentType: "single",
    network: { chainId, paymentTokenAddress, paymentVaultAddress },
    quotes,
    ...(agreedRetryOf === null ? {} : { retryOf: agreedRetryOf, retryConfirmed: true }),
  };
}

/** SHA-256 of the sorted quote hashes. The gateway computes the same value. */
export function paymentId(quotes: readonly VerifiedStorageQuote[]): Promise<string> {
  const hashes = quotes.map((q) => q.quoteHash.toLowerCase().replace(/^0x/, "")).sort();
  return sha256Hex(new TextEncoder().encode(hashes.join("")));
}

export function familyPayment({ gateway, onOutcome, retryOf = () => null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: FamilyPaymentOptions): PaymentProvider {
  const fail = (outcome: FamilyPaymentError["outcome"]): never => {
    onOutcome(outcome);
    throw new FamilyPaymentError(outcome);
  };

  /** Send the payment request, repeating it until the gateway gives a clear answer. */
  async function send(request: PaymentRequest): Promise<Payment> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await gateway.pay(request);
      } catch (err) {
        const problem = problemOf(err);
        if (problem?.kind === "refused") {
          // After an unclear reply the first request may have been paid, whatever this one says.
          if (attempt === 0 && paymentAfter(problem) === "unpaid") return fail({ status: "refused", code: problem.code });
          if (!isTemporary(problem)) return fail({ status: "unknown" });
        }
        const delay = RETRY_DELAYS_MS[attempt];
        if (delay === undefined) return fail({ status: "unknown" });
        await sleep(delay);
      }
    }
  }

  /** Follow one payment until it settles. Only ever looks it up. */
  async function settle(id: string, totalAmount: string, submitted?: Payment): Promise<Payment> {
    let payment = submitted;
    for (let poll = 0; poll <= MAX_POLLS; poll++) {
      if (payment) {
        // Not the payment that was asked for, so nothing it says can be relied on.
        if (payment.id !== id || payment.totalAmount !== totalAmount) return fail({ status: "unknown" });
        if (payment.status === "confirmed") onOutcome({ status: "confirmed" });
        if (payment.status === "reverted") onOutcome({ status: "reverted" });
        if (payment.status !== "submitted") return payment;
      }
      if (payment || poll > 0) await sleep(POLL_MS);
      try {
        payment = await gateway.payment(id);
      } catch (err) {
        const problem = problemOf(err);
        if (problem?.kind === "not_found" && !submitted) return fail({ status: "not_found", paymentId: id });
        // A brief fault doesn't matter; anything else won't change by asking again.
        if (!isTemporary(problem)) return fail({ status: "unknown" });
      }
    }
    return fail({ status: "unknown" });
  }

  return {
    async pay(network, quotes, context) {
      if (quotes.length === 0) return { totalAmount: "0" };
      context.signal?.throwIfAborted();
      const totalAmount = quoteTotal(quotes);
      const id = await paymentId(quotes);
      // Until the gateway says otherwise, so that nothing unexpected can look like "not paid".
      onOutcome({ status: "unknown" });
      const sent = await send(paymentRequest(network, quotes, retryOf(id)));
      const submission = createPaymentSubmission({ transactionHash: sent.transactionHash, totalAmount }, async () => {
        const { status, transactionHash } = await settle(id, totalAmount, sent);
        return status === "reverted"
          ? { status: "failed", reason: "The Family account's payment failed", cause: new FamilyPaymentError({ status: "reverted" }) }
          : { status: "confirmed", receipt: { transactionHash, totalAmount } };
      });
      // The SDK saves the hash here, so it must come before any waiting.
      await context.submitted(submission);
      const settlement = await submission.wait();
      if (settlement.status === "failed") throw settlement.cause;
      return settlement.receipt;
    },

    async recover(_network, quotes) {
      const totalAmount = quoteTotal(quotes);
      const { status, transactionHash } = await settle(await paymentId(quotes), totalAmount);
      if (status === "reverted") throw new FamilyPaymentError({ status: "reverted" });
      return { transactionHash, totalAmount };
    },
  };
}

const quoteTotal = (quotes: readonly VerifiedStorageQuote[]): string => quotes.reduce((sum, q) => sum + BigInt(q.amount), 0n).toString();
