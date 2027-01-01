import { afterEach, describe, expect, it, vi } from "vitest";
import { familyGateway } from "../src/lib/family-gateway/client";
import { GatewayError } from "../src/lib/family-gateway/errors";
import { GATEWAY, MockGateway } from "./support/mock-gateway";

afterEach(() => vi.unstubAllGlobals());

describe("the gateway's temporary errors", () => {
  it.each([
    [429, "too_many_requests", /too many requests.*wait a minute/i],
    [503, "service_unavailable", /can't check this just now.*try again/i],
    [500, "internal_error", /something went wrong.*ask the person who runs it/i],
  ])("explains a %i in plain words", async (status, code, message) => {
    const gateway = new MockGateway();
    vi.stubGlobal("fetch", gateway.fetch);
    gateway.refusals.set("GET /v1/me", { status, code });
    const err: unknown = await familyGateway({ address: GATEWAY, token: gateway.token }).me().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err).toMatchObject({ problem: { kind: "refused", code }, message: expect.stringMatching(message) });
    expect(String(err)).not.toMatch(/\bANT\b|quote|chunk|wallet|transaction|token|_/i);
  });
});
