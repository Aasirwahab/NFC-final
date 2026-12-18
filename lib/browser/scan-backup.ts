import { shrinkToJpeg } from './image';

export const SCAN_TTL = 24 * 60 * 60 * 1000;
export type Backup = { image: Blob; expires: number; profile: boolean };
const store = 'failed';
export function available(row: Backup | undefined, now = Date.now()) {
  return row && row.expires > now && row.expires <= now + SCAN_TTL ? row : null;
}
// Local only. Purge expired entries on each access, including opening a lead.
async function transaction<T>(
  work: (table: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('insignar-scan-recovery', 1);
    open.onupgradeneeded = () =>
      open.result.createObjectStore(store).createIndex('expires', 'expires');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const table = tx.objectStore(store);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
      const old = table.index('expires').openCursor(IDBKeyRange.upperBound(Date.now()));
      old.onsuccess = () => {
        const c = old.result;
        if (c) {
          c.delete();
          c.continue();
        } else
          work(table, (v) => {
            result = v;
          });
      };
    });
  } finally {
    db.close();
  }
}
export function restoreScan(id: string) {
  return transaction<Backup | null>((s, done) => {
    const q = s.get(id);
    q.onsuccess = () => done(available(q.result));
  });
}
export async function keepScan(id: string, file: File, profile: boolean) {
  const image = await shrinkToJpeg(file, 1600);
  if ((window as { insignarClosing?: boolean }).insignarClosing) throw Error('closing');
  const row = { image, profile, expires: Date.now() + SCAN_TTL };
  return transaction<Backup>((s, done) => {
    s.put(row, id);
    done(row);
  });
}
export function forgetScan(id?: string) {
  return transaction<void>((s, done) => {
    if (id === undefined) s.clear();
    else s.delete(id);
    done();
  });
}
