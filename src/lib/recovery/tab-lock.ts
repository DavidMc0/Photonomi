/** Keeps two tabs from finishing, and paying for, the same album at once. */

/** Resolves to a function that lets go, or null if another tab has it. Where the browser has no locks, always succeeds. */
export function holdAlbum(id: string): Promise<(() => void) | null> {
  const locks: LockManager | undefined = navigator.locks;
  if (!locks) return Promise.resolve(() => undefined);
  return new Promise((resolve, reject) => {
    locks
      .request(`photonomi.unfinished.${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(null);
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
