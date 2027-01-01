/** Requests to a Family Gateway. Every failure is a GatewayError. */
import type { Money } from "./money";
import type { Connection } from "./connection";
import { GatewayError } from "./errors";
import { parseCapabilities, parseErrorCode, parseMember, parsePayment, parsePreview, parseToken, PROTOCOL_VERSION, type Member, type Payment, type PaymentRequest } from "./protocol";

/** Long enough for the gateway to check a full set of quotes. */
const TIMEOUT_MS = 60_000;

export interface FamilyGateway {
  me(): Promise<Member>;
  /** Price a set of quotes. Spends and reserves nothing. */
  preview(request: PaymentRequest): Promise<Money>;
  /** Pay. Repeating the same request returns the original payment. */
  pay(request: PaymentRequest): Promise<Payment>;
  /** Look a payment up. Never sends one. */
  payment(id: string): Promise<Payment>;
  disconnect(): Promise<void>;
}

export function familyGateway({ address, token }: Pick<Connection, "address" | "token">): FamilyGateway {
  const call = (method: Method, path: string, body?: object) => request(address, method, path, { token, body });
  return {
    me: async () => usable(parseMember(await call("GET", "/v1/me"))),
    preview: async (body) => usable(parsePreview(await call("POST", "/v1/payments/preview", body))),
    pay: async (body) => usable(parsePayment(await call("POST", "/v1/payments", body))),
    payment: async (id) => usable(parsePayment(await call("GET", `/v1/payments/${id}`))),
    disconnect: async () => void (await call("DELETE", "/v1/token")),
  };
}

/** Exchange a single-use connection code for a token, once the gateway is known to be compatible. */
export async function connectFamily(address: string, code: string): Promise<string> {
  const { protocolVersion, paymentTypes } = usable(parseCapabilities(await request(address, "GET", "/v1/capabilities")));
  if (protocolVersion !== PROTOCOL_VERSION || !paymentTypes.includes("single")) throw new GatewayError({ kind: "incompatible" });
  return usable(parseToken(await request(address, "POST", "/v1/token", { body: { code } })));
}

type Method = "GET" | "POST" | "DELETE";

async function request(address: string, method: Method, path: string, { token, body }: { token?: string; body?: object } = {}): Promise<unknown> {
  let response: Response;
  let reply: unknown;
  try {
    response = await fetch(`${address}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      // The token is the only credential, and it must never follow a redirect elsewhere.
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    reply = response.status === 204 ? undefined : await response.json();
  } catch {
    throw new GatewayError({ kind: "unavailable" });
  }
  if (response.ok) return reply;
  const code = parseErrorCode(reply);
  if (code !== null && code !== "unrecognised") throw new GatewayError({ kind: "refused", code });
  // Only the gateway's own "not found" counts, not a 404 page from something in between.
  if (code !== null && response.status === 404) throw new GatewayError({ kind: "not_found" });
  throw new GatewayError({ kind: "unavailable" });
}

function usable<T>(parsed: T | null): T {
  if (parsed === null) throw new GatewayError({ kind: "unavailable" });
  return parsed;
}
