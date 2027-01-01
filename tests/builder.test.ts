import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConnection, saveConnection } from "../src/lib/family-gateway/connection";
import { FakeIndexedDb } from "./support/fake-indexeddb";
import { FakeSdk } from "./support/fake-sdk";
import { GATEWAY, MockGateway } from "./support/mock-gateway";

const shared = vi.hoisted(() => ({ connect: vi.fn(), walletPay: vi.fn(), walletRecover: vi.fn(), records: 6, merkle: false }));

vi.mock("@withautonomi/ant-browser-sdk", async (original) => ({
  ...(await original<typeof import("@withautonomi/ant-browser-sdk")>()),
  AutonomiClient: { connect: shared.connect },
  getBrowserCapabilities: () => ({ operations: { uploadBlob: { available: true, missing: [] } } }),
}));
vi.mock("../src/lib/images", () => ({
  renderVersions: async () => ({ width: 4, height: 3, thumb: new Blob(["thumb"]), preview: new Blob(["preview"]) }),
}));
vi.mock("../src/lib/wallet", () => ({
  WalletProblem: class extends Error {},
  connectWallet: async () => ({ account: `0x${"4".repeat(40)}`, ant: 10n ** 20n, eth: 1n }),
  walletPayment: () => ({ pay: shared.walletPay }),
  walletRecovery: () => ({ pay: () => Promise.reject(new Error("only looks up")), recover: shared.walletRecover }),
  isUserRejection: (err: unknown) => err instanceof Error && err.message === "declined",
}));
// Sizes an album as if it were huge, without making one.
vi.mock("../src/lib/album", async (original) => {
  const album = await original<typeof import("../src/lib/album")>();
  return {
    ...album,
    estimateChunks: () => shared.records,
    planPayment: (bytes: number) => ({ ...album.planPayment(bytes), ...(shared.merkle ? { mode: "merkle" } : {}) }),
  };
});

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T; // Ids come from index.html, loaded below.
const click = (id: string) => el<HTMLButtonElement>(id).click();
const text = (id: string) => el(id).textContent;
const state = () => el("b").dataset.state;
/** Text a person can see: nothing inside a hidden element. */
function visibleText(node: Node = document.body): string {
  if (node instanceof HTMLElement && (node.hidden || node.tagName === "SCRIPT")) return "";
  return node.nodeType === Node.TEXT_NODE ? (node.textContent ?? "") : Array.from(node.childNodes, visibleText).join(" ");
}
const CRYPTO_TERMS = /\bANT\b|quote|chunk|atto|wallet|transaction|Arbitrum|0x|PAYMENT_FAILED|UPLOAD_FAILED|batch/i;
/** What a member sees, apart from the "Own wallet" choice and the page's fixed introduction and footer. */
const memberSees = () => visibleText(el("b")).replace("Own wallet", "");

let gateway: MockGateway;
let sdk: FakeSdk;
let database: FakeIndexedDb;

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/");
  gateway = new MockGateway();
  gateway.firstStatus = "confirmed";
  sdk = new FakeSdk();
  shared.records = 6;
  shared.merkle = false;
  shared.connect.mockReset().mockImplementation(async () => sdk.client);
  shared.walletPay.mockReset().mockResolvedValue({ transactionHash: `0x${"9".repeat(64)}`, totalAmount: "1800" });
  vi.stubGlobal("fetch", vi.fn(gateway.fetch));
  vi.stubGlobal("confirm", vi.fn(() => true));
  database = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", database);
  shared.walletRecover.mockReset().mockRejectedValue(new Error("no valid transaction hash"));
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => undefined;
  document.documentElement.innerHTML = readFileSync("index.html", "utf8").replace(/<script.*<\/script>/g, "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openPage(hash = ""): Promise<void> {
  history.replaceState(null, "", `/${hash}`);
  vi.resetModules();
  await import("../src/builder");
}

async function openConnected(): Promise<void> {
  saveConnection({ address: GATEWAY, token: gateway.token, savedBefore: false });
  await openPage();
  await vi.waitFor(() => expect(text("b-account-text")).toContain("left"));
}

/** Add a photo and press "Encrypt & get the price". */
async function startAlbum(): Promise<void> {
  const input = el<HTMLInputElement>("b-files");
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["photo"], "a.jpg", { type: "image/jpeg" })] });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(el("b-summary").hidden || el<HTMLButtonElement>("b-start").disabled).toBe(false));
  click("b-start");
}

const reaches = (wanted: string) => vi.waitFor(() => expect(state()).toBe(wanted), { timeout: 4000 });

async function startToFamilyPrice(): Promise<void> {
  await startAlbum();
  await reaches("quote");
  await vi.waitFor(() => expect(el<HTMLButtonElement>("b-family-pay").disabled).toBe(false));
}

describe("the introduction", () => {
  it("covers both ways to pay, and explains a family account without jargon", () => {
    const intro = document.querySelector(".page-head")!;
    expect(intro.querySelector(".lede")!.textContent).toMatch(/your own wallet, or with a family account/);
    const about = intro.querySelector("details")!;
    expect(about.open).toBe(false);
    expect(about.querySelector("summary")!.textContent).toBe("What's a family account?");
    const explanation = about.querySelector("p")!.textContent!;
    for (const point of [/runs a gateway/, /allowance/, /don't need any\s+crypto/, /invite link/, /permanent/]) expect(explanation).toMatch(point);
    expect(explanation).not.toMatch(CRYPTO_TERMS);
  });
});

describe("without a Family account", () => {
  it("looks and works as it always has", async () => {
    await openPage();
    expect(el("b-account").hidden).toBe(true);
    await startAlbum();
    await reaches("quote");
    expect(el("b-payer").hidden).toBe(true);
    expect(el("b-family").hidden).toBe(true);
    expect(visibleText(el("b"))).not.toContain("Family account");
    expect(el("b-unfinished").hidden).toBe(true);
    expect(el("b-copy-warning").hidden).toBe(true);
    expect(text("b-price")).toBe("0.0000000000000018 ANT");
    expect(text("b-price-detail")).toMatch(/^1 photos, .*, 6 storage quotes\.$/);
    click("b-pay");
    await reaches("done");
    expect(text("b-paid")).toBe("Paid 0.0000000000000018 ANT for storage (single payment, 6 records).");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still pays for large albums with Merkle", async () => {
    shared.merkle = true;
    await openPage();
    await startAlbum();
    await reaches("quote");
    expect(sdk.uploads[0]!.options.paymentMode).toBe("merkle");
  });

  it("shows upload errors in full, with Resume", async () => {
    sdk.storeFailures = 1;
    await openPage();
    await startAlbum();
    await reaches("quote");
    click("b-pay");
    await reaches("error");
    expect(text("b-error")).toBe("3 chunks failed to reach quorum (UPLOAD_FAILED)");
    expect(el("b-resume").hidden).toBe(false);
    expect(el("b-retry").hidden).toBe(true);
    expect(el("b-back").hidden).toBe(false);
  });
});

describe("connecting", () => {
  const link = `#gateway=${encodeURIComponent(GATEWAY)}&code=code-1234`;

  it("exchanges the code, takes it out of the address bar and shows the allowance", async () => {
    await openPage(link);
    expect(location.hash).toBe("");
    await vi.waitFor(() => expect(text("b-account-text")).toBe("Connected to David's gateway: £2.00 left"));
    expect(loadConnection()).toEqual({ address: GATEWAY, token: "token-5678", savedBefore: false });
  });

  it("explains a used or expired link, and keeps the connection it had", async () => {
    saveConnection({ address: GATEWAY, token: gateway.token, savedBefore: true });
    await openPage(link.replace("code-1234", "used"));
    await vi.waitFor(() => expect(text("b-account-note")).toMatch(/link has expired or was already used/));
    await vi.waitFor(() => expect(text("b-account-text")).toContain("£2.00 left"));
    expect(loadConnection()?.savedBefore).toBe(true);
  });

  it("refuses an unsafe gateway address without contacting it", async () => {
    await openPage("#gateway=http://gateway.example&code=code-1234");
    expect(location.hash).toBe("");
    await vi.waitFor(() => expect(text("b-account-note")).toMatch(/link isn't valid/));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks before switching to a different gateway", async () => {
    saveConnection({ address: "https://other.example", token: "other", savedBefore: true });
    vi.stubGlobal("confirm", vi.fn(() => false));
    await openPage(link);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(loadConnection()?.address).toBe("https://other.example");
    expect(gateway.count("POST /v1/token")).toBe(0);
  });

  it("forgets a connection the gateway has cancelled", async () => {
    saveConnection({ address: GATEWAY, token: "cancelled", savedBefore: false });
    await openPage();
    await vi.waitFor(() => expect(text("b-account-note")).toMatch(/isn't connected any more/));
    expect(loadConnection()).toBeNull();
    expect(el("b-account").hidden).toBe(true);
  });

  it("disconnects at the gateway and here", async () => {
    await openConnected();
    click("b-disconnect");
    await vi.waitFor(() => expect(el("b-account").hidden).toBe(true));
    expect(gateway.count("DELETE /v1/token")).toBe(1);
    expect(loadConnection()).toBeNull();
  });
});

describe("saving with a Family account", () => {
  it("shows pounds and no crypto terms from start to finish", async () => {
    await openConnected();
    const seen: string[] = [];
    new MutationObserver(() => seen.push(memberSees())).observe(el("b"), { subtree: true, childList: true, attributes: true });
    await startToFamilyPrice();
    expect(document.querySelector<HTMLInputElement>('input[name="b-payer"]:checked')!.value).toBe("family");
    expect(text("b-family-price")).toBe("£0.02");
    expect(visibleText()).toContain("Saved albums can't be deleted. Anyone with the album link can view them.");
    expect(gateway.sent).toBe(0);
    click("b-family-pay");
    await reaches("done");
    expect(text("b-paid")).toBe("Paid about £0.02 from your Family account.");
    await vi.waitFor(() => expect(text("b-account-text")).toBe("Connected to David's gateway: £1.98 left"));
    expect(gateway.sent).toBe(1);
    expect(shared.walletPay).not.toHaveBeenCalled();
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.filter((s) => CRYPTO_TERMS.test(s))).toEqual([]);
  });

  it("gives the warning only until the first album is saved", async () => {
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("done");
    click("b-new");
    await startToFamilyPrice();
    expect(el("b-family-warning").hidden).toBe(true);
  });

  it("uses single payments even where Photonomi would pick Merkle", async () => {
    shared.merkle = true;
    await openConnected();
    await startToFamilyPrice();
    expect(sdk.uploads[0]!.options.paymentMode).toBe("single");
  });

  it("still lets her pay from her own wallet", async () => {
    await openConnected();
    await startToFamilyPrice();
    document.querySelector<HTMLInputElement>('input[name="b-payer"][value="wallet"]')!.click();
    expect(el("b-family").hidden).toBe(true);
    expect(text("b-price")).toBe("0.0000000000000018 ANT");
    click("b-pay");
    await reaches("done");
    expect(text("b-paid")).toContain("ANT for storage");
    expect(gateway.sent).toBe(0);
  });

  it("explains a refusal on the price screen, before anything is paid", async () => {
    gateway.refusals.set("POST /v1/payments/preview", { status: 402, code: "allowance_exceeded" });
    await openConnected();
    await startToFamilyPrice();
    expect(text("b-family-problem")).toBe("This album costs more than you have left in your Family account.");
    expect(text("b-family-price")).toBe("not available");
    gateway.refusals.clear();
    click("b-family-pay"); // Now "Check again"
    await vi.waitFor(() => expect(text("b-family-price")).toBe("£0.02"));
    expect(gateway.sent).toBe(0);
  });

  it("cancels without paying", async () => {
    await openConnected();
    await startToFamilyPrice();
    click("b-quote-cancel");
    await reaches("build");
    expect(gateway.sent).toBe(0);
  });
});

describe("large albums paid for in groups", () => {
  beforeEach(() => {
    shared.records = 160;
    sdk.groups = [64, 64, 32];
  });

  it("agrees an estimate and a limit once, then pays for the rest within it", async () => {
    gateway.prices = [20, 20, 10];
    await openConnected();
    await startToFamilyPrice();
    expect(text("b-family-price")).toBe("About £0.50");
    expect(text("b-family-detail")).toContain("won't go over £0.58 without asking you again");
    click("b-family-pay");
    await reaches("done");
    expect(text("b-paid")).toBe("Paid about £0.50 from your Family account.");
    expect(gateway.sent).toBe(3);
  });

  it("stops and asks with a new estimate when the limit would be passed", async () => {
    gateway.prices = [20, 40, 20];
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("busy");
    await reaches("quote");
    await vi.waitFor(() => expect(text("b-family-price")).toBe("About £0.80"));
    expect(gateway.sent).toBe(1);
    expect(text("b-family-detail")).toContain("£0.20 of this has already been paid");
    expect(el("b-payer").hidden).toBe(true);
    click("b-family-pay");
    await reaches("done");
    expect(gateway.sent).toBe(3);
  });

  it("says what's already been paid when a later price can't be checked, then carries on", async () => {
    gateway.prices = [20, 20, 10];
    await openConnected();
    await startToFamilyPrice();
    const real = gateway.fetch;
    let previews = 1; // The first has been made.
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (input.endsWith("/preview") && ++previews === 2) throw new TypeError("Failed to fetch");
      return real(input, init);
    });
    click("b-family-pay");
    await reaches("busy");
    await reaches("quote");
    await vi.waitFor(() => expect(text("b-family-problem")).toMatch(/Couldn't reach/));
    expect(text("b-family-detail")).toContain("£0.20 of this has already been paid");
    click("b-family-pay");
    await reaches("done");
    expect(gateway.sent).toBe(3);
  });

  it("won't start an album the allowance can't finish", async () => {
    gateway.prices = [20];
    gateway.allowancePence = 30;
    await openConnected();
    await startAlbum();
    await reaches("quote");
    await vi.waitFor(() => expect(text("b-family-problem")).toContain("£0.30 left"));
    click("b-family-pay");
    await new Promise((r) => setTimeout(r, 20));
    expect(gateway.sent).toBe(0);
  });
});

describe("when a payment goes wrong", () => {
  it.each([
    [500, "internal_error"],
    [503, "service_unavailable"],
  ])("doesn't say nothing was paid after a %i, and finds the payment when asked again", async (status, code) => {
    await openConnected();
    await startToFamilyPrice();
    const real = gateway.fetch;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const reply = await real(input, init); // The payment is made, whatever the reply says.
      return input.endsWith("/v1/payments") ? new Response(JSON.stringify({ code, message: "" }), { status }) : reply;
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    click("b-family-pay");
    await vi.advanceTimersByTimeAsync(8000);
    await reaches("error");
    expect(text("b-error")).toMatch(/don't know yet/);
    expect(el("b-retry").hidden).toBe(true);
    click("b-resume");
    await reaches("done");
    expect(gateway.sent).toBe(1);
  });

  it("offers a new price after a confirmed revert, reusing the encrypted album, and asks first", async () => {
    gateway.firstStatus = "reverted";
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("error");
    expect(text("b-error")).toMatch(/didn't go through.*nothing was taken/i);
    expect(el("b-resume").hidden).toBe(true);
    expect(memberSees()).not.toMatch(CRYPTO_TERMS);

    gateway.firstStatus = "confirmed";
    gateway.prices = [2, 3];
    click("b-retry");
    await reaches("quote");
    await vi.waitFor(() => expect(text("b-family-price")).toBe("£0.03"));
    expect(gateway.sent).toBe(1);
    expect(text("b-family-detail")).toContain("This is a new price, because your last payment didn't go through");
    click("b-family-pay");
    await reaches("done");
    const [failed, retried] = gateway.calls.filter((c) => `${c.method} ${c.path}` === "POST /v1/payments").map((c) => JSON.parse(c.body!));
    expect(failed).not.toHaveProperty("retryOf");
    expect(retried).toMatchObject({ retryOf: [...gateway.payments.keys()][0], retryConfirmed: true });
    expect(text("b-account-text")).toContain("left");
    expect(sdk.uploads).toHaveLength(2);
    expect(sdk.uploads[1]!.blob).toBe(sdk.uploads[0]!.blob);
    expect(text("b-paid")).toContain("£0.03");
  });

  it("doesn't blame an old payment when trying again fails for another reason", async () => {
    gateway.firstStatus = "reverted";
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("error");
    shared.connect.mockRejectedValueOnce(new Error("no route"));
    click("b-retry");
    await vi.waitFor(() => expect(text("b-error")).toMatch(/Nothing has been paid/));
    expect(el("b-retry").hidden).toBe(false);
  });

  it("keeps hold of an unknown payment if checking it fails too", async () => {
    gateway.refusals.set("POST /v1/payments", { status: 409, code: "payment_conflict" });
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("error");
    shared.connect.mockRejectedValueOnce(new Error("no route"));
    click("b-resume");
    await reaches("busy");
    await reaches("error");
    expect(text("b-resume")).toBe("Check again");
    expect(el("b-back").hidden).toBe(true);
  });

  it("only offers to check again while a payment's outcome is unknown, and never pays twice", async () => {
    gateway.loseReplies = 4;
    await openConnected();
    await startToFamilyPrice();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    click("b-family-pay");
    await vi.advanceTimersByTimeAsync(8000);
    await reaches("error");
    expect(text("b-error")).toMatch(/don't know yet/);
    expect(text("b-resume")).toBe("Check again");
    expect(el("b-retry").hidden).toBe(true);
    expect(el("b-back").hidden).toBe(true);
    expect(el("b-disconnect").hidden).toBe(true);

    click("b-resume");
    expect(el("b-cancel").hidden).toBe(true);
    await reaches("done");
    expect(gateway.sent).toBe(1);
    expect(sdk.uploads).toHaveLength(1);
  });

  /** Get as far as the gateway saying it has no record of the payment. */
  async function reachNoRecord(): Promise<void> {
    await openConnected();
    await startToFamilyPrice();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    click("b-family-pay");
    await vi.advanceTimersByTimeAsync(8000);
    await reaches("error");
    click("b-resume");
    await vi.waitFor(() => expect(text("b-error")).toMatch(/no record of this payment/));
    expect(el("b-resume").hidden).toBe(true);
  }

  it("offers a new price once the gateway says it has no such payment", async () => {
    gateway.offline.add("/v1/payments");
    await reachNoRecord();
    expect(el("b-back").hidden).toBe(false);
    gateway.offline.clear();
    click("b-retry");
    await reaches("quote");
    await vi.waitFor(() => expect(el<HTMLButtonElement>("b-family-pay").disabled).toBe(false));
    expect(text("b-family-detail")).not.toContain("already been paid");
    click("b-family-pay");
    await reaches("done");
    expect(gateway.sent).toBe(1);
    expect(text("b-paid")).toContain("£0.02");
  });

  it.each(["before the new price is shown", "while the new price is on screen"])("goes back to a missing payment that turns up %s, instead of paying again", async (when) => {
    gateway.loseReplies = 4;
    gateway.reserved = true; // The gateway hasn't sent it yet, so it says there's no such payment.
    await reachNoRecord();
    if (when.startsWith("before")) gateway.reserved = false;
    click("b-retry");
    if (when.startsWith("while")) {
      await reaches("quote");
      await vi.waitFor(() => expect(el<HTMLButtonElement>("b-family-pay").disabled).toBe(false));
      gateway.reserved = false;
      click("b-family-pay");
    }
    await vi.waitFor(() => expect(text("b-error")).toMatch(/has gone through, so you don't need to pay again/));
    click("b-resume");
    await reaches("done");
    expect(gateway.sent).toBe(1);
    expect(text("b-paid")).toBe("Paid about £0.02 from your Family account.");
  });

  it("gets a new price when the one on screen has expired", async () => {
    await openConnected();
    gateway.refusals.set("POST /v1/payments/preview", { status: 422, code: "quote_expired" });
    await startAlbum();
    await reaches("error");
    expect(text("b-error")).toBe("This price has expired. Get a new price to carry on. Nothing was taken for this payment.");
    gateway.refusals.clear();
    click("b-retry");
    await reaches("quote");
    await vi.waitFor(() => expect(text("b-family-price")).toBe("£0.02"));
    expect(gateway.sent).toBe(0);
  });

  it("doesn't pay if it can't first record that it's about to", async () => {
    await openConnected();
    await startToFamilyPrice();
    database.full = true;
    click("b-family-pay");
    await reaches("error");
    expect(text("b-error")).toMatch(/Nothing has been paid/);
    expect(gateway.sent).toBe(0);
  });

  it("resumes an interrupted upload without paying again", async () => {
    sdk.storeFailures = 1;
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("error");
    expect(memberSees()).not.toMatch(CRYPTO_TERMS);
    expect(text("b-resume")).toBe("Resume upload");
    click("b-resume");
    await reaches("done");
    expect(gateway.sent).toBe(1);
  });
});

describe("finishing an album after the page closed", () => {
  const html = () => readFileSync("index.html", "utf8").replace(/<script.*<\/script>/g, "");
  const listed = () => el("b-unfinished-list").textContent;
  const button = (label: string) => [...el("b-unfinished").querySelectorAll("button")].find((b) => b.textContent === label)!;
  const kept = () => database.stores.get("albums")?.size ?? 0;

  /** Load the page again, as new: nothing in memory carries over. */
  async function reload(): Promise<void> {
    document.documentElement.innerHTML = html();
    await openPage();
    await vi.waitFor(() => expect(el("b-unfinished").hidden).toBe(false));
  }
  const sameFile = () => expect(new Set(sdk.uploads.map((u) => u.blob)).size).toBe(1);
  async function finishToPrice(): Promise<void> {
    button("Finish saving").click();
    await reaches("quote");
    await vi.waitFor(() => expect(el<HTMLButtonElement>("b-family-pay").disabled).toBe(false));
  }

  it("keeps the encrypted album before asking for prices, and deletes it once the link is saved", async () => {
    await openConnected();
    await startToFamilyPrice();
    expect(kept()).toBe(1);
    expect([...database.stores.get("albums")!.values()][0]).toMatchObject({ title: "Photo album", photos: 1, paymentMode: "single", gateway: GATEWAY, file: sdk.uploads[0]!.blob });
    click("b-family-pay");
    await reaches("done");
    await vi.waitFor(() => expect(kept()).toBe(0));
    expect(el("b-unfinished").hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem("photonomi.albums")!)).toHaveLength(1);
  });

  it("closed before prices: gets a price, asks, and pays once", async () => {
    sdk.closeAt = "before prices";
    await openConnected();
    await startAlbum();
    await vi.waitFor(() => expect(sdk.uploads).toHaveLength(1));
    await reload();
    expect(listed()).toContain("Photo album · 1 photo");
    await finishToPrice();
    expect(gateway.sent).toBe(0);
    click("b-family-pay");
    await reaches("done");
    expect(gateway.sent).toBe(1);
    sameFile();
    expect(text("b-paid")).toBe("Paid about £0.02 from your Family account.");
    await vi.waitFor(() => expect(kept()).toBe(0));
  });

  it("closed with the price on screen: asks again with a new price, and looks nothing up", async () => {
    await openConnected();
    await startToFamilyPrice();
    gateway.calls.length = 0;
    await reload();
    await finishToPrice();
    expect(sdk.uploads[1]!.options.checkpoint).toBeUndefined();
    expect(gateway.calls.some((c) => c.path.startsWith("/v1/payments/") && c.method === "GET")).toBe(false);
    click("b-family-pay");
    await reaches("done");
    expect(gateway.sent).toBe(1);
  });

  it.each(["submitted", "paid", "stored"] as const)("closed once the payment was %s: finishes without asking or paying again", async (moment) => {
    sdk.closeAt = moment;
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await vi.waitFor(() => expect(sdk.closeAt).toBeNull());
    await reload();
    const posts = gateway.count("POST /v1/payments");
    button("Finish saving").click();
    expect(el("b-quote-cancel").closest<HTMLElement>("[data-show]")!.hidden).toBe(true);
    await reaches("done");
    expect(gateway.count("POST /v1/payments")).toBe(posts);
    expect(gateway.sent).toBe(1);
    sameFile();
    expect(text("b-paid")).toBe("Paid about £0.02 from your Family account.");
    expect(el<HTMLInputElement>("b-link").value).toContain("/a/#");
    await vi.waitFor(() => expect(kept()).toBe(0));
  });

  it("closed while asking to pay, before the gateway heard: looks it up, then offers a new price", async () => {
    await openConnected();
    await startToFamilyPrice();
    // The request never arrives, and the closed page never hears back or tries again.
    const asked = vi.fn();
    vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
      if (!input.endsWith("/v1/payments")) return gateway.fetch(input, init);
      asked();
      return new Promise(() => undefined);
    });
    click("b-family-pay");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
    vi.stubGlobal("fetch", gateway.fetch);
    await reload();
    button("Finish saving").click();
    await reaches("error");
    expect(text("b-error")).toMatch(/no record of this payment/);
    expect(gateway.sent).toBe(0);
    click("b-retry");
    await reaches("quote");
  });

  it("closed after a payment that reverted: shows the new price, asks, and says it's a retry", async () => {
    gateway.firstStatus = "submitted";
    gateway.statuses = ["reverted"];
    sdk.closeAt = "submitted";
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await vi.waitFor(() => expect(sdk.closeAt).toBeNull());
    await reload();
    button("Finish saving").click();
    await reaches("error");
    expect(text("b-error")).toMatch(/didn't go through/);
    gateway.firstStatus = "confirmed";
    gateway.prices = [2, 3];
    await reload(); // Closing it again on the error screen changes nothing.
    await finishToPrice();
    expect(text("b-family-price")).toBe("£0.03");
    expect(text("b-family-detail")).toContain("your last payment didn't go through");
    click("b-family-pay");
    await reaches("done");
    expect(JSON.parse(gateway.calls.filter((c) => c.path === "/v1/payments").at(-1)!.body!)).toMatchObject({ retryConfirmed: true });
    expect(text("b-paid")).toBe("Paid about £0.03 from your Family account.");
  });

  it("closed between the parts of a large album: keeps what's paid, and asks before paying more", async () => {
    shared.records = 160;
    sdk.groups = [64, 64, 32];
    gateway.prices = [20, 20, 10];
    sdk.closeAt = "paid";
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await vi.waitFor(() => expect(sdk.closeAt).toBeNull());
    await reload();
    await finishToPrice();
    expect(gateway.sent).toBe(1);
    expect(text("b-family-detail")).toContain("£0.20 of this has already been paid");
    expect(el("b-payer").hidden).toBe(true);
    await reload(); // With the second price on screen, and not agreed.
    await finishToPrice();
    expect(gateway.sent).toBe(1);
    click("b-family-pay");
    await reaches("done");
    expect(gateway.sent).toBe(3);
    expect(text("b-paid")).toBe("Paid about £0.50 from your Family account.");
  });

  it("calls a second payment what it is when the first one can't be used any more", async () => {
    sdk.closeAt = "paid";
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await vi.waitFor(() => expect(sdk.closeAt).toBeNull());
    // The proof of payment expired, so the SDK starts that part again.
    const progress = database.stores.get("progress")!;
    const [id, saved] = [...progress][0]!;
    progress.set(id, { ...(saved as object), checkpoint: JSON.stringify({ paid: [], prices: {}, pending: null }) });
    await reload();
    await finishToPrice();
    expect(gateway.sent).toBe(1);
    expect(text("b-family-detail")).toMatch(/£0.02 of this has already been paid.*this is a further payment/);
  });

  it("leaves an album alone while another tab is saving it", async () => {
    await openConnected();
    await startToFamilyPrice();
    await reload();
    vi.stubGlobal("navigator", { locks: { request: async (_name: string, _options: LockOptions, work: (lock: null) => void) => work(null) } });
    button("Finish saving").click();
    await vi.waitFor(() => expect(text("b-unfinished-note")).toMatch(/being saved in another tab/));
    expect(sdk.uploads).toHaveLength(1);
    button("Delete").click();
    await new Promise((r) => setTimeout(r, 20));
    expect(kept()).toBe(1);
  });

  it("won't carry on without the Family account that was paying", async () => {
    sdk.closeAt = "submitted";
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await vi.waitFor(() => expect(sdk.closeAt).toBeNull());
    localStorage.clear();
    await reload();
    button("Finish saving").click();
    await vi.waitFor(() => expect(text("b-unfinished-note")).toMatch(/isn't connected/));
    expect(sdk.uploads).toHaveLength(1);
    expect(kept()).toBe(1);
  });

  it("keeps the copy if the browser won't save the link", async () => {
    await openConnected();
    await startToFamilyPrice();
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    click("b-family-pay");
    await reaches("done");
    setItem.mockRestore();
    await vi.waitFor(() => expect(el("b-unfinished").hidden).toBe(false));
    expect(kept()).toBe(1);
  });

  it("keeps a copy that's been paid for when you go back, and can delete it after a warning", async () => {
    sdk.storeFailures = 1;
    await openConnected();
    await startToFamilyPrice();
    click("b-family-pay");
    await reaches("error");
    click("b-back");
    await vi.waitFor(() => expect(el("b-unfinished").hidden).toBe(false));
    button("Delete").click();
    await vi.waitFor(() => expect(kept()).toBe(0));
    expect(vi.mocked(confirm).mock.lastCall![0]).toMatch(/already paid/);
    await vi.waitFor(() => expect(el("b-unfinished").hidden).toBe(true));
  });

  it("forgets an album cancelled before paying", async () => {
    await openConnected();
    await startToFamilyPrice();
    click("b-quote-cancel");
    await reaches("build");
    await vi.waitFor(() => expect(kept()).toBe(0));
  });

  it("warns before payment if there's no room for a copy, or little space left", async () => {
    database.full = true;
    await openPage();
    await startAlbum();
    await reaches("quote");
    expect(el("b-copy-warning").hidden).toBe(false);
    expect(text("b-copy-warning")).toMatch(/you'd have to pay again/);
    click("b-pay");
    await reaches("done");

    database.full = false;
    vi.stubGlobal("navigator", { storage: { estimate: async () => ({ quota: 100, usage: 100 }) } });
    click("b-new");
    await startAlbum();
    await reaches("quote");
    expect(text("b-copy-warning")).toMatch(/low on space/);
  });

  describe("from your own wallet", () => {
    const receipt = { transactionHash: `0x${"9".repeat(64)}`, totalAmount: "1800" };
    /** A wallet that reports its transaction, so it's in the SDK's checkpoint. */
    const sends = () =>
      shared.walletPay.mockImplementation(async (_network, _quotes, context) => {
        await context.submitted({ ...receipt, wait: async () => ({ status: "confirmed", receipt }) });
        return receipt;
      });

    async function payFromWallet(): Promise<void> {
      await openPage();
      await startAlbum();
      await reaches("quote");
      click("b-pay");
    }

    it("closed with the price on screen: starts again with a new price", async () => {
      await openPage();
      await startAlbum();
      await reaches("quote");
      await reload();
      button("Finish saving").click();
      await reaches("quote");
      expect(shared.walletRecover).not.toHaveBeenCalled();
      click("b-pay");
      await reaches("done");
      expect(shared.walletPay).toHaveBeenCalledOnce();
    });

    it("closed after paying: looks the payment up by its hash and doesn't ask the wallet to pay again", async () => {
      sends();
      shared.walletRecover.mockResolvedValue(receipt);
      sdk.closeAt = "submitted";
      await payFromWallet();
      await vi.waitFor(() => expect(sdk.closeAt).toBeNull());
      await reload();
      button("Finish saving").click();
      await reaches("done");
      expect(shared.walletPay).toHaveBeenCalledOnce();
      expect(shared.walletRecover.mock.calls[0]![2]).toMatchObject({ submissions: [receipt.transactionHash] });
      expect(text("b-paid")).toBe("You'd already paid for this album, so there was nothing more to pay.");
      sameFile();
    });

    it("closed with the wallet open: won't pay again until you've checked the wallet", async () => {
      shared.walletPay.mockImplementation(() => new Promise(() => undefined));
      await payFromWallet();
      await vi.waitFor(() => expect(shared.walletPay).toHaveBeenCalledOnce());
      await reload();
      button("Finish saving").click();
      await reaches("error");
      expect(text("b-error")).toMatch(/can't tell whether your wallet made this payment/);
      vi.stubGlobal("confirm", vi.fn(() => false));
      click("b-retry");
      expect(confirm).toHaveBeenCalledOnce();
      expect(sdk.uploads).toHaveLength(2);
      vi.stubGlobal("confirm", vi.fn(() => true));
      click("b-retry");
      await reaches("quote");
      expect(shared.walletPay).toHaveBeenCalledOnce();
    });

    it("offers a new price straight away after the payment was declined in the wallet", async () => {
      shared.walletPay.mockRejectedValueOnce(new Error("declined"));
      await payFromWallet();
      await reaches("error");
      expect(text("b-error")).toBe("You declined the payment in your wallet, so nothing was paid.");
      expect(el("b-resume").hidden).toBe(true);
      click("b-retry");
      await reaches("quote");
      click("b-pay");
      await reaches("done");
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});
