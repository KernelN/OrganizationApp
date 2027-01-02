/**
 * Keeps the local database and the cloud the same.
 *
 * The local database stays the source of truth for the app. This compares it with
 * what was last synced (the "shadow"), queues the differences, sends them and
 * brings in what other devices changed. The queue is saved with the data, so
 * changes made offline survive closing the app.
 *
 * `local.transact(fn)` reads every synced record plus the sync state in one
 * transaction, calls `fn` (which must not await) and writes its result.
 * `remote` has `push(changes)` and `pull(afterSeq, limit)`.
 */
import { routineBase, DERIVED_FIELDS } from '../engine/routine-state.js';
import { reconcile } from './sync-reconcile.js';
import { DEFAULT_MEAL_SLOTS } from './idb-adapter.js';

export const COLLECTIONS = ['tasks', 'tags', 'dependencies', 'time_logs', 'work_sessions', 'day_events', 'meal_slots', 'occurrences', 'settings'];
/** Settings that belong to one device. */
export const LOCAL_SETTINGS = ['key', 'vercel_sync', 'schema_version'];
const PAGE = 500;
const BATCH = 200;

export const emptySyncState = () => ({ userId: null, cursor: 0, shadow: {}, outbox: {} });

export const keyOf = (collection, id) => `${collection}/${id}`;

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** What counts as an edit. A routine's counters are left out: they follow from its history. */
export function fingerprint(collection, data) {
  if (collection === 'tasks' && data.recurrence?.base) {
    const recurrence = { ...data.recurrence };
    for (const field of DERIVED_FIELDS) delete recurrence[field];
    const { accumulated_count, updated_at, ...task } = data;
    return stable({ ...task, recurrence });
  }
  return stable(data);
}

/** A meal every new install starts with, never edited. */
const isStartingMeal = ({ collection, data }) => collection === 'meal_slots' &&
  DEFAULT_MEAL_SLOTS.some(meal => stable(meal) === stable(data));

/** Queues every local change since the last look. Changes `snapshot` and returns the writes. */
function capture(snapshot, now) {
  const { records, state } = snapshot;
  const puts = [];

  for (const [key, record] of Object.entries(records)) {
    let { data } = record;
    // A routine seen for the first time, or with its repeat rule edited, starts counting from here
    if (record.collection === 'tasks' && data.recurrence && !data.recurrence.base) {
      data = { ...data, recurrence: { ...data.recurrence, base: routineBase(data, now) } };
      record.data = data;
      puts.push(record);
    }
    const print = fingerprint(record.collection, data);
    if (state.shadow[key] === print) continue;
    state.shadow[key] = print;
    state.outbox[key] = { collection: record.collection, id: record.id, data, deleted: false, edited_at: now };
  }

  for (const key of Object.keys(state.shadow)) {
    if (records[key]) continue;
    const slash = key.indexOf('/');
    delete state.shadow[key];
    state.outbox[key] = { collection: key.slice(0, slash), id: key.slice(slash + 1), data: null, deleted: true, edited_at: now };
  }
  return puts;
}

/** Takes the server's version of some rows, keeping anything edited here and not yet sent. */
function applyRows(snapshot, rows, now) {
  const puts = capture(snapshot, now);
  const deletes = [];
  const { records, state } = snapshot;

  for (const row of rows) {
    const key = keyOf(row.collection, row.id);
    if (state.outbox[key]) continue;
    if (row.deleted) {
      delete state.shadow[key];
      if (records[key]) {
        delete records[key];
        deletes.push({ collection: row.collection, id: row.id });
      }
    } else {
      const print = fingerprint(row.collection, row.data);
      if (state.shadow[key] === print) continue;
      state.shadow[key] = print;
      records[key] = { collection: row.collection, id: row.id, data: row.data };
      puts.push(records[key]);
    }
  }
  return { puts, deletes };
}

function settle(snapshot, now) {
  const data = {};
  for (const name of COLLECTIONS) data[name] = [];
  const settingsObj = {};
  for (const record of Object.values(snapshot.records)) {
    if (record.collection === 'settings') settingsObj[record.id] = record.data?.value;
    data[record.collection].push(record.data);
  }
  data.settingsObj = settingsObj;

  const puts = [];
  const deletes = [];
  for (const change of reconcile(data, now)) {
    const key = keyOf(change.collection, change.id);
    if (change.data === null) {
      delete snapshot.records[key];
      deletes.push(change);
    } else {
      snapshot.records[key] = change;
      puts.push(change);
    }
  }
  // Repairs that change what a record says are edits to send; recalculated counters are not
  return { puts: [...puts, ...capture(snapshot, now)], deletes };
}

export class CloudSync {
  constructor({ local, remote, clock = () => new Date().toISOString() }) {
    this.local = local;
    this.remote = remote;
    this.clock = clock;
    this._running = null;
    this._gen = 0;
  }

  /** Notes local changes in the queue. Cheap; call it after every save so edit times are right. */
  capture() {
    return this.local.transact(snapshot => {
      if (!snapshot.state.userId) return {};
      return { puts: capture(snapshot, this.clock()), state: snapshot.state };
    });
  }

  async pending() {
    return this.local.transact(snapshot => ({ result: Object.keys(snapshot.state.outbox).length }));
  }

  /** How this device and the account compare, before they are connected. */
  async preview(userId) {
    const rows = await this._pullAll(0);
    const local = await this.local.transact(snapshot => ({ result: { linked: snapshot.state.userId === userId, records: Object.values(snapshot.records) } }));
    return {
      linked: local.linked,
      cloudTasks: rows.filter(r => r.collection === 'tasks' && !r.deleted).length,
      localTasks: local.records.filter(r => r.collection === 'tasks').length
    };
  }

  /**
   * Connects this device to an account.
   * @param {'merge'|'replace'} mode - `merge` keeps what only this device has and
   *   uploads it; `replace` makes this device match the cloud. Either way, where
   *   both have the same record the cloud's version is taken, so a new install
   *   can't overwrite real data with its starting meals and settings.
   */
  async link(userId, mode = 'merge') {
    this._gen++;
    if (this._running) await this._running.catch(() => {});
    const rows = await this._pullAll(0);
    await this.local.transact(snapshot => {
      const state = { ...emptySyncState(), userId };
      const inCloud = new Map(rows.map(r => [keyOf(r.collection, r.id), r]));
      const deletes = [];
      for (const [key, record] of Object.entries(snapshot.records)) {
        const row = inCloud.get(key);
        // An account with data that lacks a starting meal had it removed: don't bring it back
        const gone = row
          ? row.deleted
          : (mode === 'replace' && record.collection !== 'settings') || (rows.length > 0 && isStartingMeal(record));
        if (gone) {
          delete snapshot.records[key];
          deletes.push(record);
        }
      }
      const puts = [];
      for (const row of rows) {
        if (row.deleted) continue;
        const key = keyOf(row.collection, row.id);
        snapshot.records[key] = { collection: row.collection, id: row.id, data: row.data };
        state.shadow[key] = fingerprint(row.collection, row.data);
        puts.push(snapshot.records[key]);
        state.cursor = Math.max(state.cursor, row.seq);
      }
      for (const row of rows) state.cursor = Math.max(state.cursor, row.seq);
      snapshot.state = state;
      puts.push(...capture(snapshot, this.clock()));
      return { puts, deletes, state };
    });
    return this.sync();
  }

  async unlink() {
    this._gen++;
    if (this._running) await this._running.catch(() => {});
    return this.local.transact(() => ({ state: emptySyncState() }));
  }

  /** Sends the queue and brings in changes. Calls made while one is running share it. */
  sync() {
    if (!this._running) {
      const gen = this._gen;
      this._running = this._sync(gen).finally(() => { this._running = null; });
    }
    return this._running;
  }

  async _sync(gen) {
    let changed = 0;
    const apply = rows => this.local.transact(snapshot => {
      const { puts, deletes } = applyRows(snapshot, rows, this.clock());
      return { puts, deletes, state: snapshot.state, result: puts.length + deletes.length };
    });

    // 1. Send the queue. What comes back is the winning version of each record sent.
    await this.capture();
    if (gen !== this._gen) return { changed, pending: 0 };
    const queued = await this.local.transact(snapshot => ({ result: Object.entries(snapshot.state.outbox) }));
    for (let i = 0; i < queued.length; i += BATCH) {
      if (gen !== this._gen) return { changed, pending: 0 };
      const batch = queued.slice(i, i + BATCH);
      const rows = await this.remote.push(batch.map(([, change]) => change));
      if (gen !== this._gen) return { changed, pending: 0 };
      changed += await this.local.transact(snapshot => {
        for (const [key, change] of batch) {
          // Edited again while sending: stays queued
          if (snapshot.state.outbox[key]?.edited_at === change.edited_at) delete snapshot.state.outbox[key];
        }
        const { puts, deletes } = applyRows(snapshot, rows, this.clock());
        return { puts, deletes, state: snapshot.state, result: puts.length + deletes.length };
      });
    }

    // 2. Everything saved after the last number seen
    if (gen !== this._gen) return { changed, pending: 0 };
    const cursor = await this.local.transact(snapshot => ({ result: snapshot.state.cursor }));
    const rows = await this._pullAll(cursor);
    if (gen !== this._gen) return { changed, pending: 0 };
    if (rows.length) {
      changed += await apply(rows);
      await this.local.transact(snapshot => {
        snapshot.state.cursor = Math.max(snapshot.state.cursor, rows[rows.length - 1].seq);
        return { state: snapshot.state };
      });
    }

    // 3. Repair what only shows once both sides are together
    if (gen !== this._gen) return { changed, pending: 0 };
    changed += await this.local.transact(snapshot => {
      const { puts, deletes } = settle(snapshot, this.clock());
      return { puts, deletes, state: snapshot.state, result: puts.length + deletes.length };
    });

    return { changed, pending: await this.pending() };
  }

  async _pullAll(after) {
    const rows = [];
    let cursor = after;
    for (;;) {
      const page = await this.remote.pull(cursor, PAGE);
      rows.push(...page);
      if (page.length < PAGE) return rows;
      cursor = page[page.length - 1].seq;
    }
  }

  /** Live records on each side, to check that an upload arrived whole. */
  async compare() {
    const cloud = (await this._pullAll(0)).filter(r => !r.deleted);
    const local = await this.local.transact(snapshot => ({ result: Object.values(snapshot.records) }));
    const count = records => {
      const out = {};
      for (const name of COLLECTIONS) out[name] = records.filter(r => r.collection === name).length;
      out['locked times'] = records.filter(r => r.collection === 'tasks' && r.data.manual_schedule).length;
      return out;
    };
    const here = count(local);
    const there = count(cloud);
    return Object.keys(here).map(name => ({ name, local: here[name], cloud: there[name] }));
  }
}
