import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConnection, saveConnection } from "../src/lib/family-gateway/connection";
import { FakeSdk } from "./support/fake-sdk";
import { GATEWAY, MockGateway } from "./support/mock-gateway";

const shared = vi.hoisted(() => ({ connect: vi.fn(), walletPay: vi.fn(), records: 6, merkle: false }));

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

describe("without a Family account", () => {
  it("looks and works as it always has", async () => {
    await openPage();
    expect(el("b-account").hidden).toBe(true);
    await startAlbum();
    await reaches("quote");
    expect(el("b-payer").hidden).toBe(true);
    expect(el("b-family").hidden).toBe(true);
    expect(visibleText()).not.toContain("Family account");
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

  it("lets her go back once the gateway says it has no such payment", async () => {
    gateway.offline.add("/v1/payments");
    await openConnected();
    await startToFamilyPrice();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    click("b-family-pay");
    await vi.advanceTimersByTimeAsync(8000);
    await reaches("error");
    click("b-resume");
    await vi.waitFor(() => expect(text("b-error")).toMatch(/no record of a payment/));
    expect(el("b-back").hidden).toBe(false);
    expect(el("b-resume").hidden).toBe(true);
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
