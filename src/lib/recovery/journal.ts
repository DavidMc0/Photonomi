/**
 * One album being uploaded, and where it has got to. Each change is saved in order, and the
 * promise it returns settles once the change is safely stored.
 *
 * The SDK saves a checkpoint (a) after everything paid for so far is settled, (b) once it has
 * prices for the next group, and (c) just before it asks for payment. It makes (c) before the
 * member has seen the price, and its own recovery then treats the payment as one that may have
 * been made. So (a) is kept as well, as `beforePrices`, and is where an upload carries on from
 * while the member hasn't agreed to anything. If the SDK ever changed that order, the worst
 * outcome is a lookup that finds nothing or a refusal by the gateway, not a second payment.
 */
import { mayHavePaid, type AlbumCopy, type UploadProgress } from "./record";
import { recoveryStore } from "./store";

export class UploadJournal {
  #progress: UploadProgress;
  /** This attempt's latest checkpoints, starting with the one it carried on from. */
  #recent: (string | null)[] = [null];
  #writes: Promise<void> = Promise.resolve();

  constructor(
    readonly album: AlbumCopy,
    progress: UploadProgress,
    /** False if the browser couldn't keep a copy, so this only lasts until the page closes. */
    private readonly saved: boolean,
  ) {
    this.#progress = progress;
  }

  get progress(): UploadProgress {
    return this.#progress;
  }

  get mayHavePaid(): boolean {
    return mayHavePaid(this.#progress);
  }

  /** The checkpoint to carry on from, or null to start from the beginning. Call before each attempt. */
  begin(): string | null {
    const { payment, checkpoint, beforePrices } = this.#progress;
    const from = payment === "none" ? beforePrices : checkpoint;
    this.#recent = [from];
    return from;
  }

  checkpoint(checkpoint: string): Promise<void> {
    this.#recent = [...this.#recent, checkpoint].slice(-3);
    return this.update({ checkpoint });
  }

  /** The SDK is asking for a payment that nobody has agreed to yet. */
  priced(): Promise<void> {
    return this.update({ payment: "none", beforePrices: this.#recent.at(-3) ?? this.#recent[0] ?? null });
  }

  update(change: Partial<UploadProgress>): Promise<void> {
    this.#progress = { ...this.#progress, ...change };
    const progress = this.#progress;
    return this.#write(() => recoveryStore.saveProgress(this.album.id, progress));
  }

  /** Delete the copy, once the album link is saved or there's nothing to lose. */
  remove(): Promise<void> {
    return this.#write(() => recoveryStore.remove(this.album.id));
  }

  #write(work: () => Promise<void>): Promise<void> {
    if (!this.saved) return Promise.resolve();
    const written = this.#writes.then(work);
    this.#writes = written.catch(() => undefined);
    return written;
  }
}
