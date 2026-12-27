/**
 * The database as the screens reused inside the Android app see it. The phone's
 * database is the only copy: this gives the web adapter's own logic a `db` that
 * calls Kotlin, so tag deletion, archiving and the rest are not written twice.
 */
import { IndexedDBAdapter } from './idb-adapter.js';

const KEY_PATHS = { settings: 'key' };

export function bridgeDatabase(bridge) {
  const keyOf = (store, value, key) => key ?? value[KEY_PATHS[store] || 'id'];
  const parse = text => (text ? JSON.parse(text) : undefined);

  const commit = writes => {
    if (writes.length && !bridge.write(JSON.stringify(writes))) throw new Error('The phone could not save that change.');
  };

  /** Reads see the writes made earlier in the same transaction. */
  const reader = writes => ({
    getAll(store) {
      let rows = JSON.parse(bridge.getAll(store)).map(r => [r.id, r.data]);
      const map = new Map(rows);
      for (const w of writes) {
        if (w.collection !== store) continue;
        if (w.clear) map.clear();
        else if (w.data === null) map.delete(w.id);
        else map.set(w.id, w.data);
      }
      return [...map.values()].map(v => structuredClone(v));
    },
    get(store, id) {
      for (let i = writes.length - 1; i >= 0; i--) {
        const w = writes[i];
        if (w.collection !== store) continue;
        if (w.clear) return undefined;
        if (w.id === id) return w.data === null ? undefined : structuredClone(w.data);
      }
      return parse(bridge.get(store, id));
    }
  });

  const put = (writes, store, value, key) => writes.push({ collection: store, id: keyOf(store, value, key), data: structuredClone(value) });

  return {
    async getAll(store) { return reader([]).getAll(store); },
    async get(store, id) { return reader([]).get(store, id); },
    async getAllFromIndex(store, index, value) { return reader([]).getAll(store).filter(r => r[index] === value); },
    async put(store, value, key) {
      const writes = [];
      put(writes, store, value, key);
      commit(writes);
    },
    async delete(store, id) { commit([{ collection: store, id, data: null }]); },
    transaction() {
      const writes = [];
      const read = reader(writes);
      let done = null;
      return {
        objectStore: store => ({
          async getAll() { return read.getAll(store); },
          async get(id) { return read.get(store, id); },
          async put(value, key) { put(writes, store, value, key); },
          async delete(id) { writes.push({ collection: store, id, data: null }); },
          async clear() { writes.push({ collection: store, clear: true }); }
        }),
        // Everything written is saved together, when the caller waits for the end
        get done() {
          done = done || Promise.resolve().then(() => commit(writes));
          return done;
        }
      };
    }
  };
}

export class AndroidAdapter extends IndexedDBAdapter {
  async _initDB() {
    return bridgeDatabase(window.CronoAndroid);
  }
}

/** True inside the Android app. */
export const insideAndroid = () => typeof window !== 'undefined' && Boolean(window.CronoAndroid);
