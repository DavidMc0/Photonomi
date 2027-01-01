/**
 * A small in-memory IndexedDB: just what Photonomi uses. Its contents outlast a page "reload" in
 * tests because the test holds it, not the page. Values are copied in and out like the real one,
 * except Blobs, which jsdom can't clone and which never change anyway.
 */
type Row = Map<IDBValidKey, unknown>;

export class FakeIndexedDb {
  readonly stores = new Map<string, Row>();
  /** Refuse writes, as when the device is full. */
  full = false;

  readonly open = (): object => {
    const isNew = this.stores.size === 0;
    const database = {
      createObjectStore: (name: string) => void this.stores.set(name, new Map()),
      transaction: (names: string[], mode: IDBTransactionMode) => this.#transaction(names, mode),
      close: () => undefined,
    };
    const request: Handlers & { result: object } = { result: database };
    queueMicrotask(() => {
      if (isNew) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  };

  #transaction(names: string[], mode: IDBTransactionMode): object {
    const transaction: Handlers & { error: Error | null; objectStore: (name: string) => object } = {
      error: null,
      objectStore: (name) => {
        const rows = this.stores.get(name);
        if (!rows || !names.includes(name)) throw new Error(`No store called ${name}`);
        const read = (values: () => unknown[]) => {
          const request: Handlers & { result?: unknown[] } = {};
          queueMicrotask(() => {
            request.result = values();
            request.onsuccess?.();
          });
          return request;
        };
        const change = (work: () => void) => {
          if (mode !== "readwrite") throw new Error("Read-only transaction");
          if (!this.full) work();
        };
        return {
          put: (value: unknown, key: IDBValidKey) => change(() => rows.set(key, copy(value))),
          delete: (key: IDBValidKey) => change(() => rows.delete(key)),
          getAll: () => read(() => [...rows.values()].map(copy)),
          getAllKeys: () => read(() => [...rows.keys()]),
        };
      },
    };
    setTimeout(() => {
      if (this.full && mode === "readwrite") {
        transaction.error = new DOMException("The device is full", "QuotaExceededError");
        transaction.onabort?.();
      } else transaction.oncomplete?.();
    });
    return transaction;
  }
}

interface Handlers {
  onsuccess?: () => void;
  onupgradeneeded?: () => void;
  oncomplete?: () => void;
  onabort?: () => void;
}

function copy(value: unknown): unknown {
  if (typeof value !== "object" || value === null || value instanceof Blob) return value;
  if (value instanceof Uint8Array) return new Uint8Array(value);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]));
}
