/**
 * What's kept in this browser so an album can be finished after the page closes.
 *
 * The encrypted file itself has to be kept: encryption uses new random values each time, so
 * encrypting the same photos again would make a different album that needs paying for again.
 * The album key is kept beside it, so this is as sensitive as the saved album links.
 */
import type { PaymentPlan } from "../album";
import { parseGatewayAddress } from "../family-gateway/connection";
import { isPaymentId, isRecord } from "../family-gateway/protocol";
import { parseSpending, type Spending } from "../family-gateway/spending";

/** An encrypted album waiting to be stored. Never changes once saved. */
export interface AlbumCopy {
  readonly id: string;
  readonly file: Blob;
  readonly key: Uint8Array<ArrayBuffer>;
  readonly title: string;
  readonly credit: string;
  readonly photos: number;
  readonly paymentMode: PaymentPlan["mode"];
  /** The Family Gateway connected when the album was started, or null for "Own wallet" only. */
  readonly gateway: string | null;
  /** ISO date. */
  readonly started: string;
}

/**
 * How the latest payment stands.
 *
 * - none: nobody has agreed to the latest price, so nothing was sent for it.
 * - asked: agreed to, so it may have been made. Always look it up; never pay again.
 * - confirmed: made.
 */
export type PaymentStage = "none" | "asked" | "confirmed";

export type Payer = "family" | "wallet";

/** A payment the gateway had no record of when asked. It's looked for again before paying another. */
export interface MissingPayment {
  readonly paymentId: string;
  /** Finishes the album if the payment turns up after all. */
  readonly checkpoint: string;
  readonly spending: Spending;
}

export interface UploadProgress {
  /** The SDK's latest checkpoint. */
  readonly checkpoint: string | null;
  /**
   * The checkpoint from before the latest prices. Carrying on from here gets new prices, and
   * keeps everything already paid for.
   */
  readonly beforePrices: string | null;
  readonly payment: PaymentStage;
  /** Who has paid towards this album, or may have. Fixed from then on. */
  readonly payer: Payer | null;
  readonly walletPaid: boolean;
  readonly spending: Spending;
  readonly missing: MissingPayment | null;
}

export interface SavedUpload {
  readonly album: AlbumCopy;
  readonly progress: UploadProgress;
}

export const newProgress = (spending: Spending): UploadProgress => ({
  checkpoint: null,
  beforePrices: null,
  payment: "none",
  payer: null,
  walletPaid: false,
  spending,
  missing: null,
});

/** Money has been spent on this album, or may have been, so its copy is worth keeping. */
export const mayHavePaid = ({ payment, walletPaid, spending, missing }: UploadProgress): boolean =>
  payment !== "none" || walletPaid || Boolean(spending.spent?.minorUnits) || missing !== null;

const MODES: readonly PaymentPlan["mode"][] = ["single", "merkle"];
const STAGES: readonly PaymentStage[] = ["none", "asked", "confirmed"];
const PAYERS: readonly Payer[] = ["family", "wallet"];
const KEY_BYTES = 32;

const isText = (v: unknown): v is string => typeof v === "string";
const isCheckpoint = (v: unknown): v is string | null => v === null || (isText(v) && v !== "");

/** Null if it's damaged, or from a version that kept something else. */
export function parseAlbumCopy(value: unknown): AlbumCopy | null {
  if (!isRecord(value)) return null;
  const { id, file, key, title, credit, photos, gateway, started } = value;
  const paymentMode = MODES.find((m) => m === value.paymentMode);
  if (!isText(id) || !id || !(file instanceof Blob) || file.size === 0 || !isText(title) || !isText(credit) || !isText(started) || !paymentMode) return null;
  if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) return null;
  if (typeof photos !== "number" || !Number.isSafeInteger(photos) || photos < 0) return null;
  if (gateway !== null && (!isText(gateway) || parseGatewayAddress(gateway) !== gateway)) return null;
  return { id, file, key: new Uint8Array(key), title, credit, photos, paymentMode, gateway, started };
}

export function parseProgress(value: unknown): UploadProgress | null {
  if (!isRecord(value)) return null;
  const { checkpoint, beforePrices, walletPaid } = value;
  const payment = STAGES.find((s) => s === value.payment);
  const payer = value.payer === null ? null : PAYERS.find((p) => p === value.payer);
  const spending = parseSpending(value.spending);
  const missing = value.missing === null ? null : parseMissing(value.missing);
  if (!isCheckpoint(checkpoint) || !isCheckpoint(beforePrices) || !payment || payer === undefined || typeof walletPaid !== "boolean" || !spending || missing === undefined) return null;
  // A payment with no checkpoint to find it by, or nobody to have made it, can't be right.
  if (payment !== "none" && (checkpoint === null || payer === null)) return null;
  return { checkpoint, beforePrices, payment, payer, walletPaid, spending, missing };
}

function parseMissing(value: unknown): MissingPayment | undefined {
  if (!isRecord(value)) return undefined;
  const { paymentId, checkpoint } = value;
  const spending = parseSpending(value.spending);
  return isPaymentId(paymentId) && isText(checkpoint) && checkpoint && spending ? { paymentId, checkpoint, spending } : undefined;
}
