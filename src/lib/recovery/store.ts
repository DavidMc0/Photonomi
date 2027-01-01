/**
 * Keeps unfinished albums in IndexedDB. The encrypted file and the progress are stored apart,
 * so saving a checkpoint doesn't write the whole album again.
 */
import { parseAlbumCopy, parseProgress, type SavedUpload, type UploadProgress } from "./record";

const DATABASE = "photonomi.unfinished";
const ALBUMS = "albums";
const PROGRESS = "progress";

/** Each call resolves once the browser has the change safely stored, and rejects if it couldn't be. */
export const recoveryStore = {
  add: ({ album, progress }: SavedUpload): Promise<void> =>
    write((albums, progresses) => {
      albums.put(album, album.id);
      progresses.put(progress, album.id);
    }),

  saveProgress: (id: string, progress: UploadProgress): Promise<void> => write((_, progresses) => void progresses.put(progress, id)),

  remove: (id: string): Promise<void> =>
    write((albums, progresses) => {
      albums.delete(id);
      progresses.delete(id);
    }),

  /** Every album that can still be finished, oldest first. */
  async list(): Promise<SavedUpload[]> {
    const found = await transact("readonly", async (albums, progresses) => {
      const requests = [albums.getAll(), progresses.getAll(), progresses.getAllKeys()] as const;
      const [copies, progress, ids] = await Promise.all(requests.map((r) => result<unknown[]>(r)));
      const byId = new Map(ids?.map((id, i) => [id, progress?.[i]]));
      return (copies ?? []).map(parseAlbumCopy).map((album) => ({ album, progress: album && parseProgress(byId.get(album.id)) }));
    });
    return found.flatMap(({ album, progress }) => (album && progress ? [{ album, progress }] : [])).sort((a, b) => a.album.started.localeCompare(b.album.started));
  },
};

type Work<T> = (albums: IDBObjectStore, progress: IDBObjectStore) => T;

const write = (work: Work<void>): Promise<void> => transact("readwrite", async (albums, progress) => work(albums, progress));

async function transact<T>(mode: IDBTransactionMode, work: Work<Promise<T>>): Promise<T> {
  const database = await open();
  try {
    const transaction = database.transaction([ALBUMS, PROGRESS], mode, { durability: "strict" });
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () => reject(transaction.error ?? new Error("The browser stopped saving the album"));
    });
    const [value] = await Promise.all([work(transaction.objectStore(ALBUMS), transaction.objectStore(PROGRESS)), done]);
    return value;
  } finally {
    database.close();
  }
}

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(ALBUMS);
    request.result.createObjectStore(PROGRESS);
  };
  return result(request);
}

const result = <T>(request: IDBRequest): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The browser's storage isn't available"));
  });
