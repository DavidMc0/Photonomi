import { describe, expect, it } from "vitest";
import { CHUNK_BYTES, estimateChunks, planPayment, planSinglePayment } from "../src/lib/album";
import type { Money } from "../src/lib/family-gateway/money";
import { agree, askAgain, decide, newSpending, paymentFailed, type Offer, type Spending } from "../src/lib/family-gateway/spending";

const gbp = (minorUnits: number): Money => ({ currency: "GBP", minorUnits });
/** An album file that needs about this many records. */
const albumOf = (records: number) => (records - 3) * CHUNK_BYTES;

function ask(spending: Spending, pence: number, quotes: number): Offer {
  const decision = decide(spending, gbp(pence), quotes);
  if (decision.action !== "ask") throw new Error("Expected to be asked");
  return decision.offer;
}
function approved(spending: Spending, pence: number, quotes: number): Spending {
  const decision = decide(spending, gbp(pence), quotes);
  if (decision.action !== "pay") throw new Error("Expected to be approved");
  return decision.spending;
}

describe("planSinglePayment", () => {
  it("prices a large album as one payment per record, where planPayment picks Merkle", () => {
    const bytes = albumOf(120);
    expect(planPayment(bytes).mode).toBe("merkle");
    expect(planSinglePayment(bytes)).toMatchObject({ mode: "single", chunks: 120, billed: 120 });
    expect(planSinglePayment(albumOf(20))).toEqual(planPayment(albumOf(20)));
  });
});

describe("an album paid for in one go", () => {
  it("always asks first, at exactly the quoted price", () => {
    const offer = ask(newSpending(albumOf(64)), 20, 64);
    expect(offer).toEqual({ price: gbp(20), paid: gbp(0), estimate: gbp(20), cap: gbp(20) });
  });

  it("asks again if an unexpected extra payment turns up", () => {
    const first = newSpending(albumOf(10));
    const spending = agree(first, ask(first, 3, 10));
    expect(ask(spending, 1, 2)).toMatchObject({ paid: gbp(3), estimate: gbp(4) });
  });
});

describe("an album paid for in groups", () => {
  // 64 + 64 + 32 records
  const start = newSpending(albumOf(160));

  it("estimates the rest from the first group's price per record, with a margin on the rest only", () => {
    expect(estimateChunks(albumOf(160))).toBe(160);
    // 96 more records at 20p per 64 is 30p; a quarter more on that rounds up to 38p.
    expect(ask(start, 20, 64)).toEqual({ price: gbp(20), paid: gbp(0), estimate: gbp(50), cap: gbp(58) });
  });

  it("rounds the estimate up, and allows for records already stored in the first group", () => {
    expect(ask(start, 1, 64).estimate).toEqual(gbp(3));
    expect(ask(start, 10, 32).estimate).toEqual(gbp(40));
  });

  it("approves later groups up to the cap, and asks with a new estimate beyond it", () => {
    const one = agree(start, ask(start, 20, 64));
    const two = approved(one, 25, 64);
    expect(approved(two, 13, 32)).toBeDefined(); // 58p: exactly the cap
    const offer = ask(two, 14, 32);
    expect(offer).toEqual({ price: gbp(14), paid: gbp(45), estimate: gbp(59), cap: gbp(59) });
    expect(approved(agree(two, offer), 0, 1)).toBeDefined();
  });

  it("raises the estimate for groups still to come when it asks again", () => {
    const one = agree(start, ask(start, 20, 64));
    // 20 paid, 40 now, and 32 more records at 40p per 64.
    expect(ask(one, 40, 64)).toEqual({ price: gbp(40), paid: gbp(20), estimate: gbp(80), cap: gbp(85) });
  });
});

describe("after something goes wrong", () => {
  const start = newSpending(albumOf(160));
  const two = approved(agree(start, ask(start, 20, 64)), 20, 64);

  it("doesn't count a failed payment, and asks before paying anything more", () => {
    const failed = paymentFailed(two);
    expect(ask(failed, 21, 64)).toMatchObject({ paid: gbp(20), price: gbp(21) });
  });

  it("takes a failed payment off only once", () => {
    expect(ask(paymentFailed(paymentFailed(two)), 1, 1).paid).toEqual(gbp(20));
  });

  it("asks again after an interruption, still counting what was paid", () => {
    expect(ask(askAgain(two), 1, 32).paid).toEqual(gbp(40));
  });

  it("asks again if the gateway changes currency", () => {
    const offer = decide(two, { currency: "USD", minorUnits: 1 }, 32);
    expect(offer).toMatchObject({ action: "ask", offer: { paid: { currency: "USD", minorUnits: 0 } } });
  });
});
