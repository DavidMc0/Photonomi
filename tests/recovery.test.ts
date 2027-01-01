import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSpending, type Spending } from "../src/lib/family-gateway/spending";
import { UploadJournal } from "../src/lib/recovery/journal";
import { mayHavePaid, newProgress, parseAlbumCopy, parseProgress, type AlbumCopy, type UploadProgress } from "../src/lib/recovery/record";
import { freeSpace, isLowOnSpace } from "../src/lib/recovery/space";
import { recoveryStore } from "../src/lib/recovery/store";
import { holdAlbum } from "../src/lib/recovery/tab-lock";
import { FakeIndexedDb } from "./support/fake-indexeddb";

const album: AlbumCopy = {
  id: "one",
  file: new Blob(["encrypted"]),
  key: new Uint8Array(32).fill(7),
  title: "Summer",
  credit: "Sam",
  photos: 3,
  paymentMode: "single",
  gateway: "https://gateway.example",
  started: "2027-01-01T10:00:00.000Z",
};
const spent: Spending = { records: 160, groups: 1, spent: { currency: "GBP", minorUnits: 20 }, latest: 20, cap: 58 };
const progress: UploadProgress = { ...newProgress(spent), checkpoint: "c2", beforePrices: "c1", payment: "asked", payer: "family" };

let database: FakeIndexedDb;
beforeEach(() => {
  database = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", database);
});
afterEach(() => vi.unstubAllGlobals());

describe("what's kept", () => {
  it("comes back as it was, except that nothing agreed carries over", () => {
    expect(parseAlbumCopy(album)).toEqual(album);
    const missing = { paymentId: "a".repeat(64), checkpoint: "c0", spending: spent };
    expect(parseProgress({ ...progress, missing })).toEqual({ ...progress, spending: { ...spent, cap: null }, missing: { ...missing, spending: { ...spent, cap: null } } });
  });

  it.each([
    ["no file", { file: "text" }],
    ["an empty file", { file: new Blob([]) }],
    ["a short key", { key: new Uint8Array(5) }],
    ["an unknown payment mode", { paymentMode: "auto" }],
    ["an unsafe gateway address", { gateway: "http://gateway.example" }],
    ["a fractional count", { photos: 1.5 }],
  ])("refuses an album with %s", (_, change) => expect(parseAlbumCopy({ ...album, ...change })).toBeNull());

  it.each([
    ["an unknown payment stage", { payment: "paid" }],
    ["a payment but no checkpoint to find it by", { checkpoint: null }],
    ["a payment nobody made", { payer: null }],
    ["a fractional amount", { spending: { ...spent, spent: { currency: "GBP", minorUnits: 1.5 } } }],
    ["a latest payment over the total", { spending: { ...spent, latest: 21 } }],
    ["a damaged missing payment", { missing: { paymentId: "x" } }],
  ])("refuses progress with %s", (_, change) => expect(parseProgress({ ...progress, ...change })).toBeNull());

  it("knows when money may be at stake", () => {
    const fresh = newProgress(newSpending(1));
    expect(mayHavePaid(fresh)).toBe(false);
    expect(mayHavePaid({ ...fresh, walletPaid: true })).toBe(true);
    expect(mayHavePaid(progress)).toBe(true);
    expect(mayHavePaid({ ...fresh, spending: spent })).toBe(true);
  });
});

describe("storage", () => {
  it("adds, updates, lists oldest first and removes", async () => {
    await recoveryStore.add({ album: { ...album, id: "two", started: "2027-01-02" }, progress });
    await recoveryStore.add({ album, progress: newProgress(spent) });
    await recoveryStore.saveProgress("one", progress);
    const list = await recoveryStore.list();
    expect(list.map((s) => s.album.id)).toEqual(["one", "two"]);
    expect(list[0]!.progress.checkpoint).toBe("c2");
    expect(list[0]!.album.file).toBe(album.file);
    await recoveryStore.remove("one");
    await recoveryStore.remove("two");
    expect(await recoveryStore.list()).toEqual([]);
    expect([...database.stores.values()].every((rows) => rows.size === 0)).toBe(true);
  });

  it("skips a damaged entry and keeps the others", async () => {
    await recoveryStore.add({ album, progress });
    await recoveryStore.add({ album: { ...album, id: "two" }, progress });
    database.stores.get("progress")!.set("one", { checkpoint: 5 });
    expect((await recoveryStore.list()).map((s) => s.album.id)).toEqual(["two"]);
  });

  it("says so when the device is full", async () => {
    database.full = true;
    await expect(recoveryStore.add({ album, progress })).rejects.toThrow("full");
  });
});

describe("where an upload carries on from", () => {
  const journal = () => new UploadJournal(album, newProgress(newSpending(1)), true);

  it("starts from the beginning until the first price is agreed", async () => {
    const j = journal();
    expect(j.begin()).toBeNull();
    await j.checkpoint("priced 1");
    await j.checkpoint("asking 1");
    await j.priced();
    expect(j.begin()).toBeNull();
  });

  it("looks a payment up once it's been agreed, and keeps it when the next price isn't", async () => {
    await recoveryStore.add({ album, progress: newProgress(newSpending(1)) });
    const j = journal();
    j.begin();
    await j.checkpoint("priced 1");
    await j.checkpoint("asking 1");
    await j.priced();
    await j.update({ payment: "asked", payer: "family" });
    expect((await recoveryStore.list())[0]!.progress).toMatchObject({ checkpoint: "asking 1", payment: "asked" });
    for (const c of ["sent 1", "receipt 1", "paid 1", "priced 2", "asking 2"]) await j.checkpoint(c);
    expect(j.progress.payment).toBe("asked"); // Until the second price is put to the member.
    await j.priced();
    expect(j.begin()).toBe("paid 1");
  });
});

describe("other tabs", () => {
  it("lets one tab have an album at a time", async () => {
    const held = new Set<string>();
    const request = async (name: string, _: LockOptions, work: (lock: object | null) => unknown) => {
      if (held.has(name)) return work(null);
      held.add(name);
      await work({});
      held.delete(name);
    };
    vi.stubGlobal("navigator", { locks: { request } });
    const release = await holdAlbum("one");
    expect(release).not.toBeNull();
    expect(await holdAlbum("one")).toBeNull();
    expect(await holdAlbum("two")).not.toBeNull();
    release!();
    await vi.waitFor(async () => expect(await holdAlbum("one")).not.toBeNull());
  });

  it("carries on where the browser has no locks", async () => {
    vi.stubGlobal("navigator", {});
    expect(await holdAlbum("one")).not.toBeNull();
  });
});

describe("free space", () => {
  it("needs room for the SDK's working copy, and never guesses", async () => {
    vi.stubGlobal("navigator", { storage: { estimate: async () => ({ quota: 1000, usage: 900 }) } });
    const free = await freeSpace();
    expect(free).toBe(100);
    expect(isLowOnSpace(free, 95)).toBe(true);
    expect(isLowOnSpace(free, 90)).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(await freeSpace()).toBeNull();
    expect(isLowOnSpace(null, 95)).toBe(false);
  });
});
