// Implements the subset of IndexedDB used by the outbox, including independent
// store locks, structured clones and rollback when a transaction aborts.
export class OfflineIdb {
  full = false;
  blocked = false;
  beforeCommit?: () => void;
  private stores = new Map<string, { rows: Map<string, unknown>; tail: Promise<void> }>();

  get factory() {
    return {
      open: () => {
        const request = new RequestMock();
        queueMicrotask(() => {
          if (this.blocked) {
            request.onblocked?.();
            return;
          }
          request.result = {
            createObjectStore: (name: string) => {
              this.stores.set(name, { rows: new Map(), tail: Promise.resolve() });
              return { createIndex() {} };
            },
            close() {},
            transaction: (name: string, mode: string) => this.transaction(name, mode),
          };
          if (!this.stores.size) request.onupgradeneeded?.();
          request.onsuccess?.();
        });
        return request;
      },
    } as unknown as IDBFactory;
  }

  private transaction(name: string, mode: string) {
    const store = this.stores.get(name)!;
    const previous = store.tail;
    let release!: () => void;
    store.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    let rows: Map<string, unknown>;
    let pending = 0;
    let finished = false;
    const ready = previous.then(() => {
      rows = new Map(store.rows);
    });
    const tx = {
      error: null as DOMException | null,
      oncomplete: undefined as (() => void) | undefined,
      onabort: undefined as (() => void) | undefined,
      abort: () => {
        if (finished) return;
        finished = true;
        release();
        tx.onabort?.();
      },
      objectStore: () => {
        const entriesFor = (owner: string) =>
          [...rows.values()].filter((value) => (value as { owner: string }).owner === owner);
        return {
          index: () => ({
            getAll: (owner: string) => enqueue(() => entriesFor(owner)),
            count: (owner: string) => enqueue(() => entriesFor(owner).length),
          }),
          count: () => enqueue(() => rows.size),
          get: (key: IDBValidKey) => enqueue(() => rows.get(JSON.stringify(key))),
          put: (value: { owner: string; id: string }, key?: IDBValidKey) =>
            enqueue(() => {
              if (this.full) throw new DOMException('Full', 'QuotaExceededError');
              rows.set(JSON.stringify(key ?? [value.owner, value.id]), structuredClone(value));
            }),
          delete: (key: IDBValidKey) => enqueue(() => rows.delete(JSON.stringify(key))),
        };
      },
    };
    const complete = () => {
      if (pending || finished) return;
      finished = true;
      if (mode === 'readwrite') {
        this.beforeCommit?.();
        store.rows = rows;
      }
      release();
      tx.oncomplete?.();
    };
    const enqueue = (operation: () => unknown) => {
      pending++;
      const request = new RequestMock();
      void ready.then(() =>
        setImmediate(() => {
          if (finished) return;
          try {
            request.result = structuredClone(operation());
            request.onsuccess?.();
          } catch (error) {
            tx.error = error as DOMException;
            request.error = tx.error;
            request.onerror?.();
            tx.abort();
          } finally {
            pending--;
            // A task boundary allows async handlers to enqueue their next operation.
            setImmediate(complete);
          }
        }),
      );
      return request;
    };
    void ready.then(() => setImmediate(complete));
    return tx;
  }
}

class RequestMock {
  result: unknown;
  error: DOMException | null = null;
  onsuccess?: () => void;
  onerror?: () => void;
  onblocked?: () => void;
  onupgradeneeded?: () => void;
}
