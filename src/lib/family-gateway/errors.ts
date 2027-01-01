import type { GatewayErrorCode } from "./protocol";

/** Why a gateway request didn't give a usable reply. */
export type GatewayProblem =
  /** The gateway said no, for a reason this version knows. */
  | { readonly kind: "refused"; readonly code: GatewayErrorCode }
  /** The gateway has no such payment. */
  | { readonly kind: "not_found" }
  /** No reply, or one that can't be relied on. For a payment, it may still have been made. */
  | { readonly kind: "unavailable" }
  /** The gateway works differently from this version of Photonomi. */
  | { readonly kind: "incompatible" };

/** Its message is written for members, so it's safe to show. */
export class GatewayError extends Error {
  constructor(readonly problem: GatewayProblem) {
    super(problemText(problem));
    this.name = "GatewayError";
  }
}

const REFUSED: Record<GatewayErrorCode, string> = {
  not_connected: "Your Family account isn't connected any more. Open Photonomi from your gateway page to connect again.",
  allowance_exceeded: "This album costs more than you have left in your Family account.",
  limit_reached: "This album is over a spending limit on your Family account. Try fewer photos, or ask the person who runs it.",
  quote_invalid: "Your Family account couldn't check this price. Go back and start again.",
  quote_expired: "This price has expired. Go back and start again.",
  payment_conflict: "Part of this album has already been paid for separately. Ask the person who runs your Family account.",
  network_mismatch: "Your Family account can't pay for this album. Ask the person who runs it.",
  unsupported_payment_type: "Your Family account can't pay for this album. Ask the person who runs it.",
  gateway_low_funds: "This Family account needs topping up. Ask the person who runs it.",
  bad_request: "Your Family account can't pay for this album. Ask the person who runs it.",
  payments_paused: "Payments from your Family account are paused. Ask the person who runs it.",
};

export function problemText(problem: GatewayProblem): string {
  switch (problem.kind) {
    case "refused":
      return REFUSED[problem.code];
    case "not_found":
      return "Your Family account has no record of this payment.";
    case "unavailable":
      return "Couldn't reach your Family account. Check your connection and try again.";
    case "incompatible":
      return "This Family account doesn't work with this version of Photonomi.";
  }
}
