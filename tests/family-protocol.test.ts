import { describe, expect, it } from "vitest";
import { formatMoney } from "../src/lib/family-gateway/money";
import { parseCapabilities, parseErrorCode, parseMember, parsePayment, parsePreview, parseToken } from "../src/lib/family-gateway/protocol";

const payment = { id: "a".repeat(64), status: "submitted", transactionHash: `0x${"b".repeat(64)}`, totalAmount: "300" };

describe("money", () => {
  it("shows whole minor units as pounds or dollars", () => {
    expect(formatMoney({ currency: "GBP", minorUnits: 200 })).toBe("£2.00");
    expect(formatMoney({ currency: "GBP", minorUnits: 2 })).toBe("£0.02");
    expect(formatMoney({ currency: "USD", minorUnits: 123456 })).toBe("$1,234.56");
  });
});

describe("gateway replies", () => {
  it("reads well-formed replies, ignoring extra fields", () => {
    expect(parsePayment({ ...payment, extra: 1 })).toEqual(payment);
    expect(parsePreview({ displayPrice: { currency: "GBP", minorUnits: 2 }, totalAmount: "300" })).toEqual({ price: { currency: "GBP", minorUnits: 2 }, retryOf: null });
    expect(parseMember({ gatewayName: "David's gateway", allowanceLeft: { currency: "GBP", minorUnits: 200 } })).toEqual({
      gatewayName: "David's gateway",
      allowanceLeft: { currency: "GBP", minorUnits: 200 },
    });
    expect(parseToken({ token: "abc" })).toBe("abc");
    expect(parseCapabilities({ protocolVersion: 1, paymentTypes: ["single"] })).toEqual({ protocolVersion: 1, paymentTypes: ["single"] });
  });

  it.each([
    ["an unknown status", { ...payment, status: "pending" }],
    ["a bad id", { ...payment, id: "abc" }],
    ["a bad hash", { ...payment, transactionHash: "0x12" }],
    ["a fractional amount", { ...payment, totalAmount: "3.5" }],
    ["a numeric amount", { ...payment, totalAmount: 300 }],
    ["nothing", null],
  ])("refuses a payment with %s", (_, reply) => {
    expect(parsePayment(reply)).toBeNull();
  });

  it("refuses money that isn't whole, positive and in a known currency", () => {
    for (const price of [{ currency: "GBP", minorUnits: 1.5 }, { currency: "GBP", minorUnits: -1 }, { currency: "EUR", minorUnits: 1 }, { currency: "GBP", minorUnits: "2" }, 2]) {
      expect(parsePreview({ displayPrice: price })).toBeNull();
    }
  });

  it("reads which failed payment a price would retry, and refuses one it can't read", () => {
    const displayPrice = { currency: "GBP", minorUnits: 2 };
    expect(parsePreview({ displayPrice, retryOf: payment.id })).toEqual({ price: displayPrice, retryOf: payment.id });
    expect(parsePreview({ displayPrice, retryOf: null })).toEqual({ price: displayPrice, retryOf: null });
    for (const retryOf of ["abc", 5, true, {}]) expect(parsePreview({ displayPrice, retryOf })).toBeNull();
  });

  it("refuses a token that can't go in a header", () => {
    for (const token of ["", "a b", "a\nb", 5, "x".repeat(5000)]) expect(parseToken({ token })).toBeNull();
  });

  it("tells known error codes from unknown ones", () => {
    expect(parseErrorCode({ code: "allowance_exceeded", message: "…" })).toBe("allowance_exceeded");
    expect(parseErrorCode({ code: "toString", message: "…" })).toBe("unrecognised");
    expect(parseErrorCode({ message: "…" })).toBeNull();
    expect(parseErrorCode("<html>")).toBeNull();
  });
});
