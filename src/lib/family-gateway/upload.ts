/** One album being saved with a Family account: its payments, what's been agreed, and what to do when something fails. */
import type { ManualPaymentRequest, PaymentProvider } from "@withautonomi/ant-browser-sdk";
import type { FamilyGateway } from "./client";
import { GatewayError, problemText } from "./errors";
import type { Money } from "./money";
import { familyPayment, paymentId, paymentRequest, type PaymentOutcome } from "./payment";
import type { Member } from "./protocol";
import { agree, askAgain, decide, newSpending, paymentFailed, type Offer, type Spending } from "./spending";

export type PriceCheck =
  /** Within what the member already agreed to. */
  | { readonly action: "pay" }
  | Question;

/** A price the member has to agree to before anything is paid. */
export interface Question {
  readonly action: "ask";
  readonly offer: Offer;
  readonly member: Member;
  /** The allowance covers the whole estimate. */
  readonly affordable: boolean;
  /** The gateway's name for this payment. */
  readonly paymentId: string;
  /** The payment that failed, if this price is for trying it again. */
  readonly retryOf: string | null;
}

export class FamilyUpload {
  readonly payment: PaymentProvider;
  #spending: Spending;
  #outcome: PaymentOutcome | null = null;
  /** The last question the member said yes to. */
  #agreed: Pick<Question, "paymentId" | "retryOf"> | null = null;

  constructor(
    private readonly gateway: FamilyGateway,
    albumBytes: number,
  ) {
    this.#spending = newSpending(albumBytes);
    this.payment = familyPayment({
      gateway,
      retryOf: (id) => (this.#agreed?.paymentId === id ? this.#agreed.retryOf : null),
      onOutcome: (outcome) => {
        this.#outcome = outcome;
        if (outcome.status === "refused" || outcome.status === "reverted") this.#spending = paymentFailed(this.#spending);
      },
    });
  }

  /** How the latest payment stands, or null before the first. */
  get outcome(): PaymentOutcome | null {
    return this.#outcome;
  }

  /** Approved so far, less failed payments. Null if nothing has been. */
  get paid(): Money | null {
    return this.#spending.spent?.minorUnits ? this.#spending.spent : null;
  }

  /** Price the next group of quotes, and see whether it's already agreed. Spends nothing. */
  async check({ network, quotes }: Pick<ManualPaymentRequest, "network" | "quotes">): Promise<PriceCheck> {
    const { price, retryOf } = await this.gateway.preview(paymentRequest(network, quotes));
    // Trying a failed payment again always needs a yes, even within what was already agreed.
    const decision = decide(retryOf === null ? this.#spending : askAgain(this.#spending), price, quotes.length);
    if (decision.action === "pay") {
      this.#spending = decision.spending;
      return { action: "pay" };
    }
    const { offer } = decision;
    const member = await this.gateway.me();
    const left = member.allowanceLeft;
    const affordable = left.currency !== offer.estimate.currency || offer.estimate.minorUnits - offer.paid.minorUnits <= left.minorUnits;
    return { action: "ask", offer, member, affordable, paymentId: await paymentId(quotes), retryOf };
  }

  agree({ offer, paymentId, retryOf }: Question): void {
    this.#spending = agree(this.#spending, offer);
    this.#agreed = { paymentId, retryOf };
  }

  /** Before resuming: nothing more is paid without asking. */
  askAgain(): void {
    this.#spending = askAgain(this.#spending);
  }

  /** Before uploading the album again from the beginning, once its latest payment has definitely failed. */
  startAgain(): void {
    this.askAgain();
    this.#outcome = this.paid ? { status: "confirmed" } : null;
  }
}

/** What to tell a member when an upload stops, and what they can safely do next. */
export interface FailureView {
  readonly text: string;
  /**
   * resume: carry on with the upload, which pays for nothing twice.
   * check: look up a payment whose outcome isn't known.
   * new-price: nothing was taken for the last payment, so fresh prices are safe.
   */
  readonly next: "resume" | "check" | "new-price" | "none";
  /** Leaving would lose track of a payment that may have been made. */
  readonly canLeave: boolean;
}

export function failureView(outcome: PaymentOutcome | null, { connection }: { connection: boolean }): FailureView {
  switch (outcome?.status) {
    case "refused":
      return { text: `${problemText({ kind: "refused", code: outcome.code })} Nothing was taken for this payment.`, next: "new-price", canLeave: true };
    case "reverted":
      return { text: "The payment didn't go through, and nothing was taken for it. You can get a new price and try again with the same album.", next: "new-price", canLeave: true };
    case "not_found":
      return { text: "Your Family account has no record of a payment for this album, so it hasn't been saved. Go back and start again.", next: "none", canLeave: true };
    case "unknown":
      return { text: "We don't know yet whether the payment went through. Keep this page open, wait a minute, then check again. You won't be charged twice.", next: "check", canLeave: false };
    case "confirmed":
      return { text: "Your album isn't fully saved yet. Keep this page open and resume the upload. You won't pay again for anything that's already paid for.", next: "resume", canLeave: true };
    case undefined:
      return {
        text: connection
          ? "Your browser couldn't connect to the storage network. Some offices and VPNs block it, so try another connection."
          : "Something went wrong while getting the price. Nothing has been paid. Try again in a minute.",
        next: "resume",
        canLeave: true,
      };
  }
}

/** A message that's safe to show a member, whatever went wrong. */
export const memberMessage = (err: unknown): string => (err instanceof GatewayError ? err.message : problemText({ kind: "unavailable" }));
