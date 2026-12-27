/**
 * Two devices syncing through the real database rules, run by an in-process
 * Postgres. Only Supabase's sign-in is stood in for.
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { CloudSync, emptySyncState, fingerprint, keyOf } from '../src/data/cloud-sync.js';
import { phoneSync } from '../src/android/phone-sync.js';
import { DEFAULT_MEAL_SLOTS } from '../src/data/idb-adapter.js';
import { deriveRoutine, keepsBase, sameRecurrenceRule } from '../src/engine/routine-state.js';

let passed = 0;
let failed = 0;
function assert(condition, message) {
  if (condition) { passed++; console.log(`  PASS: ${message}`); }
  else { failed++; console.log(`  FAIL: ${message}`); }
}

const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.user', true), '')::uuid $$;
  grant usage on schema auth, public to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
`);
await db.exec(readFileSync(new URL('../supabase/migrations/001_sync.sql', import.meta.url), 'utf8'));

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
await db.query('insert into auth.users values ($1), ($2)', [ALICE, BOB]);

/** Runs a query the way Supabase would for a signed-in user. */
let queue = Promise.resolve();
function asUser(user, sql, params, role = 'authenticated') {
  const run = queue.then(async () => {
    await db.query(`select set_config('test.user', $1, false)`, [user]);
    await db.exec(`set role ${role}`);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.exec('reset role');
    }
  });
  queue = run.catch(() => {});
  return run;
}

const tidy = row => ({ collection: row.collection, id: row.id, data: row.data, deleted: row.deleted, edited_at: new Date(row.edited_at).toISOString(), seq: Number(row.seq) });

const remoteFor = user => ({
  offline: false,
  async push(changes) {
    if (this.offline) throw new Error('offline');
    return (await asUser(user, 'select * from public.push_changes($1::jsonb)', [JSON.stringify(changes)])).map(tidy);
  },
  async pull(after, limit) {
    if (this.offline) throw new Error('offline');
    return (await asUser(user, 'select * from public.records where seq > $1 order by seq limit $2', [after, limit])).map(tidy);
  }
});

/** Stands in for the IndexedDB side of one device. */
function device(user = ALICE) {
  let records = {};
  let state = emptySyncState();
  let now = Date.parse('2026-01-05T09:00:00Z');
  const remote = remoteFor(user);
  const local = {
    async transact(fn) {
      const snapshot = { records: structuredClone(records), state: structuredClone(state) };
      const out = fn(snapshot);
      for (const p of out.puts || []) records[keyOf(p.collection, p.id)] = structuredClone({ collection: p.collection, id: p.id, data: p.data });
      for (const d of out.deletes || []) delete records[keyOf(d.collection, d.id)];
      if (out.state) state = structuredClone(out.state);
      return out.result;
    }
  };
  const sync = new CloudSync({ local, remote, clock: () => new Date(now).toISOString() });
  return {
    sync, remote,
    at(time) { now = Date.parse(time); return this; },
    put(collection, data) { records[keyOf(collection, data.id)] = { collection, id: data.id, data: structuredClone(data) }; return this; },
    edit(collection, id, changes) { Object.assign(records[keyOf(collection, id)].data, changes); return this; },
    remove(collection, id) { delete records[keyOf(collection, id)]; return this; },
    get: (collection, id) => records[keyOf(collection, id)]?.data,
    all: collection => Object.values(records).filter(r => r.collection === collection).map(r => r.data),
    dump: () => JSON.stringify(Object.keys(records).sort().map(k => [k, fingerprint(records[k].collection, records[k].data)]))
  };
}

const reset = () => db.exec('delete from public.records; delete from public.sync_counters;');
const task = (id, extra = {}) => ({ id, title: id, status: 'active', duration_hours: 1, ...extra });

async function pair(seed) {
  await reset();
  const a = device();
  const b = device();
  seed(a);
  await a.sync.link(ALICE);
  await b.sync.link(ALICE);
  return [a, b];
}

/** Both reconnect and catch up. */
async function meet(a, b) {
  a.remote.offline = b.remote.offline = false;
  await a.sync.sync();
  await b.sync.sync();
  await a.sync.sync();
}

console.log('--- Testing cloud sync ---');

{
  const [a, b] = await pair(d => d.put('tasks', task('one')).put('tasks', task('two')).put('tasks', task('gone')));
  assert(b.get('tasks', 'one')?.title === 'one', 'A second device receives what the first uploaded');

  a.remote.offline = b.remote.offline = true;
  a.at('2026-01-05T10:00:00Z').edit('tasks', 'one', { title: 'from A' }).remove('tasks', 'gone');
  b.at('2026-01-05T10:05:00Z').edit('tasks', 'two', { title: 'from B' });
  await a.sync.capture();
  await b.sync.capture();
  assert(await a.sync.sync().then(() => false, () => true) && await a.sync.pending() === 2, 'Changes made offline wait in the queue');
  b.at('2026-01-05T10:20:00Z').edit('tasks', 'gone', { title: 'never mind' });
  a.at('2026-01-05T11:00:00Z');
  b.at('2026-01-05T11:00:00Z');
  await meet(a, b);
  assert(a.get('tasks', 'one').title === 'from A' && b.get('tasks', 'one').title === 'from A', 'Edit to one item kept on both');
  assert(a.get('tasks', 'two').title === 'from B' && b.get('tasks', 'two').title === 'from B', 'Edit to another item kept on both');
  assert(a.dump() === b.dump(), 'Both end up identical');
  assert(a.get('tasks', 'gone')?.title === 'never mind', 'An edit made after a deletion wins over it');
}

{
  const [a, b] = await pair(d => d.put('tasks', task('same')).put('tasks', task('gone')));
  a.at('2026-01-05T10:30:00Z').edit('tasks', 'same', { title: 'later, A' }).remove('tasks', 'gone');
  b.at('2026-01-05T10:00:00Z').edit('tasks', 'same', { title: 'earlier, B' }).edit('tasks', 'gone', { title: 'edited before deletion' });
  await a.sync.capture();
  await b.sync.capture();
  a.at('2026-01-05T12:00:00Z');
  b.at('2026-01-05T12:00:00Z');
  await b.sync.sync();
  await a.sync.sync();
  await b.sync.sync();
  assert(a.get('tasks', 'same').title === 'later, A' && b.get('tasks', 'same').title === 'later, A', 'The newer edit of one item wins on both, whoever syncs first');
  assert(!a.get('tasks', 'gone') && !b.get('tasks', 'gone'), 'A deletion is not undone by an older edit');
  await meet(a, b);
  const c = device();
  await c.sync.link(ALICE);
  assert(!c.get('tasks', 'gone'), 'A new device does not get the deleted item back');
}

{
  const [a, b] = await pair(d => d.put('tasks', task('t')));
  a.at('2099-01-01T00:00:00Z').edit('tasks', 't', { title: 'wrong clock' });
  await a.sync.sync();
  await new Promise(resolve => setTimeout(resolve, 20));
  b.at(new Date().toISOString());
  await b.sync.sync();
  b.at(new Date(Date.now() + 5).toISOString()).edit('tasks', 't', { title: 'fixed' });
  await b.sync.sync();
  a.at(new Date().toISOString());
  await a.sync.sync();
  assert(a.get('tasks', 't').title === 'fixed', 'A device with a fast clock cannot win forever');
}

{
  await reset();
  const main = device();
  main.put('meal_slots', { id: 'lunch', name: 'Almuerzo' }).put('settings', { id: 'accent_color', value: '#000000' });
  await main.sync.link(ALICE);
  const fresh = device();
  fresh.at('2027-01-01T00:00:00Z').put('meal_slots', { id: 'lunch', name: 'Lunch' }).put('settings', { id: 'accent_color', value: '#6366F1' }).put('tasks', task('only-here'));
  await fresh.sync.link(ALICE, 'merge');
  await main.sync.sync();
  assert(main.get('meal_slots', 'lunch').name === 'Almuerzo' && fresh.get('meal_slots', 'lunch').name === 'Almuerzo',
    'A new install does not overwrite real data with its starting values');
  assert(main.get('tasks', 'only-here'), 'Combining uploads what only the new device had');

  const stale = device();
  stale.put('tasks', task('old-leftover'));
  await stale.sync.link(ALICE, 'replace');
  await main.sync.sync();
  assert(!stale.get('tasks', 'old-leftover') && !main.get('tasks', 'old-leftover'), 'Using only the cloud copy uploads nothing extra');
}

{
  const rule = { type: 'daily', interval: 1, accumulates: true, next_occurrence: '2026-01-06T09:00:00.000Z', iterations_completed: 0 };
  const [a, b] = await pair(d => d.put('tasks', task('habit', { recurrence: rule, accumulated_count: 0 })));
  const done = (d, day, time) => d.at(time).put('occurrences', { id: `habit:${day}`, task_id: 'habit', status: 'done', updated_at: time });
  done(a, '2026-01-06', '2026-01-06T08:00:00.000Z');
  done(b, '2026-01-07', '2026-01-06T08:30:00.000Z');
  await meet(a, b);
  const counts = d => d.get('tasks', 'habit').recurrence.iterations_completed;
  assert(counts(a) === 2 && counts(b) === 2, 'Repeats finished on two devices are both counted');

  done(a, '2026-01-08', '2026-01-06T09:00:00.000Z');
  done(b, '2026-01-08', '2026-01-06T09:05:00.000Z');
  await meet(a, b);
  assert(counts(a) === 3 && counts(b) === 3, 'The same repeat marked on both is counted once');

  const habit = { ...a.get('tasks', 'habit') };
  const missed = deriveRoutine(habit, a.all('occurrences'), '2026-01-11T10:00:00.000Z');
  assert(missed.accumulated_count === 3, `Missed repeats build a backlog (got ${missed.accumulated_count})`);
}

{
  const session = (id, start) => ({ id, task_id: 't', item_key: 't', start, planned_end: '2026-01-05T12:00:00.000Z', end: null, status: 'provisional' });
  const dep = (id, from, to, at) => ({ id, task_id: from, depends_on_id: to, type: 'hard', created_at: at });
  const [a, b] = await pair(d => d.put('tasks', task('x')).put('tasks', task('y')).put('tags', { id: 'p', parent_tag_id: null, updated_at: '1' }).put('tags', { id: 'q', parent_tag_id: null, updated_at: '1' }));
  a.at('2026-01-05T09:40:00Z');
  b.at('2026-01-05T09:45:00Z');
  a.put('work_sessions', session('first', '2026-01-05T09:00:00.000Z')).put('dependencies', dep('d1', 'x', 'y', '2026-01-05T09:00:00.000Z')).edit('tags', 'p', { parent_tag_id: 'q', updated_at: '2' });
  b.put('work_sessions', session('second', '2026-01-05T09:30:00.000Z')).put('dependencies', dep('d2', 'y', 'x', '2026-01-05T09:10:00.000Z')).edit('tags', 'q', { parent_tag_id: 'p', updated_at: '3' });
  await meet(a, b);
  await b.sync.sync();
  assert(a.get('work_sessions', 'first').end === '2026-01-05T09:30:00.000Z' && !a.get('work_sessions', 'second').end, 'Two running sessions: the later start wins');
  assert(a.get('dependencies', 'd1') && !a.get('dependencies', 'd2'), 'Dependencies that would form a loop are broken the same way');
  assert(!a.get('tags', 'p').parent_tag_id !== !a.get('tags', 'q').parent_tag_id, 'Tags cannot end up inside each other');
  assert(a.dump() === b.dump(), 'Both devices agree after repairs');
}

{
  const [a] = await pair(d => d.put('tasks', task('private')));
  const bob = device(BOB);
  await bob.sync.link(BOB);
  assert(!bob.get('tasks', 'private'), 'Another account sees nothing');
  const direct = await asUser(BOB, 'update public.records set data = null returning id', []);
  assert(direct.length === 0, 'Another account cannot change rows directly');
  assert(await asUser(BOB, 'insert into public.records values ($1, $2, $3, null, false, now(), 1)', [ALICE, 'tasks', 'planted']).then(() => false, () => true),
    'Another account cannot add rows for someone else');
  assert(await asUser('', 'select * from public.records', [], 'anon').then(() => false, () => true), 'Signed-out requests cannot read');
  assert(await asUser(ALICE, 'delete from public.records', []).then(() => false, () => true), 'Rows cannot be hard-deleted, so markers stay');
  const rows = (await a.sync.compare()).find(c => c.name === 'tasks');
  assert(rows.local === 1 && rows.cloud === 1, 'Counts can be compared after an upload');
}

{
  const baseRule = { type: 'weekly', interval: 1, days_of_week: [0, 2, 4], accumulates: true, accumulation_cap: 5, iterations_completed: 2, next_occurrence: '2026-01-06T09:00:00.000Z', base: { at: '2026-01-01T00:00:00.000Z', iterations_completed: 0, accumulated_count: 0, next_occurrence: '2026-01-02T09:00:00.000Z' } };
  const sameRuleWithoutBase = { type: 'weekly', interval: 1, days_of_week: [0, 2, 4], accumulates: true, accumulation_cap: 5, iterations_completed: 5, next_occurrence: '2026-01-10T09:00:00.000Z' };
  const changedRule = { ...sameRuleWithoutBase, interval: 2 };
  assert(sameRecurrenceRule(baseRule, sameRuleWithoutBase), 'sameRecurrenceRule ignores base and derived counters');
  assert(!sameRecurrenceRule(baseRule, changedRule), 'sameRecurrenceRule detects repeat rule changes');
  assert(keepsBase(baseRule, { ...baseRule, base: undefined }), 'A title-only save keeps the counting start');
  assert(!keepsBase(baseRule, { ...baseRule, base: undefined, next_occurrence: '2026-02-01T09:00:00.000Z' }),
    'Moving the next date starts counting again, so sync does not move it back');
}

{
  // Unlinking while a sync is in flight must not leave sync_state re-populated
  const [a] = await pair(d => d.put('tasks', task('inflight')));
  let releasePull;
  const origPull = a.remote.pull.bind(a.remote);
  a.remote.pull = async (after, limit) => {
    await new Promise(resolve => { releasePull = resolve; });
    return origPull(after, limit);
  };
  a.at('2026-01-05T11:00:00Z').edit('tasks', 'inflight', { title: 'edited' });
  const syncing = a.sync.sync();
  while (!releasePull) await new Promise(resolve => setTimeout(resolve, 5));
  const unlinking = a.sync.unlink();
  a.remote.pull = origPull;
  releasePull();
  await Promise.all([syncing, unlinking]);
  assert(await a.sync.pending() === 0, 'Unlinking during an in-flight sync leaves outbox empty');
  const linked = await a.sync.preview(ALICE);
  assert(!linked.linked, 'Unlinking during an in-flight sync keeps device unlinked');
}

{
  // The phone's storage, through the functions Kotlin provides
  await reset();
  const web = device();
  web.put('tasks', task('from-web')).put('settings', { id: 'accent_color', value: '#000000' });
  await web.sync.link(ALICE);

  const rows = new Map();
  let version = 0;
  let interrupt = false;
  const set = (collection, id, data) => rows.set(keyOf(collection, id), { collection, id, data });
  set('settings', 'user_settings', { key: 'user_settings', accent_color: '#6366F1', vercel_sync: { enabled: false } });
  const remote = remoteFor(ALICE);
  set('meal_slots', 'breakfast', { ...DEFAULT_MEAL_SLOTS[0] });
  set('meal_slots', 'lunch', { ...DEFAULT_MEAL_SLOTS[1], preferred_time: '14:00' });
  const phone = phoneSync({
    load: () => JSON.stringify({ version, rows: [...rows.values()] }),
    save(changes, seen) {
      // Something else writes between reading and saving, once
      if (interrupt) { interrupt = false; set('tasks', 'typed-meanwhile', task('typed-meanwhile')); version++; }
      if (seen !== version) return false;
      for (const c of JSON.parse(changes)) {
        if (c.data === null) rows.delete(keyOf(c.collection, c.id));
        else set(c.collection, c.id, c.data);
      }
      version++;
      return true;
    },
    push: async changes => JSON.stringify(await remote.push(JSON.parse(changes))),
    pull: async (after, limit) => JSON.stringify(await remote.pull(after, limit))
  });

  await phone.link(ALICE, 'merge');
  assert(rows.has('tasks/from-web'), 'The phone receives the web\'s tasks');
  assert(rows.get('settings/user_settings').data.accent_color === '#000000' && rows.get('settings/user_settings').data.vercel_sync,
    'Cloud settings land in the phone\'s single settings record, keeping its own');

  assert(!rows.has('meal_slots/breakfast') && rows.has('meal_slots/lunch'),
    'An untouched starting meal the account lacks is not brought back; an edited one is kept');

  set('tasks', 'from-phone', task('from-phone'));
  rows.delete('tasks/from-web');
  version++;
  interrupt = true;
  await phone.sync();
  await web.sync.sync();
  assert(web.get('tasks', 'from-phone') && !web.get('tasks', 'from-web'), 'Additions and deletions on the phone reach the web');
  await phone.sync();
  await web.sync.sync();
  assert(rows.has('tasks/typed-meanwhile') && web.get('tasks', 'typed-meanwhile'), 'A write during a sync is kept and sent');
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
await db.close();
if (failed > 0) process.exit(1);
