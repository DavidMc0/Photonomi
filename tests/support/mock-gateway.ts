/**
 * An in-memory Family Gateway behind a `fetch` function. Its replies, its refusals and the order
 * it checks things in copy the real gateway's `app-api.ts` and `payments.ts`. It doesn't check
 * quote signatures, ages or spending limits. It holds no money and sends nothing anywhere.
 *
 *   const gateway = new MockGateway();
 *   vi.stubGlobal("fetch", gateway.fetch);
 */
import { sha256Hex } from "../../src/lib/bytes";
import type { Payment, PaymentStatus } from "../../src/lib/family-gateway/protocol";

export const GATEWAY = "https://gateway.example";

export interface Call {
  method: string;
  path: string;
  body: string | undefined;
  authorization: string | null;
}

interface Requested {
  quotes: { quoteHash: string; amount: string; quote: { content: string } }[];
  retryOf?: string;
  retryConfirmed?: boolean;
}

/** A payment as the gateway replies with it, plus what it was for. */
interface Recorded {
  view: Payment & { transactionHashes: string[]; retryOf: string | null; createdAt: number; settledAt: number | null };
  hashes: string[];
  contents: string[];
  pence: number;
}

/** The gateway refuses a request with any other field. */
const REQUEST_FIELDS = ["protocolVersion", "paymentType", "network", "quotes", "retryOf", "retryConfirmed"];

export class MockGateway {
  name = "David's gateway";
  allowancePence = 200;
  /** Price of each payment in pence, in order; the last one repeats. */
  prices: number[] = [2];
  code = "code-1234";
  token = "token-5678";
  paymentTypes: string[] = ["single"];
  /** Status each GET returns in turn for a payment; the last one sticks. */
  statuses: PaymentStatus[] = ["confirmed"];
  /** Status a new payment has in the reply to POST. */
  firstStatus: PaymentStatus = "submitted";
  /** Hash a confirmed payment ends up with, when a replacement transaction was used. */
  replacementHash: string | undefined;
  /** Take this many payments but drop the reply, as if the connection was lost. */
  loseReplies = 0;
  /** Take this many payments but reply with an internal error, as if something broke after sending. */
  breakAfterPaying = 0;
  /** Holds money for a payment without having sent it, which a lookup reports as not found. */
  reserved = false;
  /** Refuse requests to "METHOD /path" with this error. */
  readonly refusals = new Map<string, { status: number; code: string }>();
  /** Paths that fail as if the gateway couldn't be reached. */
  readonly offline = new Set<string>();

  readonly calls: Call[] = [];
  readonly payments = new Map<string, Recorded>();
  /** Payments actually made, which must never exceed one per set of quotes. */
  sent = 0;

  #down = false;

  /** Stop answering altogether. */
  goOffline(): void {
    this.#down = true;
  }

  readonly fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== GATEWAY) throw new TypeError(`Unexpected request to ${url.origin}`);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : undefined;
    this.calls.push({ method, path: url.pathname, body, authorization: new Headers(init.headers).get("Authorization") });
    return this.#answer(method, url.pathname, body, new Headers(init.headers).get("Authorization"));
  };

  /** Calls made to "METHOD /path". */
  count(route: string): number {
    return this.calls.filter((c) => `${c.method} ${c.path}` === route).length;
  }

  async #answer(method: string, path: string, body: string | undefined, authorization: string | null): Promise<Response> {
    const route = `${method} ${path}`;
    if (this.#down || this.offline.has(path)) throw new TypeError("Failed to fetch");
    const refusal = this.refusals.get(route);
    if (refusal) return error(refusal.status, refusal.code);

    if (route === "GET /v1/capabilities") return json({ protocolVersion: 1, paymentTypes: this.paymentTypes });
    if (route === "POST /v1/token") {
      const sent: { code?: unknown } = JSON.parse(body ?? "{}");
      return sent.code === this.code ? json({ token: this.token }) : error(401, "not_connected");
    }

    if (authorization !== `Bearer ${this.token}`) return error(401, "not_connected");
    if (route === "GET /v1/me") {
      return json({ memberName: "Sam", gatewayName: this.name, allowanceLeft: gbp(this.allowancePence), displayCurrency: "GBP" });
    }
    if (route === "DELETE /v1/token") return new Response(null, { status: 204 });
    if (route === "POST /v1/payments/preview") return this.#preview(body);
    if (route === "POST /v1/payments") return this.#pay(body);

    const id = /^\/v1\/payments\/([0-9a-f]{64})$/.exec(path)?.[1];
    const payment = id === undefined ? undefined : this.payments.get(id);
    if (!payment || this.reserved) return error(404, "not_found");
    if (payment.view.status === "submitted") {
      this.#settle(payment, (this.statuses.length > 1 ? this.statuses.shift() : this.statuses[0]) ?? "submitted");
    }
    return json(payment.view);
  }

  async #preview(body: string | undefined): Promise<Response> {
    const request = read(body);
    if (!request) return error(400, "bad_request");
    const id = await idOf(request);
    const retryOf = this.#checkEarlierPayments(id, request);
    if (retryOf === "conflict") return error(409, "payment_conflict");
    const pence = this.#price();
    if (pence > this.allowancePence) return error(402, "allowance_exceeded");
    return json({
      id,
      price: { microGbp: pence * 10_000, formatted: `£${(pence / 100).toFixed(2)}` },
      displayPrice: gbp(pence),
      totalAmount: total(request),
      allowanceLeft: gbp(this.allowancePence),
      displayCurrency: "GBP",
      retryOf,
    });
  }

  async #pay(body: string | undefined): Promise<Response> {
    const request = read(body);
    if (!request) return error(400, "bad_request");
    const id = await idOf(request);
    let payment = this.payments.get(id);
    if (!payment) {
      const retryOf = this.#checkEarlierPayments(id, request);
      if (retryOf === "conflict" || (retryOf !== null && !(request.retryOf && request.retryConfirmed))) return error(409, "payment_conflict");
      const pence = this.#price();
      if (pence > this.allowancePence) return error(402, "allowance_exceeded");
      this.allowancePence -= pence;
      this.sent++;
      const transactionHash = `0x${String(this.sent).padStart(64, "0")}`;
      payment = {
        view: { id, status: "submitted", transactionHash, totalAmount: total(request), transactionHashes: [transactionHash], retryOf, createdAt: this.sent, settledAt: null },
        hashes: request.quotes.map((q) => q.quoteHash),
        contents: request.quotes.map((q) => q.quote.content),
        pence,
      };
      this.payments.set(id, payment);
      this.#settle(payment, this.firstStatus);
    }
    if (this.loseReplies > 0) {
      this.loseReplies--;
      throw new TypeError("Failed to fetch");
    }
    if (this.breakAfterPaying > 0) {
      this.breakAfterPaying--;
      return error(500, "internal_error");
    }
    return json(payment.view);
  }

  /** As in the gateway: the reverted payment this one would retry, null, or "conflict". */
  #checkEarlierPayments(id: string, { quotes, retryOf }: Requested): string | null {
    const all = [...this.payments.values()].reverse();
    if (this.payments.has(id) || all.some((p) => p.view.status !== "reverted" && quotes.some((q) => p.hashes.includes(q.quoteHash)))) return "conflict";
    const related = all.filter((p) => quotes.some((q) => p.contents.includes(q.quote.content)));
    const linked = retryOf === undefined ? null : this.payments.get(retryOf);
    if (linked === undefined) return "conflict";
    if ([...related, ...(linked ? [linked] : [])].some((p) => p.view.status === "submitted")) return "conflict";
    if (linked) {
      const retried = all.some((p) => p.view.retryOf === linked.view.id && p.view.status !== "reverted");
      return linked.view.status !== "reverted" || retried ? "conflict" : linked.view.id;
    }
    return related[0]?.view.status === "reverted" ? related[0].view.id : null;
  }

  #settle(payment: Recorded, status: PaymentStatus): void {
    const replaced = status === "confirmed" ? this.replacementHash : undefined;
    payment.view = {
      ...payment.view,
      status,
      ...(replaced ? { transactionHash: replaced, transactionHashes: [...payment.view.transactionHashes, replaced] } : {}),
      settledAt: status === "submitted" ? null : payment.view.createdAt + 1,
    };
    // Nothing is charged for a payment that reverted.
    if (status === "reverted") this.allowancePence += payment.pence;
  }

  #price(): number {
    return this.prices[Math.min(this.sent, this.prices.length - 1)] ?? 0;
  }
}

const gbp = (minorUnits: number) => ({ currency: "GBP", minorUnits });

function read(body: string | undefined): Requested | null {
  const request: Requested = JSON.parse(body ?? "{}");
  return Object.keys(request).every((k) => REQUEST_FIELDS.includes(k)) && Array.isArray(request.quotes) ? request : null;
}

const idOf = ({ quotes }: Requested) => sha256Hex(new TextEncoder().encode(quotes.map((q) => q.quoteHash).sort().join("")));
const total = ({ quotes }: Requested) => quotes.reduce((sum, q) => sum + BigInt(q.amount), 0n).toString();

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const error = (status: number, code: string) => json({ code, message: `Test message for ${code}` }, status);
