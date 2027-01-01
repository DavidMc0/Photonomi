/** Free space in this browser's storage, or null where it won't say. */
export async function freeSpace(): Promise<number | null> {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return quota === undefined || usage === undefined ? null : Math.max(0, quota - usage);
  } catch {
    return null;
  }
}

/** The SDK makes its own working copy of the album while storing it, so this needs room for that. */
export const isLowOnSpace = (free: number | null, albumBytes: number): boolean => free !== null && free < albumBytes * 1.1;
