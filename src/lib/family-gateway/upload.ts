/** One album being saved with a Family account: its payments, what's been agreed, and what to do when something fails. */
import type { ManualPaymentRequest, PaymentProvider } from "@withautonomi/ant-browser-sdk";
import type { FamilyGateway } from "./client";
import { GatewayError, problemOf, problemText } from "./errors";
import type { PaymentStage, UploadProgress } from "../recovery/record";
import type { Money } from "./money";
import { familyPayment, paymentId, paymentRequest, type PaymentOutcome } from "./payment";
import type { GatewayErrorCode, Member, Preview } from "./protocol";
import { agree, askAgain, decide, isPaidInFull, paymentFailed, type Offer, type Spending } from "./spending";

export type PriceCheck =
  /** Within what the member already agreed to. */
  | { readonly action: "pay" }
  /** A payment the gateway had no record of has turned up, so this one isn't needed. */
  | { readonly action: "already-paid" }
  /** These prices can't be used any more, so new ones are needed. */
  | { readonly action: "new-price"; readonly code: GatewayErrorCode }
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
  #outcome: PaymentOutcome | null;
  #missing: string | null;
  /** The last question the member said yes to. */
  #agreed: Pick<Question, "paymentId" | "retryOf"> | null = null;

  constructor(
    private readonly gateway: FamilyGateway,
    { spending, payment, missing }: Pick<UploadProgress, "spending" | "payment" | "missing">,
    private readonly onConfirmed: () => void = () => undefined,
  ) {
    // Nothing agreed before the page closed still counts.
    this.#spending = askAgain(spending);
    this.#missing = missing?.paymentId ?? null;
    this.#outcome = this.#outcomeOf(payment);
    this.payment = familyPayment({
      gateway,
      retryOf: (id) => (this.#agreed?.paymentId === id ? this.#agreed.retryOf : null),
      onOutcome: (outcome) => {
        this.#outcome = outcome;
        if (outcome.status === "confirmed") {
          this.#missing = null;
          this.onConfirmed();
        }
        if (outcome.status === "refused" || outcome.status === "reverted") this.#spending = paymentFailed(this.#spending);
      },
    });
  }

  /** How the latest payment stands, or null before the first. */
  get outcome(): PaymentOutcome | null {
    return this.#outcome;
  }

  get spending(): Spending {
    return this.#spending;
  }

  /** The whole album has been paid for once already. */
  get paidInFull(): boolean {
    return isPaidInFull(this.#spending);
  }

  /** Approved so far, less failed payments. Null if nothing has been. */
  get paid(): Money | null {
    return this.#spending.spent?.minorUnits ? this.#spending.spent : null;
  }

  /** Price the next group of quotes, and see whether it's already agreed. Spends nothing. */
  async check({ network, quotes }: Pick<ManualPaymentRequest, "network" | "quotes">): Promise<PriceCheck> {
    if (await this.missingPaymentFound()) return { action: "already-paid" };
    let preview: Preview;
    try {
      preview = await this.gateway.preview(paymentRequest(network, quotes));
    } catch (err) {
      const problem = problemOf(err);
      if (problem?.kind !== "refused" || (problem.code !== "quote_expired" && problem.code !== "quote_invalid")) throw err;
      this.#outcome = { status: "refused", code: problem.code };
      return { action: "new-price", code: problem.code };
    }
    const { price, retryOf } = preview;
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

  /**
   * Look again for a payment the gateway had no record of. It may have been on its way, and by
   * now the gateway would allow another one for the same album.
   */
  async missingPaymentFound(): Promise<boolean> {
    if (this.#missing === null) return false;
    try {
      const { status } = await this.gateway.payment(this.#missing);
      return status !== "reverted";
    } catch (err) {
      if (problemOf(err)?.kind === "not_found") return false;
      throw err;
    }
  }

  /** What was just agreed was never sent. */
  notPaid(): void {
    this.#spending = paymentFailed(this.#spending);
  }

  /** Before resuming: nothing more is paid without asking. */
  askAgain(): void {
    this.#spending = askAgain(this.#spending);
  }

  /** Before getting new prices, once the latest payment has failed or the gateway has no record of it. */
  startAgain(): void {
    if (this.#outcome?.status === "not_found") {
      this.#missing = this.#outcome.paymentId;
      this.#spending = paymentFailed(this.#spending);
    }
    this.askAgain();
    this.#outcome = this.#outcomeOf("none");
  }

  #outcomeOf(payment: PaymentStage): PaymentOutcome | null {
    if (payment === "asked") return { status: "unknown" };
    return payment === "confirmed" || this.paid ? { status: "confirmed" } : null;
  }
}

/** What to tell a member when an upload stops, and what they can safely do next. */
export interface FailureView {
  readonly text: string;
  /**
   * resume: carry on with the upload, which pays for nothing twice.
   * check: look up a payment whose outcome isn't known.
   * new-price: nothing was taken for the last payment, as far as anyone knows, so fresh prices are safe.
   */
  readonly next: "resume" | "check" | "new-price";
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
      return { text: "Your Family account has no record of this payment, so nothing was taken for it. You can get a new price. We'll check for the payment again before taking another.", next: "new-price", canLeave: true };
    case "unknown":
      return { text: "We don't know yet whether the payment went through. Wait a minute, then check again. You won't be charged twice.", next: "check", canLeave: false };
    case "confirmed":
      return { text: "Your album isn't fully saved yet. Resume the upload to finish it. You won't pay again for anything that's already paid for.", next: "resume", canLeave: true };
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
