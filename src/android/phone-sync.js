/**
 * The web's sync logic over the phone's database. Kotlin supplies four functions:
 * load() -> { version, rows }, save(changes, version) -> saved, push and pull.
 * A save is refused if anything else wrote since the load, and is then redone.
 */
import { CloudSync, COLLECTIONS, LOCAL_SETTINGS, keyOf, emptySyncState } from '../data/cloud-sync.js';

const SETTINGS_ID = 'user_settings';

export function phoneStore(host) {
  return {
    async transact(fn) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { version, rows } = JSON.parse(host.load());
        const records = {};
        let settings = null;
        let state = emptySyncState();
        // Kept as text: `fn` changes the state object in place
        let saved = '';
        for (const { collection, id, data } of rows) {
          if (collection === 'settings' && id === SETTINGS_ID) {
            settings = data;
            for (const [group, value] of Object.entries(data)) {
              if (!LOCAL_SETTINGS.includes(group)) records[keyOf('settings', group)] = { collection: 'settings', id: group, data: { value } };
            }
          } else if (collection === 'sync_state') {
            state = data;
            saved = JSON.stringify(data);
          } else if (COLLECTIONS.includes(collection)) {
            records[keyOf(collection, id)] = { collection, id, data };
          }
        }

        const { puts = [], deletes = [], state: nextState, result } = fn({ records, state });

        const changes = [];
        let settingsChanged = false;
        for (const { collection, id, data } of puts) {
          if (collection !== 'settings') {
            changes.push({ collection, id, data });
            continue;
          }
          settings = settings || { key: SETTINGS_ID };
          settings[id] = data.value;
          settingsChanged = true;
        }
        if (settingsChanged) changes.push({ collection: 'settings', id: SETTINGS_ID, data: settings });
        for (const { collection, id } of deletes) {
          if (collection !== 'settings') changes.push({ collection, id, data: null });
        }
        // Writing back an unchanged state would refresh every screen for nothing
        if (nextState && JSON.stringify(nextState) !== saved) {
          changes.push({ collection: 'sync_state', id: 'state', data: nextState });
        }
        if (changes.length === 0 || host.save(JSON.stringify(changes), version)) return result;
      }
      throw new Error('The database kept changing while syncing.');
    }
  };
}

export function phoneSync(host) {
  const remote = {
    push: async changes => JSON.parse(await host.push(JSON.stringify(changes))),
    pull: async (after, limit) => JSON.parse(await host.pull(after, limit))
  };
  return new CloudSync({ local: phoneStore(host), remote });
}
