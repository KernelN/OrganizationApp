/**
 * "Help me make room" (plan section 2.4). Run with `node test/make-room-test.js`.
 */
import { computeSchedule } from '../src/engine/scheduler.js';
import { planRoom } from '../src/engine/make-room.js';
import { applyMakeRoom, cancelEvent, notToday } from '../src/state/live-actions.js';
import { buildTask } from '../src/data/idb-adapter.js';
import { formatDateISO } from '../src/utils/date-utils.js';

let passed = 0, failed = 0;
const assert = (condition, name) => {
  if (condition) { passed++; console.log(`  ok: ${name}`); } else { failed++; console.error(`  FAIL: ${name}`); }
};

// Monday 5 January 2026, local time
const at = (day, hour = 9, minute = 0) => new Date(2026, 0, day, hour, minute).toISOString();
const week = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  .map(d => [d, [{ start: '09:00', end: '17:00' }]]));
const settings = { work_windows: week, break_windows: {}, scheduling_horizon_days: 7 };
const task = (id, extra = {}) => buildTask({ title: id, duration_hours: 1, priority: 0, ...extra }, id, at(5, 8));

console.log('Free time already available');
{
  const list = [task('Short task', { duration_hours: 2 })];
  const result = planRoom({ tasks: list, tags: [], dependencies: [], settings, live: {}, now: at(5, 9), minutes: 60, title: 'Dentist' });
  assert(result.fits === true, 'Books directly when today has enough free time');
  assert(result.options.length === 0, 'No tradeoffs needed when it already fits');

  const action = applyMakeRoom({ tasks: list, sessions: [], events: [] }, { kind: 'direct', slot: result.slot, title: result.title }, at(5, 9));
  const events = action.ops.filter(o => o.collection === 'day_events').map(o => o.after);
  const nextPlan = computeSchedule(list, [], [], settings, at(5, 9), () => 'x', { events });
  assert(nextPlan.blocks.some(b => b.kind === 'exception' && b.title === 'Dentist'), 'Booked future exception appears in the schedule');
}

console.log('Full day suggestions');
{
  // Fill all 8 hours of Monday (09:00-17:00):
  // - Urgent due today (4h)
  // - Flexible report due Thursday (3h)
  // - Daily gym routine (1h)
  const urgent = task('Urgent', { duration_hours: 4, priority: 100, deadline: at(5, 23, 59) });
  const report = task('Report', { duration_hours: 3, priority: 0, deadline: at(8, 23, 59) });
  const gym = task('Gym', {
    duration_hours: 1,
    priority: 0,
    recurrence: { type: 'daily', interval: 1, accumulates: true, accumulation_cap: 5, next_occurrence: at(5, 9) }
  });
  const list = [urgent, report, gym];
  const result = planRoom({ tasks: list, tags: [], dependencies: [], settings, live: {}, now: at(5, 9), minutes: 60, title: 'Errand' });

  assert(result.fits === false, 'Recognizes when the day is full');
  assert(result.options.length === 3, `Offers all 3 strategies (got ${result.options.length})`);
  assert(result.options[0].recommended === true, 'Marks the best suggestion as recommended');

  const moveOpt = result.options.find(o => o.id === 'move');
  assert(Boolean(moveOpt) && moveOpt.cost.includes('Report') && moveOpt.cost.includes('before its deadline'),
    `Move option states real cost with deadline slack (${moveOpt?.cost})`);

  const skipOpt = result.options.find(o => o.id === 'skip');
  assert(Boolean(skipOpt) && skipOpt.cost.includes('Gym') && skipOpt.cost.includes('no backlog'),
    `Skip option names routine and no backlog (${skipOpt?.cost})`);

  const extendOpt = result.options.find(o => o.id === 'extend');
  assert(Boolean(extendOpt) && extendOpt.cost.includes('18:00'),
    `Extend option shows new end time (${extendOpt?.cost})`);

  assert(result.customizable.length === 3, 'Customize lists all flexible tasks and routines scheduled today');

  // Applying Extend keeps everything on today
  const extAct = applyMakeRoom({ tasks: list, sessions: [], events: [] }, extendOpt.action, at(5, 9));
  const extEvents = extAct.ops.filter(o => o.collection === 'day_events').map(o => o.after);
  const extPlan = computeSchedule(list, [], [], settings, at(5, 9), () => 'x', { events: extEvents });
  const todayStr = formatDateISO(at(5, 9));
  const todayIds = new Set(extPlan.blocks.filter(b => formatDateISO(b.start) === todayStr).map(b => b.task_id));
  assert(todayIds.has('Urgent') && todayIds.has('Report') && todayIds.has('Gym'), 'Extending today keeps all tasks on today');
  assert(extPlan.blocks.some(b => b.kind === 'exception' && b.title === 'Errand'), 'Extended day includes the booked time');

  // Applying Skip writes a skipped occurrence row (no backlog) and frees room
  const skipAct = applyMakeRoom({ tasks: list, sessions: [], events: [] }, skipOpt.action, at(5, 9));
  const skippedIds = skipAct.ops.filter(o => o.collection === 'occurrences').map(o => o.id);
  const skipEvents = skipAct.ops.filter(o => o.collection === 'day_events').map(o => o.after);
  assert(skippedIds.length === 1 && skippedIds[0] === 'Gym:2026-01-05', 'Skip writes today occurrence as skipped');
  const skipPlan = computeSchedule(list, [], [], settings, at(5, 9), () => 'x', { events: skipEvents, handled: skippedIds });
  assert(!skipPlan.blocks.some(b => b.task_id === 'Gym' && formatDateISO(b.start) === todayStr), 'Skipped routine leaves today');
}

/** The plan and alerts after an option is applied. */
function after(list, option, { tags = [], cfg = settings, live = {}, now = at(5, 9) } = {}) {
  const ops = applyMakeRoom({ tasks: list, sessions: [], events: live.events || [] }, option.action, now).ops;
  const of = name => ops.filter(o => o.collection === name);
  const tasks = list.map(t => of('tasks').find(o => o.id === t.id)?.after || t);
  return computeSchedule(tasks, tags, [], cfg, now, () => 'x', {
    ...live,
    events: [...(live.events || []), ...of('day_events').map(o => o.after)],
    handled: of('occurrences').map(o => o.id)
  });
}
const today = plan => plan.blocks.filter(b => !b.kind && formatDateISO(b.start) === '2026-01-05');
const red = plan => plan.alerts.filter(a => a.level === 'red');
const allWeek = windows => Object.fromEntries(Object.keys(week).map(d => [d, windows]));

console.log('Extend only promises what it delivers');
{
  const tags = [{ id: 'w', name: 'W', time_window_mode: 'manual', time_windows: allWeek([{ start: '09:00', end: '17:00' }]) }];
  const list = [task('Tagged', { duration_hours: 8, tag_ids: ['w'], splittable: true, deadline: at(5, 23, 59) })];
  const result = planRoom({ tasks: list, tags, dependencies: [], settings, now: at(5, 9), minutes: 60 });
  const extend = result.options.find(o => o.id === 'extend');
  assert(Boolean(extend) && red(after(list, extend, { tags })).length === 0, `A tag window task keeps its hours (${extend?.cost})`);
}
{
  const events = [['a', 10, 11], ['b', 14, 16]].map(([id, from, to]) => ({ id, type: 'exception', date: '2026-01-05', start: at(5, from), end: at(5, to), title: id }));
  const list = [task('Big', { duration_hours: 3, splittable: false })];
  const live = { events };
  const result = planRoom({ tasks: list, tags: [], dependencies: [], settings, live, now: at(5, 9), minutes: 120 });
  const extend = result.options.find(o => o.id === 'extend');
  const plan = extend && after(list, extend, { live });
  assert(Boolean(plan) && today(plan).some(b => b.task_id === 'Big') === extend.cost.includes('Everything stays'),
    `With the free time in pieces, "everything stays" is true (${extend?.cost})`);
  assert(result.needed_minutes === 180, `Says how much is really displaced (${result.needed_minutes})`);
}

console.log('Extending makes room for meals too');
{
  const mealSlots = [['b', '10:15'], ['l', '13:00'], ['m', '17:00']].map(([id, time]) => ({ id, name: id, days: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 30, preferred_time: time, latest_time: time.replace(/^\d+/, h => String(Number(h) + 1)) }));
  const list = [task('Report', { duration_hours: 5, deadline: at(8, 23, 59) }), task('Study', { duration_hours: 2, priority: 50 })];
  const live = { mealSlots };
  const result = planRoom({ tasks: list, tags: [], dependencies: [], settings, live, now: at(5, 10), minutes: 120 });
  const extend = result.options.find(o => o.id === 'extend');
  assert(Boolean(extend) && extend.cost.includes('Everything stays'), `Offers an extension long enough to keep everything (${extend?.title})`);
}

console.log('A routine with a backlog');
{
  const gym = task('Gym', { duration_hours: 1, recurrence: { type: 'daily', interval: 1, accumulates: true, accumulation_cap: 5, next_occurrence: at(5, 9) } });
  gym.accumulated_count = 2;
  const list = [gym, task('Work', { duration_hours: 5, priority: 100, deadline: at(5, 23, 59) })];
  const result = planRoom({ tasks: list, tags: [], dependencies: [], settings, now: at(5, 9), minutes: 120 });
  const move = result.options.find(o => o.id === 'move');
  const plan = move && after(list, move);
  assert(Boolean(plan) && today(plan).some(b => b.item_key.includes(':occ:2026-01-05')), `Moving catch-ups keeps today's repeat (${move?.cost})`);
  assert(Boolean(move) && !/Gym[^;]*;[^;]*Gym/.test(move.cost), 'Catch-ups are listed once');
  assert(result.customizable.filter(c => c.kind === 'catchup').length === 1, 'Customize offers the catch-ups as one item');
  const deficit = plan => red(plan).reduce((sum, x) => sum + x.deficit_hours, 0);
  const already = deficit(computeSchedule(list, [], [], settings, at(5, 9), () => 'x', {}));
  for (const option of result.options) {
    const short = deficit(after(list, option)) > already;
    assert(!short || /short|won't fit/.test(option.cost), `${option.id} says what is left short (${option.cost})`);
  }

  const block = { task_id: 'Gym', item_key: 'Gym:catchup:1', start: at(5, 15) };
  const later = notToday({ tasks: list, sessions: [] }, { block }, at(5, 9)).ops[0].after;
  const next = computeSchedule([later, list[1]], [], [], settings, at(5, 9), () => 'x', {});
  assert(today(next).some(b => b.item_key.includes(':occ:2026-01-05')) && !today(next).some(b => b.item_key.includes(':catchup:')),
    '"Not doing this" on a catch-up keeps today\'s repeat');
}

console.log('Late in the evening');
{
  const events = [{ id: 'a', type: 'exception', date: '2026-01-05', start: at(5, 22, 30), end: at(5, 23, 45), title: 'a' }];
  const result = planRoom({ tasks: [], tags: [], dependencies: [], settings, live: { events }, now: at(5, 22), minutes: 120 });
  assert(!result.fits && result.options[0]?.cost.includes('tomorrow'), `Asks before booking past midnight (${result.options[0]?.cost})`);

  const cfg = { ...settings, work_windows: allWeek([{ start: '09:00', end: '23:00' }]) };
  const list = [task('Long', { duration_hours: 14, splittable: true, deadline: at(5, 23, 59) })];
  const late = planRoom({ tasks: list, tags: [], dependencies: [], settings: cfg, now: at(5, 9), minutes: 60 });
  const extend = late.options.find(o => o.id === 'extend');
  assert(!extend || !extend.title.includes('1h') || red(after(list, extend, { cfg })).length === 0 || extend.cost.includes('short'),
    `Does not count the unusable last quarter hour (${extend?.cost})`);
  assert(!extend || !extend.cost.includes('24:00'), 'Never promises work until 24:00');
}

console.log('A booking made earlier');
{
  const slot = { start: at(5, 9), end: at(5, 10) };
  const stale = applyMakeRoom({ tasks: [], sessions: [], events: [] }, { kind: 'direct', slot, title: 'T' }, at(5, 9, 40)).ops[0].after;
  assert(stale.start === at(5, 9, 45) && stale.end === at(5, 10, 45), 'A suggestion picked late starts from now and keeps its length');

  const ops = applyMakeRoom({ tasks: [], sessions: [], events: [] }, { kind: 'extend', slot: { start: at(5, 17), end: at(5, 18) }, extend_minutes: 60, title: 'T' }, at(5, 9)).ops;
  const events = ops.map(o => o.after);
  const booking = events.find(e => e.type === 'exception');
  const cancel = cancelEvent({ events }, booking.id, at(5, 9, 5));
  assert(cancel.ops.length === 2 && cancel.ops.every(o => o.after === null), 'Cancelling a booking also takes back the extension made for it');
}

console.log('Paused tasks are excluded');
{
  const tags = [{ id: 'uni', name: 'Uni', color: '#000', paused_at: at(5, 8), paused_until: null }];
  const list = [task('Paused essay', { duration_hours: 8, tag_ids: ['uni'] })];
  const result = planRoom({ tasks: list, tags, dependencies: [], settings, live: {}, now: at(5, 9), minutes: 60 });
  assert(result.fits === true, 'Paused tasks do not block making room');
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
