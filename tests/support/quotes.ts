import type { PaymentNetwork, VerifiedStorageQuote } from "@withautonomi/ant-browser-sdk";

export const NETWORK: PaymentNetwork = {
  chainId: 42161,
  paymentTokenAddress: `0x${"1".repeat(40)}`,
  paymentVaultAddress: `0x${"2".repeat(40)}`,
};

/**
 * Made-up quotes in the SDK's shape. `from` keeps the hashes of separate groups apart, and
 * `data` names what's being stored: reuse it with another `from` for fresh quotes for the same data.
 */
export function quotes(count: number, from = 1, data = from): VerifiedStorageQuote[] {
  return Array.from({ length: count }, (_, i) => ({
    quote: { price: "100", timestamp_secs: 1_800_000_000, content: (data + i).toString(16).padStart(64, "c") },
    quoteHash: (from + i).toString(16).padStart(64, "0"),
    rewardsAddress: `0x${"3".repeat(40)}`,
    amount: "300",
  }));
}
