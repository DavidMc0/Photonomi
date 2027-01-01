/**
 * The Family Gateway's app interface (`/v1`): every request and reply shape in one place.
 * Replies are checked here before anything else trusts them. Each parser returns null for
 * a reply it can't use, and ignores fields it doesn't know.
 */
import type { PaymentNetwork, VerifiedStorageQuote } from "@withautonomi/ant-browser-sdk";
import type { Currency, Money } from "./money";

export const PROTOCOL_VERSION = 1;

/** Body of both `POST /v1/payments/preview` and `POST /v1/payments`. */
export interface PaymentRequest {
  readonly protocolVersion: typeof PROTOCOL_VERSION;
  readonly paymentType: "single";
  readonly network: PaymentNetwork;
  /** The SDK's signed quotes, passed on unchanged. */
  readonly quotes: readonly VerifiedStorageQuote[];
  /** The reverted payment this one replaces. Needed, with `retryConfirmed`, when the preview named one. */
  readonly retryOf?: string;
  /** The member has seen the new price and agreed to it. */
  readonly retryConfirmed?: true;
}

/** Reply of `POST /v1/payments/preview`. */
export interface Preview {
  /** The price to show a member, gas included, rounded up by the gateway. */
  readonly price: Money;
  /** An earlier payment for the same data that reverted, so the member must agree before paying again. */
  readonly retryOf: string | null;
}

export interface Capabilities {
  readonly protocolVersion: number;
  readonly paymentTypes: readonly string[];
}

/** Reply of `GET /v1/me`. */
export interface Member {
  readonly gatewayName: string;
  readonly allowanceLeft: Money;
}

const PAYMENT_STATUSES = ["submitted", "confirmed", "reverted"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Reply of `POST /v1/payments` and `GET /v1/payments/{id}`. */
export interface Payment {
  readonly id: string;
  readonly status: PaymentStatus;
  readonly transactionHash: string;
  /** ANT for storage in atto-tokens, without gas. */
  readonly totalAmount: string;
}

const ERROR_CODES = [
  "not_connected",
  "allowance_exceeded",
  "limit_reached",
  "quote_invalid",
  "quote_expired",
  "payment_conflict",
  "network_mismatch",
  "unsupported_payment_type",
  "gateway_low_funds",
  "bad_request",
  "payments_paused",
  "too_many_requests",
  "service_unavailable",
  "internal_error",
] as const;
export type GatewayErrorCode = (typeof ERROR_CODES)[number];

const CURRENCIES: readonly Currency[] = ["GBP", "USD"];

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const matches = (v: unknown, pattern: RegExp): v is string => typeof v === "string" && pattern.test(v);

export function parseCapabilities(reply: unknown): Capabilities | null {
  if (!isRecord(reply)) return null;
  const { protocolVersion, paymentTypes } = reply;
  if (typeof protocolVersion !== "number" || !Array.isArray(paymentTypes)) return null;
  return { protocolVersion, paymentTypes: paymentTypes.filter((t) => typeof t === "string") };
}

export const isPaymentId = (v: unknown): v is string => matches(v, /^[0-9a-f]{64}$/);

/** A token is opaque, but it has to be safe to send in a header. */
export const isToken = (v: unknown): v is string => matches(v, /^[\x21-\x7e]{1,4096}$/);

export function parseToken(reply: unknown): string | null {
  return isRecord(reply) && isToken(reply.token) ? reply.token : null;
}

export function parseMember(reply: unknown): Member | null {
  if (!isRecord(reply)) return null;
  const { gatewayName } = reply;
  const allowanceLeft = parseMoney(reply.allowanceLeft);
  if (typeof gatewayName !== "string" || !gatewayName.trim() || !allowanceLeft) return null;
  return { gatewayName, allowanceLeft };
}

export function parsePreview(reply: unknown): Preview | null {
  if (!isRecord(reply)) return null;
  const price = parseMoney(reply.displayPrice);
  const retryOf = reply.retryOf ?? null;
  // Ignoring one that can't be read would hide from the member that this is a second attempt.
  return price && (retryOf === null || isPaymentId(retryOf)) ? { price, retryOf } : null;
}

export function parsePayment(reply: unknown): Payment | null {
  if (!isRecord(reply)) return null;
  const { id, transactionHash, totalAmount } = reply;
  const status = PAYMENT_STATUSES.find((s) => s === reply.status);
  if (!status || !isPaymentId(id) || !matches(transactionHash, /^0x[0-9a-fA-F]{64}$/) || !matches(totalAmount, /^(0|[1-9]\d*)$/)) return null;
  return { id, status, transactionHash, totalAmount };
}

/** The gateway's error code, "unrecognised" for one this version doesn't know, or null if this isn't a gateway error at all. */
export function parseErrorCode(reply: unknown): GatewayErrorCode | "unrecognised" | null {
  if (!isRecord(reply) || typeof reply.code !== "string") return null;
  return ERROR_CODES.find((c) => c === reply.code) ?? "unrecognised";
}

export function parseMoney(value: unknown): Money | null {
  if (!isRecord(value)) return null;
  const { minorUnits } = value;
  const currency = CURRENCIES.find((c) => c === value.currency);
  if (!currency || typeof minorUnits !== "number" || !Number.isSafeInteger(minorUnits) || minorUnits < 0) return null;
  return { currency, minorUnits };
}
