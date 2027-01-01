import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectFamily, familyGateway } from "../src/lib/family-gateway/client";
import { forgetConnection, loadConnection, parseGatewayAddress, readConnectLink, saveConnection } from "../src/lib/family-gateway/connection";
import { GatewayError } from "../src/lib/family-gateway/errors";
import { GATEWAY, MockGateway } from "./support/mock-gateway";

let gateway: MockGateway;
beforeEach(() => {
  localStorage.clear();
  gateway = new MockGateway();
  vi.stubGlobal("fetch", gateway.fetch);
});
afterEach(() => vi.unstubAllGlobals());

const problemOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (err: unknown) => (err instanceof GatewayError ? err.problem : err),
  );

describe("gateway address", () => {
  it("accepts https, and http only on this computer", () => {
    expect(parseGatewayAddress("https://gateway.example/")).toBe("https://gateway.example");
    expect(parseGatewayAddress("https://gateway.example:8443")).toBe("https://gateway.example:8443");
    expect(parseGatewayAddress("http://localhost:3000")).toBe("http://localhost:3000");
    expect(parseGatewayAddress("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
  });

  it.each(["http://gateway.example", "http://localhost.evil.example", "javascript:alert(1)", "//gateway.example", "https://me:pw@gateway.example", "https://gateway.example/path", "https://gateway.example/?a=1", "gateway", ""])(
    "refuses %s",
    (address) => expect(parseGatewayAddress(address)).toBeNull(),
  );
});

describe("connect link", () => {
  it("reads the gateway and code from the fragment", () => {
    expect(readConnectLink("#gateway=https%3A%2F%2Fgateway.example&code=abc")).toEqual({ status: "valid", address: GATEWAY, code: "abc" });
    expect(readConnectLink("#code=abc&gateway=https://gateway.example")).toEqual({ status: "valid", address: GATEWAY, code: "abc" });
  });

  it("leaves other fragments alone, and flags a broken link", () => {
    expect(readConnectLink("")).toEqual({ status: "none" });
    expect(readConnectLink("#section")).toEqual({ status: "none" });
    expect(readConnectLink("#gateway=http://gateway.example&code=abc")).toEqual({ status: "invalid" });
    expect(readConnectLink("#gateway=https://gateway.example&code=")).toEqual({ status: "invalid" });
  });
});

describe("saved connection", () => {
  it("round-trips, and can be forgotten", () => {
    const address = parseGatewayAddress(GATEWAY)!;
    expect(loadConnection()).toBeNull();
    saveConnection({ address, token: "abc", savedBefore: false });
    expect(loadConnection()).toEqual({ address, token: "abc", savedBefore: false });
    forgetConnection();
    expect(loadConnection()).toBeNull();
  });

  it("ignores damaged or unsafe entries", () => {
    for (const entry of ["{not json", "null", '{"address":"http://gateway.example","token":"abc"}', '{"address":"https://gateway.example","token":"a b"}']) {
      localStorage.setItem("photonomi.family-account", entry);
      expect(loadConnection()).toBeNull();
    }
  });
});

describe("gateway requests", () => {
  const address = parseGatewayAddress(GATEWAY)!;

  it("exchanges a code without a token, then sends the token with everything else", async () => {
    const token = await connectFamily(address, "code-1234");
    expect(token).toBe("token-5678");
    expect(gateway.calls.map((c) => c.authorization)).toEqual([null, null]);
    expect(JSON.parse(gateway.calls[1]!.body!)).toEqual({ code: "code-1234" });
    expect(await familyGateway({ address, token }).me()).toEqual({ gatewayName: "David's gateway", allowanceLeft: { currency: "GBP", minorUnits: 200 } });
    expect(gateway.calls.at(-1)!.authorization).toBe("Bearer token-5678");
  });

  it("doesn't use up the code on a gateway it can't work with", async () => {
    gateway.paymentTypes = ["merkle"];
    expect(await problemOf(connectFamily(address, "code-1234"))).toEqual({ kind: "incompatible" });
    expect(gateway.count("POST /v1/token")).toBe(0);
  });

  it("sorts failures into refusals, missing payments and no usable answer", async () => {
    const family = familyGateway({ address, token: "token-5678" });
    gateway.refusals.set("GET /v1/me", { status: 401, code: "not_connected" });
    expect(await problemOf(family.me())).toEqual({ kind: "refused", code: "not_connected" });
    gateway.refusals.set("GET /v1/me", { status: 500, code: "surprise" });
    expect(await problemOf(family.me())).toEqual({ kind: "unavailable" });
    gateway.offline.add("/v1/me");
    expect(await problemOf(family.me())).toEqual({ kind: "unavailable" });
    expect(await problemOf(family.payment("a".repeat(64)))).toEqual({ kind: "not_found" });
  });

  it("doesn't take a proxy's 404 page as proof that a payment is missing", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 404 }));
    expect(await problemOf(familyGateway({ address, token: "t" }).payment("a".repeat(64)))).toEqual({ kind: "unavailable" });
  });

  it("disconnects with DELETE", async () => {
    await familyGateway({ address, token: "token-5678" }).disconnect();
    expect(gateway.count("DELETE /v1/token")).toBe(1);
  });
});
