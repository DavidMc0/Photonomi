import { beforeEach, describe, expect, it } from "vitest";
import { loadSaved, savePrivateUpload, type SavedPrivateUpload } from "../src/lib/saved";

const upload = (n: number): SavedPrivateUpload => ({
  name: `photo-${n}.jpg`,
  size: 1000 + n,
  contentType: "image/jpeg",
  dataMap: `ZGF0YW1hcC0${n}`,
  sha256: n.toString(16).padStart(64, "0"),
  date: "2026-12-05T12:00:00.000Z",
});

describe("saved private uploads", () => {
  beforeEach(() => localStorage.clear());

  it("reads empty storage as an empty list", () => {
    expect(loadSaved()).toEqual([]);
  });

  it("keeps the newest first and replaces a repeat of the same DataMap", () => {
    savePrivateUpload(upload(1));
    savePrivateUpload(upload(2));
    savePrivateUpload({ ...upload(1), tx: "0xabc" });
    expect(loadSaved().map((u) => [u.name, u.tx])).toEqual([
      ["photo-1.jpg", "0xabc"],
      ["photo-2.jpg", undefined],
    ]);
  });

  it("ignores malformed entries and unreadable storage", () => {
    localStorage.setItem("photonomi.private-uploads", JSON.stringify([upload(3), { name: "x" }, null]));
    expect(loadSaved()).toEqual([upload(3)]);
    localStorage.setItem("photonomi.private-uploads", "{not json");
    expect(loadSaved()).toEqual([]);
  });

  it("caps the list at 50", () => {
    for (let i = 0; i < 55; i++) savePrivateUpload(upload(i));
    const list = loadSaved();
    expect(list).toHaveLength(50);
    expect(list[0]!.name).toBe("photo-54.jpg");
  });
});
