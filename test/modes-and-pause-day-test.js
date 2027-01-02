/**
 * Modes, Paused Days, and Month Horizon tests.
 * Run with `node test/modes-and-pause-day-test.js`.
 */
import { computeSchedule } from '../src/engine/scheduler.js';
import {
  modeForDate,
  effectiveTagModes,
  effectiveTaskModes,
  isTaskActiveInMode,
  modeSkippedRepeats,
  defaultMonthHorizonDate,
  PAUSED_MODE_ID,
  NORMAL_MODE_ID
} from '../src/engine/modes.js';
import { describeNow } from '../src/engine/live-day.js';
import { reconcile } from '../src/data/sync-reconcile.js';
import * as actions from '../src/state/live-actions.js';
import { buildTask, DEFAULT_MEAL_SLOTS } from '../src/data/idb-adapter.js';
import { checkMissedOccurrences, formatDateISO } from '../src/utils/date-utils.js';

let passed = 0, failed = 0;
const assert = (condition, name) => {
  if (condition) { passed++; console.log(`  ok: ${name}`); }
  else { failed++; console.error(`  FAIL: ${name}`); }
};

// Monday 5 January 2026 local time
const at = (day, hour = 9, minute = 0) => new Date(2026, 0, day, hour, minute).toISOString();
const weekdays = {
  monday: [{ start: '09:00', end: '17:00' }],
  tuesday: [{ start: '09:00', end: '17:00' }],
  wednesday: [{ start: '09:00', end: '17:00' }],
  thursday: [{ start: '09:00', end: '17:00' }],
  friday: [{ start: '09:00', end: '17:00' }],
  saturday: [],
  sunday: []
};
const allWeek = Object.fromEntries(Object.keys(weekdays).map(d => [d, [{ start: '09:00', end: '17:00' }]]));
const baseSettings = {
  work_windows: weekdays,
  break_windows: {},
  break_pool: { minutes_per_day: 30, typical_minutes: 15, days: [0, 1, 2, 3, 4] },
  scheduling_horizon_days: 7,
  modes: [],
  active_mode: null
};
const tag = (id, extra = {}) => ({ id, name: id, color: '#3B82F6', parent_tag_id: null, time_window_mode: 'none', ...extra });
const task = (id, extra = {}) => buildTask({ title: id, duration_hours: 1, priority: 0, ...extra }, id, at(5, 8));

console.log('1. Pause Day (advance & today)');
{
  // Pause Tuesday Jan 6 in advance (Holiday)
  const pauseRes = actions.pauseDay({ tasks: [], tags: [], events: [], sessions: [], occurrences: [], settings: baseSettings }, '2026-01-06', 'Birthday', at(5, 9));
  const events = pauseRes.ops.filter(o => o.collection === 'day_events').map(o => o.after);
  assert(modeForDate('2026-01-06', baseSettings, events, at(5, 9)).mode.id === PAUSED_MODE_ID, 'Future date resolves to Full Pause');
  assert(modeForDate('2026-01-06', baseSettings, events, at(5, 9)).label === 'Birthday', 'Optional label is preserved');

  const work = task('work', { duration_hours: 10 }); // 8h Monday -> remaining 2h must land Wednesday (skipping paused Tuesday)
  const daily = task('daily', { recurrence: { type: 'daily', interval: 1, accumulates: true, accumulation_cap: 5, next_occurrence: at(5, 9) } });
  const dinner = task('dinner', { manual_schedule: { start: at(6, 20), end: at(6, 21) } });

  const schedule = computeSchedule([work, daily, dinner], [], [], baseSettings, at(5, 9), () => 'id', {
    events,
    mealSlots: DEFAULT_MEAL_SLOTS,
    breakPool: baseSettings.break_pool
  });

  const tuesdayBlocks = schedule.blocks.filter(b => formatDateISO(b.start) === '2026-01-06');
  assert(tuesdayBlocks.every(b => b.task_id === 'dinner' && b.is_locked), 'Paused Tuesday has ONLY the locked fixed appointment (no tasks, meals, or breaks)');
  assert(tuesdayBlocks.length === 1, 'Locked appointment stays visible on paused day');
  const workDates = new Set(schedule.blocks.filter(b => b.task_id === 'work').map(b => formatDateISO(b.start)));
  assert(workDates.has('2026-01-05') && !workDates.has('2026-01-06') && workDates.has('2026-01-07'), 'Flexible work shifts around paused Tuesday to Wednesday');
  const dailyDates = new Set(schedule.blocks.filter(b => b.task_id === 'daily').map(b => formatDateISO(b.start)));
  assert(!dailyDates.has('2026-01-06') && dailyDates.has('2026-01-07'), 'Daily routine repeat on paused day is omitted without alert');
  assert(schedule.alerts.length === 0, 'No false shortfall alert for skipped routine on paused day');

  // If app was closed across paused Tuesday, modeSkippedRepeats writes a skipped row so backlog stays 0
  const skipped = modeSkippedRepeats([daily], [], baseSettings, events, [], at(7, 8));
  assert(skipped.length === 1 && skipped[0].id === 'daily:2026-01-06' && skipped[0].reason === 'mode', 'modeSkippedRepeats writes skipped row for paused day');
  const missed = checkMissedOccurrences(daily, at(7, 8), new Set(['daily:2026-01-05', ...skipped.map(r => r.id)]));
  assert(missed.newAccumulatedCount === 0, 'No backlog accumulates from paused day');

  // Pausing today mid-day ends running session (confirmed), dismisses unanswered prompt, and hides morning view
  const running = { id: 's1', task_id: 'work', item_key: 'work', start: at(5, 9), planned_end: at(5, 11), end: null, status: 'provisional' };
  const unanswered = { id: 's0', task_id: 'work', item_key: 'work', start: at(5, 8), planned_end: at(5, 8, 45), end: null, status: 'provisional' };
  const pauseToday = actions.pauseDay({ tasks: [work, daily], tags: [], events: [], sessions: [unanswered, running], occurrences: [], settings: baseSettings }, '2026-01-05', 'New Year', at(5, 10));
  const endedRunning = pauseToday.ops.find(o => o.id === 's1')?.after;
  const dismissedOld = pauseToday.ops.find(o => o.id === 's0')?.after;
  assert(endedRunning?.status === 'confirmed' && endedRunning.end === at(5, 10), 'Mid-day pause confirms running session up to now');
  assert(dismissedOld?.status === 'skipped', 'Mid-day pause dismisses unanswered prompt');
  const todayEvts = pauseToday.ops.filter(o => o.collection === 'day_events').map(o => o.after);
  const nowDesc = describeNow(schedule, { sessions: [], events: todayEvts }, at(5, 7), baseSettings);
  assert(nowDesc.isPausedDay === true && nowDesc.morning === false, 'Morning kickoff is suppressed on paused day');

  // Unpausing today removes today's mode-skipped occurrence rows so routines come back
  const todaySkippedOccs = pauseToday.ops.filter(o => o.collection === 'occurrences').map(o => o.after);
  assert(todaySkippedOccs.some(o => o.id === 'daily:2026-01-05'), 'Pausing today records mode-skipped row for today routine');
  const unpauseToday = actions.unpauseDay({ tasks: [daily], tags: [], events: todayEvts, sessions: [], occurrences: todaySkippedOccs, settings: baseSettings }, '2026-01-05', at(5, 10, 5));
  assert(unpauseToday.ops.some(o => o.collection === 'occurrences' && o.id === 'daily:2026-01-05' && o.after === null), 'Unpausing today restores today routine');

  // Splitting a multi-day paused range when unpausing a middle day
  const rangeRes = actions.scheduleModeRange({ tasks: [], tags: [], events: [], sessions: [], occurrences: [], settings: baseSettings }, { mode_id: PAUSED_MODE_ID, start_date: '2026-01-10', end_date: '2026-01-14', title: 'Break' }, at(5, 9));
  const rangeEvt = rangeRes.ops.find(o => o.collection === 'day_events').after;
  const splitRes = actions.unpauseDay({ tasks: [], tags: [], events: [rangeEvt], sessions: [], occurrences: [], settings: baseSettings }, '2026-01-12', at(5, 9));
  const splitEvts = splitRes.ops.filter(o => o.collection === 'day_events' && o.after).map(o => o.after);
  assert(splitEvts.length === 2 && splitEvts[0].end_date === '2026-01-11' && splitEvts[1].start_date === '2026-01-13', 'Unpausing middle day splits paused range into two');
}

console.log('2. Custom Modes: Inheritance, Overrides & Advance Scheduling');
{
  const vacationMode = {
    id: 'vac',
    name: 'Vacation',
    icon: '🌴',
    color: '#F59E0B',
    silence_meals: false,
    silence_breaks: true,
    work_windows: allWeek // weekends enabled on Vacation!
  };
  const settings = { ...baseSettings, modes: [vacationMode] };

  const workTag = tag('work'); // defaults to ['normal']
  const personalTag = tag('personal', { modes: ['normal', 'vac'] });
  const subPersonal = tag('reading', { parent_tag_id: 'personal' }); // inherits ['normal', 'vac']
  const vacOnlyTag = tag('trip', { modes: ['vac'] });
  const tags = [workTag, personalTag, subPersonal, vacOnlyTag];

  assert(JSON.stringify(effectiveTagModes('reading', tags)) === '["normal","vac"]', 'Subtag inherits parent tag modes');
  const tWork = task('tWork', { tag_ids: ['work'] });
  const tWorkAllowedOnVac = task('tWorkVac', { tag_ids: ['work'], modes: ['normal', 'vac'] });
  const tPersonalExcluded = task('tPersonalNoVac', { tag_ids: ['personal'], modes: ['normal'] });
  const tRead = task('tRead', { tag_ids: ['reading'] });
  const tTrip = task('tTrip', { tag_ids: ['trip'] });
  const tUntagged = task('tUntagged');

  assert(!isTaskActiveInMode(tWork, 'vac', tags), 'Normal work task is inactive in Vacation');
  assert(isTaskActiveInMode(tWorkAllowedOnVac, 'vac', tags), 'Task override includes a Work task in Vacation');
  assert(!isTaskActiveInMode(tPersonalExcluded, 'vac', tags), 'Task override excludes a task from a Vacation-enabled tag');
  assert(isTaskActiveInMode(tRead, 'vac', tags), 'Task under inheriting subtag is active in Vacation');
  assert(!isTaskActiveInMode(tTrip, NORMAL_MODE_ID, tags) && isTaskActiveInMode(tTrip, 'vac', tags), 'Vacation-only task is inactive in Normal and active in Vacation');
  assert(isTaskActiveInMode(tUntagged, NORMAL_MODE_ID, tags) && !isTaskActiveInMode(tUntagged, 'vac', tags), 'Untagged task defaults to Normal');

  // Schedule Vacation on Sat Jan 10 - Sun Jan 11 (normally non-working weekend!)
  const vacRange = actions.scheduleModeRange({ tasks: [], tags, events: [], sessions: [], occurrences: [], settings }, { mode_id: 'vac', start_date: '2026-01-10', end_date: '2026-01-11', title: 'Weekend Trip' }, at(5, 9));
  const events = vacRange.ops.filter(o => o.collection === 'day_events').map(o => o.after);

  const sched = computeSchedule([tWork, tTrip], tags, [], settings, at(5, 9), () => 'id', {
    events,
    breakPool: settings.break_pool,
    minHorizonDate: '2026-01-15'
  });
  const workDays = sched.blocks.filter(b => b.task_id === 'tWork').map(b => formatDateISO(b.start));
  const tripDays = sched.blocks.filter(b => b.task_id === 'tTrip').map(b => formatDateISO(b.start));
  const satBreaks = sched.blocks.filter(b => b.kind === 'break' && formatDateISO(b.start) === '2026-01-10');
  assert(workDays.every(d => d !== '2026-01-10' && d !== '2026-01-11'), 'Work task schedules only on Normal days');
  assert(tripDays.length > 0 && tripDays.every(d => d === '2026-01-10' || d === '2026-01-11'), 'Vacation task schedules inside future Vacation weekend using custom work_windows');
  assert(satBreaks.length === 0, 'Custom mode with silence_breaks hides break reserves');

  // Manual indefinite switch to Vacation holds Normal tasks silently (no red alerts, no deadline horizon stretch)
  const lateWork = task('lateWork', { tag_ids: ['work'], deadline: new Date(2026, 4, 1).toISOString() });
  const depOnWork = task('depOnWork', { modes: ['vac'] });
  const deps = [{ id: 'd1', task_id: 'depOnWork', depends_on_id: 'lateWork', type: 'hard' }];
  const actVac = actions.activateMode({ tasks: [lateWork, depOnWork, tTrip], tags, events: [], sessions: [], occurrences: [], settings }, { mode_id: 'vac' }, at(5, 9));
  const vacSettings = actVac.ops.find(o => o.collection === 'settings').after;
  const vacSched = computeSchedule([lateWork, depOnWork, tTrip], tags, deps, vacSettings, at(5, 9), () => 'id', {});
  assert(vacSched.blocks.some(b => b.task_id === 'tTrip'), 'Indefinite Vacation schedules Vacation tasks');
  assert(!vacSched.blocks.some(b => b.task_id === 'lateWork'), 'Indefinite Vacation holds Normal tasks');
  assert(!vacSched.blocks.some(b => b.task_id === 'depOnWork'), 'Task hard-depending on held Normal task waits quietly');
  assert(vacSched.alerts.length === 0 && new Date(vacSched.horizon_end) < new Date(2026, 1, 1), 'Held Normal deadlines stay silent and do not stretch horizon');

  // Cross-device sync reconciliation settles mode-skipped repeats and ends sessions on inactive tasks
  const dailyWork = task('dailyWork', {
    tag_ids: ['work'],
    recurrence: { type: 'daily', interval: 1, accumulates: true, next_occurrence: at(6, 9) }
  });
  const offline = { ...dailyWork, accumulated_count: 2, recurrence: { ...dailyWork.recurrence, next_occurrence: at(8, 9) } };
  const s = { id: 's_vac', task_id: 'dailyWork', item_key: 'x', start: at(7, 9), planned_end: at(7, 17), end: null, status: 'provisional' };
  const repaired = reconcile({ tasks: [offline], tags, dependencies: [], work_sessions: [s], day_events: [], occurrences: [], settingsObj: vacSettings }, at(7, 12));
  assert(repaired.find(c => c.collection === 'tasks')?.data?.accumulated_count === 0, 'Sync reconcile resets backlog from days in Vacation mode');
  assert(repaired.find(c => c.collection === 'work_sessions')?.data?.end === at(7, 12), 'Sync reconcile ends session on task inactive in active mode');
}

console.log('3. Month Horizon Helper');
{
  const h = defaultMonthHorizonDate(new Date(2027, 0, 1, 10, 0).toISOString());
  assert(h >= '2027-02-05', `Default month horizon extends at least 35 days ahead (got ${h})`);
  const far = defaultMonthHorizonDate(new Date(2027, 0, 1, 10, 0).toISOString(), '2027-04-30');
  assert(far === '2027-04-30', 'Requested future month extends horizon on demand');
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
