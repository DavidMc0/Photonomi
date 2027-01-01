/**
 * An in-memory Family Gateway behind a `fetch` function, following the app interface in the
 * Family Gateway spec. It holds no money and sends nothing anywhere.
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

interface Quoted {
  quotes: { quoteHash: string; amount: string }[];
}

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
  /** Refuse requests to "METHOD /path" with this error. */
  readonly refusals = new Map<string, { status: number; code: string }>();
  /** Paths that fail as if the gateway couldn't be reached. */
  readonly offline = new Set<string>();

  readonly calls: Call[] = [];
  readonly payments = new Map<string, Payment>();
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
    if (route === "POST /v1/payments/preview") return json({ totalAmount: total(body), displayPrice: gbp(this.#price()) });
    if (route === "POST /v1/payments") return this.#pay(body);

    const id = /^\/v1\/payments\/([0-9a-f]{64})$/.exec(path)?.[1];
    const payment = id === undefined ? undefined : this.payments.get(id);
    if (!payment) return error(404, "payment_not_found");
    const status = (this.statuses.length > 1 ? this.statuses.shift() : this.statuses[0]) ?? "submitted";
    const transactionHash = status === "confirmed" && this.replacementHash ? this.replacementHash : payment.transactionHash;
    const updated: Payment = { ...payment, status, transactionHash };
    this.payments.set(payment.id, updated);
    return json(updated);
  }

  async #pay(body: string | undefined): Promise<Response> {
    const { quotes }: Quoted = JSON.parse(body ?? "{}");
    const id = await sha256Hex(new TextEncoder().encode(quotes.map((q) => q.quoteHash).sort().join("")));
    let payment = this.payments.get(id);
    if (!payment) {
      this.allowancePence -= this.#price();
      this.sent++;
      payment = { id, status: this.firstStatus, transactionHash: `0x${String(this.sent).padStart(64, "0")}`, totalAmount: total(body) };
      this.payments.set(id, payment);
    }
    if (this.loseReplies > 0) {
      this.loseReplies--;
      throw new TypeError("Failed to fetch");
    }
    return json(payment);
  }

  #price(): number {
    return this.prices[Math.min(this.sent, this.prices.length - 1)] ?? 0;
  }
}

const gbp = (minorUnits: number) => ({ currency: "GBP", minorUnits });

function total(body: string | undefined): string {
  const { quotes }: Quoted = JSON.parse(body ?? "{}");
  return quotes.reduce((sum, q) => sum + BigInt(q.amount), 0n).toString();
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const error = (status: number, code: string) => json({ code, message: `Test message for ${code}` }, status);
