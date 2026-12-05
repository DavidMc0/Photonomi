import { describe, expect, it } from "vitest";
import { bytesEqual, fromBase64, fromBase64Url, sha256Hex, toBase64, toBase64Url } from "../src/lib/bytes";

describe("base64", () => {
  it("round-trips every byte value", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(bytesEqual(fromBase64(toBase64(all)), all)).toBe(true);
    expect(bytesEqual(fromBase64Url(toBase64Url(all)), all)).toBe(true);
  });

  it("handles inputs larger than one conversion block", () => {
    const big = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) & 0xff);
    expect(bytesEqual(fromBase64(toBase64(big)), big)).toBe(true);
  });

  it("makes URL-safe text without padding", () => {
    const text = toBase64Url(new Uint8Array([0xfb, 0xff, 0xfe, 0x01]));
    expect(text).toBe("-__-AQ");
    expect(text).not.toMatch(/[+/=]/);
  });

  it("encodes a 32-byte key in 43 characters", () => {
    expect(toBase64Url(new Uint8Array(32))).toHaveLength(43);
  });

  it("rejects characters outside base64url", () => {
    expect(() => fromBase64Url("abc+")).toThrow();
  });
});

describe("bytesEqual", () => {
  it("compares length and content", () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});

describe("sha256Hex", () => {
  it("hashes the same bytes the same way as a Blob or a Uint8Array", async () => {
    const bytes = new TextEncoder().encode("abc");
    const expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(await sha256Hex(bytes)).toBe(expected);
    expect(await sha256Hex(new Blob([bytes]))).toBe(expected);
  });
});
