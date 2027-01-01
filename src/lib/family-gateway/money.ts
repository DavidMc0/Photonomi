/** Amounts a Family Gateway shows its members: whole pence or cents, never floats. */
export type Currency = "GBP" | "USD";

export interface Money {
  readonly currency: Currency;
  /** Pence or cents. */
  readonly minorUnits: number;
}

const SYMBOL: Record<Currency, string> = { GBP: "£", USD: "$" };

/** "£2.00", "£0.02". */
export function formatMoney({ currency, minorUnits }: Money): string {
  const whole = Math.floor(minorUnits / 100).toLocaleString("en-GB");
  return `${SYMBOL[currency]}${whole}.${String(minorUnits % 100).padStart(2, "0")}`;
}
