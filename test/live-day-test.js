import { computeSchedule } from '../src/engine/scheduler.js';
import { describeNow, diffPlans, suggestMeal } from '../src/engine/live-day.js';
import { checkMissedOccurrences } from '../src/utils/date-utils.js';
import * as actions from '../src/state/live-actions.js';

let passed = 0;
let failed = 0;
function assert(condition, message) {
  if (condition) {
    console.log(`✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`❌ FAIL: ${message}`);
    failed++;
  }
}

/** Local time on Monday 2026-08-10 unless another day is given. */
const at = (hhmm, day = 10) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2026, 7, day, h, m).toISOString();
};
const hhmm = iso => new Date(iso).toTimeString().slice(0, 5);
const day = [{ start: '09:00', end: '17:00' }];
const SETTINGS = {
  scheduling_horizon_days: 7,
  slot_granularity_minutes: 15,
  work_windows: { monday: day, tuesday: day, wednesday: day, thursday: day, friday: day },
  break_windows: {},
  break_pool: { minutes_per_day: 30, typical_minutes: 15, days: [0, 1, 2, 3, 4] }
};
const LUNCH = { id: 'lunch', name: 'Lunch', duration_minutes: 45, preferred_time: '13:00', latest_time: '15:30', days: [0, 1, 2, 3, 4] };

const task = (id, extra = {}) => ({ id, title: id, status: 'active', duration_hours: 1, priority: 0, splittable: true, tag_ids: [], ...extra });

/** Small in-memory stand-in for AppState: plan, apply an action, plan again. */
function world(tasks, extra = {}) {
  const state = { tasks, sessions: [], events: [], occurrences: [], settings: SETTINGS, mealSlots: [], breakPool: null, plan: [], ...extra };
  const stores = { tasks: 'tasks', work_sessions: 'sessions', day_events: 'events', occurrences: 'occurrences' };
  state.compute = (now, repack = true, deps = []) => {
    const schedule = computeSchedule(state.tasks, [], deps, state.settings, now, undefined, {
      sessions: state.sessions,
      events: state.events,
      mealSlots: state.mealSlots,
      breakPool: state.breakPool,
      handled: state.occurrences.map(o => o.id),
      previousBlocks: repack ? [] : state.plan
    });
    state.plan = schedule.blocks;
    state.schedule = schedule;
    return schedule;
  };
  state.apply = (result) => {
    for (const op of result.ops) {
      const list = state[stores[op.collection]];
      const index = list.findIndex(r => r.id === op.id);
      if (index === -1) list.push(op.after);
      else list[index] = op.after;
    }
  };
  return state;
}
const blocksOf = (s, id, date = 10) => s.blocks.filter(b => b.task_id === id && new Date(b.start).getDate() === date);
const startOf = (s, id, date = 10) => (blocksOf(s, id, date)[0] ? hhmm(blocksOf(s, id, date)[0].start) : null);

console.log('--- Testing the live day ---');

// ── Sessions and remaining time ──
{
  const w = world([task('A', { duration_hours: 2, priority: 5 }), task('B')]);
  w.compute(at('09:00'));
  w.apply(actions.adoptPlannedBlock(w, at('09:00')));
  let s = w.compute(at('09:30'), false);
  const current = s.blocks.find(b => b.is_current);
  assert(current && hhmm(current.start) === '09:00' && hhmm(current.end) === '11:00', 'A started block stays where it is while time passes');
  assert(startOf(s, 'B') === '11:00', 'The next task follows the running one');
  assert(describeNow(s, w, at('09:30')).current?.task_id === 'A', 'Now screen shows the running task');

  s = w.compute(at('11:05'), false);
  assert(describeNow(s, w, at('11:05')).question?.task_id === 'A', 'An ended block asks what happened');
  assert(blocksOf(s, 'A').reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)), 0) === 2 * 3600000,
    'Unanswered time is not credited and goes back into the plan');

  const session = w.sessions[0];
  w.apply(actions.moreTime(w, session, 30, at('11:05')));
  s = w.compute(at('11:05'));
  assert(w.sessions[0].status === 'confirmed' && s.blocks.some(b => b.is_current && b.task_id === 'A'), '"More time" counts the block and carries on');
  assert(blocksOf(s, 'A').filter(b => !b.is_current).length === 0, 'Confirmed time is taken off what is left');

  w.apply(actions.finishItem(w, { session: w.sessions[1] }, at('11:20')));
  s = w.compute(at('11:20'));
  assert(w.tasks[0].status === 'completed' && blocksOf(s, 'A').length === 0, 'Done completes the task');
  assert(startOf(s, 'B') === '11:30', `Finishing early gives the time back (got ${startOf(s, 'B')})`);
}

// ── Meals and breaks: two pools ──
{
  const w = world([task('A', { duration_hours: 8 })], { mealSlots: [LUNCH], breakPool: SETTINGS.break_pool });
  let s = w.compute(at('09:00'));
  const meal = s.blocks.find(b => b.kind === 'meal' && new Date(b.start).getDate() === 10);
  assert(meal && hhmm(meal.start) === '13:00', 'Lunch is reserved at its preferred time');
  assert(!blocksOf(s, 'A').some(b => b.start < meal.end && b.end > meal.start), 'Tasks leave the meal free');
  assert(s.blocks.filter(b => b.kind === 'break' && new Date(b.start).getDate() === 10).length === 2, 'The break allowance is spread as two breaks');

  s = w.compute(at('14:00'));
  assert(startOf(s, 'A') && s.blocks.some(b => b.kind === 'meal' && b.start === at('14:00')), 'An untaken meal floats later');
  s = w.compute(at('15:45'));
  assert(!s.blocks.some(b => b.kind === 'meal' && new Date(b.start).getDate() === 10), 'and expires after its latest time');

  assert(suggestMeal([LUNCH], [], new Date(at('16:30')).getTime())?.id === 'lunch', 'Eat suggests the closest unused meal');
  w.apply(actions.startMeal(w, LUNCH, at('12:00')));
  s = w.compute(at('12:00'));
  assert(s.blocks.some(b => b.kind === 'meal' && b.is_current && hhmm(b.end) === '12:45'), 'Eating starts now and ends after its duration');
  assert(!s.blocks.some(b => b.kind === 'meal' && !b.is_current && new Date(b.start).getDate() === 10), 'A taken meal is not reserved again');
  assert(s.blocks.filter(b => b.kind === 'break' && new Date(b.start).getDate() === 10).length === 2, 'A meal never uses break minutes');

  w.apply(actions.startBreak(w, 15, at('12:50')));
  s = w.compute(at('12:50'));
  assert(s.blocks.filter(b => b.kind === 'break' && !b.is_current && new Date(b.start).getDate() === 10).length === 1, 'A break uses up part of the allowance');
  w.apply(actions.adjustEvent(w, w.events[1], 0, at('12:55')));
  s = w.compute(at('13:00'));
  assert(startOf(s, 'A') === '13:00', 'Finishing a break early gives the time back');
}

// ── Something came up ──
{
  const w = world([task('A', { duration_hours: 2 })]);
  w.compute(at('09:00'));
  w.apply(actions.adoptPlannedBlock(w, at('09:00')));
  w.apply(actions.somethingCameUp(w, { minutes: 60 }, at('09:30')));
  const s = w.compute(at('09:30'));
  assert(w.sessions[0].status === 'confirmed' && startOf(s, 'A', 10) !== null, 'The running task is credited when interrupted');
  const rest = blocksOf(s, 'A').filter(b => !b.kind);
  assert(hhmm(rest[0].start) === '10:30' && hhmm(rest[0].end) === '12:00', 'The rest of it moves after the interruption');
}

// ── Not today ──
{
  const w = world([task('A'), task('R', { recurrence: { type: 'daily', interval: 1, next_occurrence: at('17:00') } })]);
  let s = w.compute(at('09:00'));
  w.apply(actions.notToday(w, { block: blocksOf(s, 'A')[0] }, at('09:00')));
  w.apply(actions.notToday(w, { block: blocksOf(s, 'R')[0] }, at('09:00')));
  s = w.compute(at('09:00'));
  assert(blocksOf(s, 'A').length === 0 && blocksOf(s, 'A', 11).length === 1, '"Not doing this" moves a task to tomorrow');
  assert(blocksOf(s, 'R').length === 0 && blocksOf(s, 'R', 11).length === 1, 'and skips only today\'s repeat of a routine');
  const missed = checkMissedOccurrences(w.tasks[1], at('09:00', 11), new Set(w.occurrences.map(o => o.id)));
  assert(missed.missedCount === 0, 'A skipped repeat adds no backlog');
}

// ── Start fresh from now ──
{
  const routine = task('R', { recurrence: { type: 'daily', interval: 1, accumulates: true, next_occurrence: at('17:00') } });
  const fixed = task('FIXED', { manual_schedule: { start: at('15:00'), end: at('16:00') } });
  const due = task('DUE', { duration_hours: 1.5, deadline: at('17:00') });
  const w = world([task('BIG', { duration_hours: 6, priority: 9 }), task('SMALL', { duration_hours: 0.5 }), due, routine, fixed]);
  w.compute(at('12:00'));
  w.apply(actions.startFresh(w, at('12:00')));
  let s = w.compute(at('12:00'));
  const mine = s.blocks.filter(b => new Date(b.start).getDate() === 10 && !b.kind && !b.is_locked);
  const minutes = mine.reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)) / 60000, 0);
  assert(blocksOf(s, 'FIXED').length === 1, 'Fixed appointments stay');
  assert(blocksOf(s, 'R').length === 0, 'Today\'s routine is dropped');
  assert(mine[0]?.task_id === 'DUE' && hhmm(mine[0].start) === '12:15', 'Work due today comes first, after a short break');
  assert(minutes <= 120, `Only about half of the remaining time is planned (got ${minutes} of 240 minutes)`);
  assert(s.alerts.every(a => a.task_id !== 'DUE'), 'Work due today still fits');

  w.apply(actions.changeFullness(w, 1, at('12:00')));
  s = w.compute(at('12:00'));
  const more = s.blocks.filter(b => new Date(b.start).getDate() === 10 && !b.kind && !b.is_locked)
    .reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)) / 60000, 0);
  assert(more > minutes, '"A bit more" plans more');

  w.apply(actions.startTask(w, s.blocks.find(b => b.task_id === 'SMALL' && !b.is_current), at('12:05')));
  s = w.compute(at('12:05'));
  assert(describeNow(s, w, at('12:05')).current?.task_id === 'SMALL', 'Starting a task ends the rest after a fresh start');

  w.apply(actions.closeDay(w, at('12:00')));
  s = w.compute(at('12:00'));
  assert(s.blocks.filter(b => new Date(b.start).getDate() === 10 && !b.kind && !b.is_locked).length === 0, '"That\'s it for today" moves the rest');
  assert(actions.adoptPlannedBlock(w, at('13:00')) === null, 'Nothing starts by itself on a closed day');
}

// ── Stability and what moved ──
{
  const w = world([task('A', { duration_hours: 2 }), task('B', { duration_hours: 2 })]);
  let s = w.compute(at('09:00'));
  const before = s.blocks;
  const later = startOf(s, 'B');
  w.tasks.push(task('NEW', { duration_hours: 0.5, priority: -5 }));
  s = w.compute(at('09:00'), false);
  assert(startOf(s, 'B') === later && diffPlans(before, s.blocks, at('08:59')).length === 0, 'Adding a minor task moves nothing');

  w.tasks[0].status = 'completed';
  s = w.compute(at('09:00'), false);
  assert(startOf(s, 'B') === later, 'A passive recompute keeps blocks in place');
  s = w.compute(at('09:00'), true);
  const moved = diffPlans(before, s.blocks, at('08:59'));
  assert(moved.some(m => m.task_id === 'B' && hhmm(m.to) === '09:00'), 'A repack pulls work forward and reports it');

  w.tasks = [task('LONG', { duration_hours: 8 })];
  w.compute(at('09:00'));
  w.tasks.push(task('URGENT', { duration_hours: 2, deadline: at('17:00') }));
  s = w.compute(at('09:00'), false);
  assert(s.alerts.every(a => a.task_id !== 'URGENT'), 'Keeping blocks in place never costs a deadline');
}

// ── Inbox, tag windows and the morning view ──
{
  const w = world([task('NOTE', { duration_hours: null }), task('A')]);
  let s = w.compute(at('08:00'));
  assert(blocksOf(s, 'NOTE').length === 0, 'A task without a duration waits in the Inbox');
  assert(describeNow(s, w, at('08:00')).morning, 'Before the first block the Now screen shows the morning view');
  w.apply(actions.acknowledgeMorning(w, at('08:00')));
  assert(!describeNow(s, w, at('08:00')).morning, '"Looks good" dismisses it');

  const window = { id: 'G', name: 'G', time_window_mode: 'manual', time_windows: { monday: [{ start: '09:00', end: '12:00' }] } };
  const tagged = task('TAGGED', { tag_ids: ['G'] });
  const open = computeSchedule([tagged, task('FREE', { priority: 9 })], [window], [], SETTINGS, at('09:00'));
  assert(startOf(open, 'TAGGED') === '09:00' && startOf(open, 'FREE') === '10:00', 'Untagged tasks get what a tag window leaves over');
  const dedicated = computeSchedule([tagged, task('FREE')], [{ ...window, needs_dedicated_timeslot: true }], [], SETTINGS, at('09:00'));
  assert(startOf(dedicated, 'FREE') === '12:00', 'Dedicated windows stay exclusive');
}

// ── Phase 2 review regressions ──
{
  // 1. Start fresh & closeDay clear ended unanswered prompts, and closeDay drops today's break pool
  const w = world([task('A', { duration_hours: 1 }), task('B', { duration_hours: 1 })], { breakPool: SETTINGS.break_pool });
  w.compute(at('09:00'));
  w.apply(actions.adoptPlannedBlock(w, at('09:00')));
  let s = w.compute(at('10:05'), false);
  assert(describeNow(s, w, at('10:05')).question?.task_id === 'A', 'Ended block prompts before fresh start');
  w.apply(actions.startFresh(w, at('10:05')));
  s = w.compute(at('10:05'));
  assert(describeNow(s, w, at('10:05')).question === null, 'Start fresh clears unanswered missed block prompt');
  w.apply(actions.skipRest(w, at('10:05')));
  s = w.compute(at('10:05'));
  assert(!s.blocks.some(b => b.id.startsWith('rest:')), 'Skip rest ends the fresh-start breather immediately');

  w.apply(actions.closeDay(w, at('10:05')));
  s = w.compute(at('10:05'));
  assert(!s.blocks.some(b => b.kind === 'break' && new Date(b.start).getDate() === 10), 'Closed day has no planned breaks left today');

  // 2. Unanswered provisional sessions after fresh start do not eat the light-day budget
  const w2 = world([task('A', { duration_hours: 1 }), task('B', { duration_hours: 1 })]);
  w2.compute(at('13:00'));
  w2.apply(actions.startFresh(w2, at('13:00')));
  w2.apply(actions.skipRest(w2, at('13:00')));
  w2.compute(at('13:00'));
  w2.apply(actions.adoptPlannedBlock(w2, at('13:00')));
  const s2 = w2.compute(at('14:05'), false);
  const mins2 = s2.blocks.filter(b => new Date(b.start).getDate() === 10 && !b.kind).reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)) / 60000, 0);
  assert(mins2 >= 60, `Unanswered provisional session does not drain light-day budget (got ${mins2}m)`);

  // 3. "More time" beyond original estimate is preserved if interrupted
  const w3 = world([task('A', { duration_hours: 1 })]);
  w3.compute(at('09:00'));
  w3.apply(actions.adoptPlannedBlock(w3, at('09:00')));
  w3.apply(actions.moreTime(w3, w3.sessions[0], 30, at('09:50')));
  w3.apply(actions.somethingCameUp(w3, { minutes: 30 }, at('10:00')));
  const s3 = w3.compute(at('10:00'));
  assert(blocksOf(s3, 'A').length === 1 && hhmm(blocksOf(s3, 'A')[0].start) === '10:30',
    'Extra time from "More time" is rescheduled after an interruption');

  // 4. Split work windows never place breaks in the non-working gap
  const splitSettings = {
    ...SETTINGS,
    work_windows: {
      ...SETTINGS.work_windows,
      monday: [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '17:00' }]
    },
    break_pool: { minutes_per_day: 30, typical_minutes: 15, days: [0] }
  };
  const s4 = computeSchedule([task('A', { duration_hours: 4 })], [], [], splitSettings, at('09:00'), undefined, {
    breakPool: splitSettings.break_pool
  });
  const monBreaks = s4.blocks.filter(b => b.kind === 'break' && new Date(b.start).getDate() === 10);
  const inGap = monBreaks.some(b => {
    const startM = new Date(b.start).getHours() * 60 + new Date(b.start).getMinutes();
    const endM = new Date(b.end).getHours() * 60 + new Date(b.end).getMinutes();
    return startM < 14 * 60 && endM > 12 * 60;
  });
  assert(monBreaks.length === 2 && !inGap, 'Split work windows keep breaks outside the non-working gap');

  // 5. "Not doing this" on a future day moves a one-off task past that day, not just past today
  const w5 = world([task('A', { duration_hours: 1 })]);
  const tueBlock = { task_id: 'A', item_key: 'A', start: new Date(2026, 7, 11, 9, 0).toISOString(), end: new Date(2026, 7, 11, 10, 0).toISOString() };
  w5.apply(actions.notToday(w5, { block: tueBlock }, at('09:00')));
  assert(new Date(w5.tasks[0].not_before).getDate() === 12, '"Not doing this" on tomorrow moves a one-off task to the day after');

  // 6. Extending an already-ended event adds minutes from now, not from the old end
  const oldBreak = { id: 'ev1', type: 'break', date: '2026-08-10', start: at('09:00'), end: at('09:15'), title: 'Break' };
  const ext = actions.adjustEvent(world([]), oldBreak, 15, at('09:40'));
  assert(hhmm(ext.ops[0].after.end) === '09:55', 'Extending an ended timer by 15m sets end to now + 15m');
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
