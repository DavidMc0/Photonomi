import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createManualPaymentProvider, type PaymentContext, type PaymentSubmission } from "@withautonomi/ant-browser-sdk";
import { familyGateway } from "../src/lib/family-gateway/client";
import { familyPayment, FamilyPaymentError, paymentId, type PaymentOutcome } from "../src/lib/family-gateway/payment";
import { GATEWAY, MockGateway } from "./support/mock-gateway";
import { NETWORK, quotes } from "./support/quotes";

let gateway: MockGateway;
let outcomes: PaymentOutcome[];
let submissions: PaymentSubmission[];
let context: PaymentContext;
beforeEach(() => {
  gateway = new MockGateway();
  vi.stubGlobal("fetch", gateway.fetch);
  outcomes = [];
  submissions = [];
  context = { report: () => undefined, submitted: (s) => void submissions.push(s) };
});
afterEach(() => vi.unstubAllGlobals());

const provider = (sleep = async () => {}) =>
  familyPayment({ gateway: familyGateway({ address: GATEWAY, token: "token-5678" }), onOutcome: (o) => outcomes.push(o), sleep });

describe("payment id", () => {
  it("is the SHA-256 of the sorted lowercase hashes, whatever their order or prefix", async () => {
    const [a, b] = quotes(2, 0xab);
    // printf '%064x%064x' 171 172 | sha256sum
    const expected = "cd1e55cf0e9c4fd5789f439ff494cb177a736650bd8c38df5c5b03db6ab2d73b";
    expect(await paymentId([a!, b!])).toBe(expected);
    expect(await paymentId([{ ...b!, quoteHash: `0x${b!.quoteHash.toUpperCase()}` }, a!])).toBe(expected);
  });
});

describe("paying", () => {
  it("sends the signed quotes unchanged and returns exactly their total", async () => {
    const q = quotes(3);
    gateway.statuses = ["submitted", "submitted", "confirmed"];
    const receipt = await provider().pay({ ...NETWORK }, q, context);
    expect(receipt).toEqual({ transactionHash: `0x${"1".padStart(64, "0")}`, totalAmount: "900" });
    const sent = gateway.calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(sent.body!)).toEqual({ protocolVersion: 1, paymentType: "single", network: NETWORK, quotes: q });
    expect(outcomes).toEqual([{ status: "unknown" }, { status: "confirmed" }]);
  });

  it("reports the hash, and waits for the SDK to save it, before checking the payment", async () => {
    let release = () => {};
    const saved = new Promise<void>((resolve) => (release = resolve));
    const paying = provider().pay(NETWORK, quotes(1), { ...context, submitted: (s) => (submissions.push(s), saved) });
    await vi.waitFor(() => expect(submissions).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(gateway.calls.map((c) => c.method)).toEqual(["POST"]);
    release();
    await paying;
    expect(gateway.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });

  it("repeats the same request when a reply is lost, and pays once", async () => {
    gateway.loseReplies = 2;
    await provider().pay(NETWORK, quotes(2), context);
    const bodies = gateway.calls.filter((c) => c.method === "POST").map((c) => c.body);
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies).size).toBe(1);
    expect(gateway.sent).toBe(1);
  });

  it("accepts a replacement transaction's hash", async () => {
    gateway.replacementHash = `0x${"f".repeat(64)}`;
    expect(await provider().pay(NETWORK, quotes(1), context)).toEqual({ transactionHash: gateway.replacementHash, totalAmount: "300" });
    expect(submissions[0]!.transactionHash).not.toBe(gateway.replacementHash);
  });

  it("asks for nothing when there's nothing to pay, or it's already cancelled", async () => {
    expect(await provider().pay(NETWORK, [], context)).toEqual({ totalAmount: "0" });
    await expect(provider().pay(NETWORK, quotes(1), { ...context, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(gateway.calls).toEqual([]);
  });

  it("still returns the receipt if it's cancelled after the payment was sent", async () => {
    const controller = new AbortController();
    const receipt = provider().pay(NETWORK, quotes(1), { ...context, signal: controller.signal, submitted: () => controller.abort() });
    expect(await receipt).toMatchObject({ totalAmount: "300" });
  });

  it("works behind the SDK's manual payment provider", async () => {
    const manual = createManualPaymentProvider({ onRequest: (r) => void r.pay(provider()) });
    expect(await manual.pay(NETWORK, quotes(2), context)).toMatchObject({ totalAmount: "600" });
  });
});

describe("retrying a payment that reverted", () => {
  const retrying = (retryOf: string) =>
    familyPayment({ gateway: familyGateway({ address: GATEWAY, token: "token-5678" }), onOutcome: (o) => outcomes.push(o), sleep: async () => {}, retryOf: () => retryOf });

  it("names the failed payment and says the member agreed, on every repeat", async () => {
    gateway.firstStatus = "reverted";
    await expect(provider().pay(NETWORK, quotes(2), context)).rejects.toThrow(FamilyPaymentError);
    const failed = await paymentId(quotes(2));
    gateway.firstStatus = "confirmed";
    gateway.loseReplies = 1;
    gateway.calls.length = 0;
    await retrying(failed).pay(NETWORK, quotes(2, 50, 1), context);
    const posts = gateway.calls.filter((c) => c.method === "POST").map((c) => JSON.parse(c.body!));
    expect(posts).toHaveLength(2);
    for (const body of posts) expect(body).toMatchObject({ retryOf: failed, retryConfirmed: true });
    expect(gateway.sent).toBe(2);
  });

  it("is refused by the gateway without both", async () => {
    gateway.firstStatus = "reverted";
    await expect(provider().pay(NETWORK, quotes(2), context)).rejects.toThrow();
    await expect(provider().pay(NETWORK, quotes(2, 50, 1), context)).rejects.toThrow();
    expect(outcomes.at(-1)).toEqual({ status: "unknown" });
    expect(gateway.sent).toBe(1);
  });
});

describe("payments that don't go through", () => {
  const outcomeOf = async (work: Promise<unknown>) => {
    const err: unknown = await work.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(FamilyPaymentError);
    return outcomes.at(-1);
  };

  it("knows nothing was paid when the gateway refuses outright", async () => {
    gateway.refusals.set("POST /v1/payments", { status: 402, code: "allowance_exceeded" });
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "refused", code: "allowance_exceeded" });
    expect(gateway.count("POST /v1/payments")).toBe(1);
    expect(submissions).toEqual([]);
  });

  it("doesn't trust a refusal that follows a lost reply", async () => {
    gateway.loseReplies = 1;
    const thenRefuse = async () => void gateway.refusals.set("POST /v1/payments", { status: 401, code: "not_connected" });
    expect(await outcomeOf(provider(thenRefuse).pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
    expect(gateway.sent).toBe(1);
  });

  it("doesn't call a clash with an earlier payment unpaid", async () => {
    gateway.refusals.set("POST /v1/payments", { status: 409, code: "payment_conflict" });
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
  });

  it("knows nothing was paid when it asks too often, because the gateway stops those before reading them", async () => {
    gateway.refusals.set("POST /v1/payments", { status: 429, code: "too_many_requests" });
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "refused", code: "too_many_requests" });
  });

  it("repeats the request after an internal error, which may have come after paying", async () => {
    gateway.breakAfterPaying = 1;
    await provider().pay(NETWORK, quotes(1), context);
    expect(gateway.sent).toBe(1);
    expect(outcomes.at(-1)).toEqual({ status: "confirmed" });
  });

  it.each([
    [500, "internal_error"],
    [503, "service_unavailable"],
  ])("never calls a payment unpaid after a %i", async (status, code) => {
    gateway.refusals.set("POST /v1/payments", { status, code });
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
    expect(gateway.count("POST /v1/payments")).toBe(4);
  });

  it("still doesn't know after being told to slow down while repeating a request", async () => {
    gateway.breakAfterPaying = 1;
    const thenLimit = async () => void gateway.refusals.set("POST /v1/payments", { status: 429, code: "too_many_requests" });
    expect(await outcomeOf(provider(thenLimit).pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
  });

  it("keeps checking a payment through the gateway's own temporary errors", async () => {
    const id = await paymentId(quotes(1));
    gateway.refusals.set(`GET /v1/payments/${id}`, { status: 500, code: "internal_error" });
    const sleep = async () => void gateway.refusals.clear();
    expect(await provider(sleep).pay(NETWORK, quotes(1), context)).toMatchObject({ totalAmount: "300" });
  });

  it("gives up as unknown when no reply ever comes", async () => {
    gateway.offline.add("/v1/payments");
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
    expect(gateway.count("POST /v1/payments")).toBe(4);
  });

  it("reports a definite failure only for a confirmed revert", async () => {
    gateway.statuses = ["submitted", "reverted"];
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "reverted" });
    expect(await submissions[0]!.wait()).toMatchObject({ status: "failed" });
  });

  it("rejects while the outcome is unknown, and can settle when asked again", async () => {
    gateway.statuses = ["submitted"];
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
    await expect(submissions[0]!.wait()).rejects.toThrow();
    gateway.statuses = ["confirmed"];
    expect(await submissions[0]!.wait()).toMatchObject({ status: "confirmed", receipt: { totalAmount: "300" } });
    expect(gateway.sent).toBe(1);
  });

  it("never accepts a payment for a different amount, but still hands over its hash", async () => {
    const real = gateway.fetch;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const reply: object = await (await real(input, init)).json();
      return new Response(JSON.stringify({ ...reply, totalAmount: "999" }));
    });
    expect(await outcomeOf(provider().pay(NETWORK, quotes(1), context))).toEqual({ status: "unknown" });
    expect(submissions).toHaveLength(1);
  });

  it("counts as unknown from the moment it's sent, even if something unexpected goes wrong", async () => {
    const broken = { ...context, submitted: () => { throw new Error("journal refused it"); } };
    await expect(provider().pay(NETWORK, quotes(1), broken)).rejects.toThrow("journal refused it");
    expect(outcomes).toEqual([{ status: "unknown" }]);
  });
});

describe("recovering", () => {
  it("looks the payment up and never sends one", async () => {
    await provider().pay(NETWORK, quotes(2), context);
    gateway.calls.length = 0;
    expect(await provider().recover!(NETWORK, quotes(2), {}, context)).toMatchObject({ totalAmount: "600" });
    expect(gateway.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it.each([
    ["a payment the gateway never got", "not_found", () => undefined],
    ["a reverted payment", "reverted", () => undefined],
    ["a gateway it can't reach", "unknown", () => void gateway.goOffline()],
  ])("rejects for %s", async (_, status, arrange) => {
    if (status === "reverted") gateway.firstStatus = "reverted";
    if (status !== "not_found") await provider().pay(NETWORK, quotes(1), context).catch(() => undefined);
    gateway.calls.length = 0;
    arrange();
    await expect(provider().recover!(NETWORK, quotes(1), {}, context)).rejects.toThrow(FamilyPaymentError);
    expect(outcomes.at(-1)).toEqual(status === "not_found" ? { status, paymentId: await paymentId(quotes(1)) } : { status });
    expect(gateway.calls.every((c) => c.method === "GET")).toBe(true);
  });
});
