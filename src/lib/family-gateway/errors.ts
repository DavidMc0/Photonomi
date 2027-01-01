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
  quote_invalid: "Your Family account couldn't check this price. Get a new price and try again.",
  quote_expired: "This price has expired. Get a new price to carry on.",
  payment_conflict: "An earlier payment for this album may still be going through, so a new one wasn't started. Wait a few minutes, then try again, or ask the person who runs your Family account.",
  network_mismatch: "Your Family account can't pay for this album. Ask the person who runs it.",
  unsupported_payment_type: "Your Family account can't pay for this album. Ask the person who runs it.",
  gateway_low_funds: "This Family account needs topping up. Ask the person who runs it.",
  bad_request: "Your Family account can't pay for this album. Ask the person who runs it.",
  payments_paused: "Payments from your Family account are paused. Ask the person who runs it.",
  too_many_requests: "Your Family account has had too many requests in a short time. Wait a minute, then try again.",
  service_unavailable: "Your Family account can't check this just now. Wait a few minutes, then try again.",
  internal_error: "Something went wrong with your Family account. Wait a minute, then try again. If it keeps happening, ask the person who runs it.",
};

/**
 * What a failed `POST /v1/payments` says about the payment.
 *
 * - "unpaid": the gateway decided against it before sending anything.
 * - "unknown": it may have been made.
 *
 * `too_many_requests` is "unpaid" because the gateway checks it before reading the request. An
 * `internal_error` can come after sending. `service_unavailable` normally comes before, but it's
 * a fault rather than a decision, so it isn't relied on. A conflict means some of this was part
 * of another payment.
 */
export function paymentAfter(problem: GatewayProblem | undefined): "unpaid" | "unknown" {
  if (problem?.kind !== "refused") return "unknown";
  return problem.code === "payment_conflict" || isTemporaryFault(problem) ? "unknown" : "unpaid";
}

/** The gateway couldn't answer this time, but could if asked again. */
export function isTemporary(problem: GatewayProblem | undefined): boolean {
  return isTemporaryFault(problem) || (problem?.kind === "refused" && problem.code === "too_many_requests");
}

const isTemporaryFault = (problem: GatewayProblem | undefined): boolean =>
  problem?.kind === "unavailable" || (problem?.kind === "refused" && (problem.code === "service_unavailable" || problem.code === "internal_error"));

export const problemOf = (err: unknown): GatewayProblem | undefined => (err instanceof GatewayError ? err.problem : undefined);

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
