// @vitest-environment node
/**
 * Photonomi's side of the app interface against the real gateway, paying on a private Anvil chain
 * with a mock token and vault. Nothing reaches a real network or spends real money.
 *
 * Skipped unless the gateway's folder (FAMILY_GATEWAY_DIR, else ../family-gateway) has its
 * packages and test contracts built, and Foundry's `anvil` is installed (FOUNDRY_BIN).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Server } from "node:http";
import type { PaymentNetwork, VerifiedStorageQuote } from "@withautonomi/ant-browser-sdk";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { familyGateway } from "../src/lib/family-gateway/client";
import { paymentId, paymentRequest, type PaymentOutcome } from "../src/lib/family-gateway/payment";
import { newSpending } from "../src/lib/family-gateway/spending";
import { FamilyUpload, type Question } from "../src/lib/family-gateway/upload";
import { newProgress } from "../src/lib/recovery/record";

/** The parts of the gateway's own test support used here. */
interface Chain {
  readonly vault: { getFunction(name: string): { send(...args: unknown[]): Promise<unknown> } };
  send(contract: Chain["vault"], method: string, ...args: unknown[]): Promise<void>;
  timesPaid(quote: VerifiedStorageQuote): Promise<bigint>;
  rpc(method: string, ...params: unknown[]): Promise<unknown>;
  setMining(on: boolean): Promise<void>;
  stop(): Promise<void>;
}
interface World {
  readonly gateway: { readonly server: Server };
  readonly config: { readonly network: PaymentNetwork };
  addMember(name?: string, allowance?: string): { readonly token: string };
  destroy(): Promise<void>;
}
interface Support {
  LocalChain: { start(): Promise<Chain> };
  World: { create(chain: Chain): Promise<World> };
  listen(server: Server): Promise<string>;
  APP_ORIGIN: string;
  makeQuotes(count: number): VerifiedStorageQuote[];
  requote(quotes: readonly VerifiedStorageQuote[]): VerifiedStorageQuote[];
}

const gatewayDir = process.env["FAMILY_GATEWAY_DIR"] ?? resolve(import.meta.dirname, "../../family-gateway");
const foundry = process.env["FOUNDRY_BIN"] ?? resolve(homedir(), ".foundry/bin");
const needed = [`${gatewayDir}/test/support/world.ts`, `${gatewayDir}/node_modules`, `${gatewayDir}/test/contracts/out/MockAnt.sol`, `${foundry}/anvil`];

describe.skipIf(!needed.every(existsSync))("with the real gateway on a local chain", () => {
  let support: Support;
  let chain: Chain;
  let world: World;
  let address: string;
  let token: string;
  /** Requests the gateway took but whose replies never arrive. */
  let loseReplies: number;

  beforeAll(async () => {
    process.env["FOUNDRY_BIN"] = foundry;
    const load = (file: string): Promise<object> => import(/* @vite-ignore */ pathToFileURL(`${gatewayDir}/test/support/${file}`).href);
    support = { ...(await load("world.ts")), ...(await load("quotes.ts")) } as Support; // The gateway's own test code, described above.
    chain = await support.LocalChain.start();
  }, 60_000);
  afterAll(() => chain?.stop());

  beforeEach(async () => {
    world = await support.World.create(chain);
    address = await support.listen(world.gateway.server);
    ({ token } = world.addMember("Anna", "2.00"));
    loseReplies = 0;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      // A browser adds the page's origin, and the gateway only accepts the app's.
      const reply = await real(input, { ...init, headers: { ...init.headers, Origin: support.APP_ORIGIN } });
      if (input.endsWith("/v1/payments") && loseReplies > 0) {
        loseReplies--;
        throw new TypeError("Failed to fetch");
      }
      return reply;
    });
  }, 30_000);
  afterEach(async () => {
    vi.unstubAllGlobals();
    await chain.setMining(true);
    await chain.send(chain.vault, "setBroken", false);
    await world.destroy();
  }, 30_000);

  const newUpload = () => new FamilyUpload(familyGateway({ address, token }), newProgress(newSpending(1)));
  const context = { report: () => undefined, submitted: () => undefined };

  async function ask(upload: FamilyUpload, quotes: readonly VerifiedStorageQuote[]): Promise<Question> {
    const check = await upload.check({ network: world.config.network, quotes });
    if (check.action !== "ask") throw new Error(`Expected to be asked, not ${check.action}`);
    return check;
  }
  async function agreeAndPay(upload: FamilyUpload, quotes: readonly VerifiedStorageQuote[]) {
    upload.agree(await ask(upload, quotes));
    return upload.payment.pay(world.config.network, quotes, context);
  }

  it("shows the allowance and a price, then pays once", async () => {
    const quotes = support.makeQuotes(3);
    const upload = newUpload();
    const question = await ask(upload, quotes);
    expect(question).toMatchObject({ retryOf: null, affordable: true, member: { gatewayName: "Test family", allowanceLeft: { currency: "GBP", minorUnits: 200 } } });
    expect(question.offer.price.minorUnits).toBeGreaterThan(0);
    expect(await chain.timesPaid(quotes[0]!)).toBe(0n);
    upload.agree(question);
    const receipt = await upload.payment.pay(world.config.network, quotes, context);
    expect(receipt.totalAmount).toBe(quotes.reduce((sum, q) => sum + BigInt(q.amount), 0n).toString());
    for (const quote of quotes) expect(await chain.timesPaid(quote)).toBe(1n);
  }, 30_000);

  it("pays once when the reply is lost, and finds the payment after a reload", async () => {
    const quotes = support.makeQuotes(2);
    loseReplies = 1;
    const receipt = await agreeAndPay(newUpload(), quotes);
    expect(await newUpload().payment.recover!(world.config.network, quotes, {}, context)).toEqual(receipt);
    for (const quote of quotes) expect(await chain.timesPaid(quote)).toBe(1n);
  }, 30_000);

  it("says there's no such payment without sending one", async () => {
    const quotes = support.makeQuotes(1);
    const upload = newUpload();
    await expect(upload.payment.recover!(world.config.network, quotes, {}, context)).rejects.toThrow();
    expect(upload.outcome).toEqual<PaymentOutcome>({ status: "not_found", paymentId: await paymentId(quotes) });
    expect(await chain.timesPaid(quotes[0]!)).toBe(0n);
  }, 30_000);

  it("retries a reverted payment only once the new price is agreed", async () => {
    await agreeAndPay(newUpload(), support.makeQuotes(1)); // Approves the vault, so the next can revert.
    const quotes = support.makeQuotes(2);
    const upload = newUpload();
    upload.agree(await ask(upload, quotes));
    await chain.setMining(false);
    const paying = upload.payment.pay(world.config.network, quotes, {
      ...context,
      submitted: async () => {
        // Break the vault ahead of the waiting payment by offering a higher fee.
        await chain.vault.getFunction("setBroken").send(true, { maxPriorityFeePerGas: 10n ** 9n, maxFeePerGas: 10n ** 10n });
        await chain.rpc("evm_mine");
        await chain.setMining(true);
      },
    });
    await expect(paying).rejects.toThrow();
    expect(upload.outcome).toEqual({ status: "reverted" });
    expect(upload.paid).toBeNull();
    await chain.send(chain.vault, "setBroken", false);

    // As after a reload: fresh quotes for the same data, and nothing remembered.
    const fresh = support.requote(quotes);
    const again = newUpload();
    const question = await ask(again, fresh);
    expect(question.retryOf).toBe(await paymentId(quotes));
    await expect(familyGateway({ address, token }).pay(paymentRequest(world.config.network, fresh))).rejects.toMatchObject({ problem: { kind: "refused", code: "payment_conflict" } });
    again.agree(question);
    await again.payment.pay(world.config.network, fresh, context);
    for (const quote of fresh) expect(await chain.timesPaid(quote)).toBe(1n);
    for (const quote of quotes) expect(await chain.timesPaid(quote)).toBe(0n);
  }, 30_000);
});
