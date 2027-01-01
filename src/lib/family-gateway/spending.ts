/**
 * How much of an album's cost a member has agreed to.
 *
 * In single mode the SDK pays for up to 64 records at a time, and only gets a price for the
 * next group once the last is paid. So the total is an estimate, agreed with a cap: later
 * groups are paid for without asking while the running total stays within it.
 */
import { estimateChunks } from "../album";
import type { Money } from "./money";
import { isRecord, parseMoney } from "./protocol";

/** The SDK's largest group of records in one single-mode payment. */
export const RECORDS_PER_PAYMENT = 64;
/** Room in the cap above the estimate for groups not yet priced. Prices vary between storage nodes. */
export const MARGIN_PERCENT = 25;

export interface Spending {
  /** Records the whole album is expected to need. */
  readonly records: number;
  /** Groups approved so far. */
  readonly groups: number;
  /** Everything approved so far, less payments known to have failed. Null until something is approved. */
  readonly spent: Money | null;
  /** The latest group's share of `spent`. */
  readonly latest: number;
  /** The most the member has agreed to in total. Null means ask before paying anything. */
  readonly cap: number | null;
}

/** What to put to the member. */
export interface Offer {
  /** The next payment. */
  readonly price: Money;
  /** Already paid towards this album. */
  readonly paid: Money;
  /** Expected total for the album, including `paid`. */
  readonly estimate: Money;
  /** The most the total can reach before asking again. */
  readonly cap: Money;
}

export type Decision = { readonly action: "pay"; readonly spending: Spending } | { readonly action: "ask"; readonly offer: Offer };

export const newSpending = (albumBytes: number): Spending => ({ records: estimateChunks(albumBytes), groups: 0, spent: null, latest: 0, cap: null });

/** Spending saved with an unfinished album, or null if it's damaged. What was agreed lasts only until the page closes, so there's no cap. */
export function parseSpending(value: unknown): Spending | null {
  if (!isRecord(value)) return null;
  const { records, groups, latest } = value;
  const spent = value.spent === null ? null : parseMoney(value.spent);
  if (!isCount(records) || !isCount(groups) || !isCount(latest) || (spent === null && (value.spent !== null || latest > 0)) || latest > (spent?.minorUnits ?? 0)) return null;
  return { records, groups, spent, latest, cap: null };
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Every part of the album has been paid for once, so a further payment is more than it should have needed. */
export const isPaidInFull = ({ records, groups, spent }: Spending): boolean => Boolean(spent?.minorUnits) && groups * RECORDS_PER_PAYMENT >= records;

/** Whether the next group, at this price for this many quotes, can be paid for without asking. */
export function decide(spending: Spending, price: Money, quotes: number): Decision {
  // A change of display currency makes the old total and cap meaningless, so start them again.
  const comparable = spending.spent === null || spending.spent.currency === price.currency;
  const paid = comparable ? (spending.spent?.minorUnits ?? 0) : 0;
  const total = paid + price.minorUnits;
  if (comparable && spending.cap !== null && total <= spending.cap) {
    return { action: "pay", spending: approve(spending, price, total, spending.cap) };
  }
  const laterRecords = Math.max(0, spending.records - RECORDS_PER_PAYMENT * (spending.groups + 1));
  const later = Math.ceil((price.minorUnits * laterRecords) / Math.max(1, quotes));
  const money = (minorUnits: number): Money => ({ currency: price.currency, minorUnits });
  return {
    action: "ask",
    offer: { price, paid: money(paid), estimate: money(total + later), cap: money(total + Math.ceil((later * (100 + MARGIN_PERCENT)) / 100)) },
  };
}

/** The member accepted an offer, which covers its payment and sets the cap for the rest. */
export const agree = (spending: Spending, { price, paid, cap }: Offer): Spending => approve(spending, price, paid.minorUnits + price.minorUnits, cap.minorUnits);

/** The latest payment definitely wasn't made. Take it off the total, and ask before the next one. */
export const paymentFailed = (spending: Spending): Spending => ({
  ...spending,
  groups: Math.max(0, spending.groups - (spending.latest > 0 ? 1 : 0)),
  spent: spending.spent && { ...spending.spent, minorUnits: spending.spent.minorUnits - spending.latest },
  latest: 0,
  cap: null,
});

/** Keep the total, but ask before paying anything more. */
export const askAgain = (spending: Spending): Spending => ({ ...spending, cap: null });

const approve = (spending: Spending, price: Money, total: number, cap: number): Spending => ({
  records: spending.records,
  groups: spending.groups + 1,
  spent: { currency: price.currency, minorUnits: total },
  latest: price.minorUnits,
  cap,
});
