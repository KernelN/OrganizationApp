/**
 * Pausing tags (plan section 2.6). Run with `node test/pause-test.js`.
 */
import { computeSchedule } from '../src/engine/scheduler.js';
import { pauseState, pauseImpact, pausedRepeats } from '../src/engine/pause.js';
import { reconcile } from '../src/data/sync-reconcile.js';
import * as actions from '../src/state/live-actions.js';
import { buildTask } from '../src/data/idb-adapter.js';
import { checkMissedOccurrences } from '../src/utils/date-utils.js';

let passed = 0, failed = 0;
const assert = (condition, name) => {
  if (condition) { passed++; console.log(`  ok: ${name}`); } else { failed++; console.error(`  FAIL: ${name}`); }
};

// Monday 5 January 2026, local time
const at = (day, hour = 9, minute = 0) => new Date(2026, 0, day, hour, minute).toISOString();
const week = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  .map(d => [d, [{ start: '09:00', end: '17:00' }]]));
const settings = { work_windows: week, break_windows: {}, scheduling_horizon_days: 7 };

const tag = (id, extra = {}) => ({ id, name: id, color: '#000000', parent_tag_id: null, time_window_mode: 'none', ...extra });
const task = (id, extra = {}) => buildTask({ title: id, duration_hours: 1, priority: 0, ...extra }, id, at(5, 8));
const tags = [tag('uni'), tag('maths', { parent_tag_id: 'uni' }), tag('algebra', { parent_tag_id: 'maths' }), tag('home')];
const paused = (id, extra = {}, list = tags) => list.map(t => t.id === id ? { ...t, paused_at: at(5, 9), paused_until: null, ...extra } : t);
const dep = (a, b, type = 'hard') => ({ id: `${a}>${b}`, task_id: a, depends_on_id: b, type, created_at: at(5) });
const planned = (list, tagList, deps = [], now = at(5, 10), live = {}) =>
  new Set(computeSchedule(list, tagList, deps, settings, now, () => 'x', live).blocks.map(b => b.task_id));

console.log('What a pause covers');
{
  const list = [task('deep', { tag_ids: ['algebra'] }), task('other', { tag_ids: ['home'] })];
  const set = planned(list, paused('uni'));
  assert(!set.has('deep') && set.has('other'), 'A pause is inherited through several levels');

  const both = paused('maths', {}, paused('uni'));
  const resumed = both.map(t => t.id === 'uni' ? { ...t, paused_at: null } : t);
  assert(pauseState(resumed, list, [], at(5, 10)).tags.has('algebra') && !pauseState(resumed, list, [], at(5, 10)).tags.has('uni'),
    'A separately paused subtag stays paused when its parent resumes');

  const fixed = task('exam', { tag_ids: ['uni'], manual_schedule: { start: at(6, 10), end: at(6, 11) } });
  assert(!planned([fixed], paused('uni')).has('exam') && planned([fixed], tags).has('exam'), 'A fixed-time task leaves the plan too');

  const late = task('late', { tag_ids: ['uni'], deadline: new Date(2026, 3, 1).toISOString() });
  const out = computeSchedule([late], paused('uni'), [], settings, at(5, 10), () => 'x');
  assert(out.alerts.length === 0 && new Date(out.horizon_end) < new Date(2026, 1, 1), 'A paused deadline is silent and does not lengthen the horizon');
}

console.log('Freed hours');
{
  const windows = Object.fromEntries(Object.keys(week).map(d => [d, [{ start: '09:00', end: '17:00' }]]));
  const reserved = [tag('uni', { time_window_mode: 'manual', time_windows: windows, needs_dedicated_timeslot: true })];
  const list = [task('free')];
  assert(!planned(list, reserved).has('free'), 'Dedicated hours are closed to other tasks');
  assert(planned(list, paused('uni', {}, reserved)).has('free'), 'Pausing frees them');
  assert(computeSchedule(list, paused('uni', {}, reserved), [], settings, at(5, 10), () => 'x').tag_windows_computed.length === 0,
    'A paused tag gets no windows');
}

console.log('Waiting tasks');
{
  const list = [task('a', { tag_ids: ['uni'] }), task('b'), task('c'), task('d')];
  const deps = [dep('b', 'a'), dep('c', 'b'), dep('d', 'a', 'soft')];
  const state = pauseState(paused('uni'), list, deps, at(5, 10));
  assert(state.waiting.get('b') === 'a' && state.waiting.get('c') === 'b' && !state.held.has('d'), 'A chain waits; a soft link does not');
  const set = planned(list, paused('uni'), deps);
  assert(!set.has('b') && !set.has('c') && set.has('d'), 'Waiting tasks are not scheduled as if the first were done');

  const unlink = actions.unlinkDependency({ dependencies: deps }, 'b', 'a');
  assert(unlink.ops.length === 1 && unlink.ops[0].id === 'b>a' && unlink.ops[0].after === null, 'Unlink removes only that dependency');
}

console.log('Coming back');
{
  const daily = task('daily', {
    tag_ids: ['uni'],
    recurrence: { type: 'daily', interval: 1, accumulates: true, accumulation_cap: 5, next_occurrence: at(6, 9) }
  });
  const until = at(26, 0);
  const held = paused('uni', { paused_until: until });
  assert(!planned([daily], held, [], at(12, 10)).has('daily'), 'Nothing is planned during the pause');
  assert(planned([daily], held, [], at(26, 10)).has('daily'), 'It comes back by itself on the date');

  // The app was closed through the whole pause
  const rows = pausedRepeats([daily], held, [], at(26, 8));
  assert(rows.length === 20 && rows[0].id === 'daily:2026-01-06', 'Every repeat inside the pause gets a skipped row');
  const counted = checkMissedOccurrences(daily, at(26, 8), new Set(rows.map(r => r.id)));
  assert(counted.newAccumulatedCount === 0, 'The backlog is the same as before');
  assert(pausedRepeats([daily], held, rows, at(26, 8)).length === 0, 'Rows are written once');
  assert(checkMissedOccurrences(daily, at(26, 8)).newAccumulatedCount === 5, '(without the rows it would have hit the cap)');

  const resume = actions.resumeTag({ tags: paused('uni'), tasks: [daily], occurrences: [] }, 'uni', at(9, 10));
  assert(resume.ops.filter(o => o.collection === 'occurrences').length === 4 && resume.ops.at(-1).after.paused_at === null,
    'Resuming by hand writes what is owed first');

  const overdue = task('overdue', { deadline: at(10, 23, 59) });
  const moved = actions.moveDeadline({ tasks: [overdue] }, 'overdue', at(26, 10));
  assert(moved.ops[0].after.deadline === at(27, 23, 59), 'Moving an overdue deadline after a pause lands on tomorrow');
}

console.log('Pausing by hand');
{
  const list = [task('mine', { tag_ids: ['uni'] }), task('shared', { tag_ids: ['home', 'uni'] })];
  const impact = pauseImpact('uni', tags, list, at(5, 10));
  assert(impact.length === 1 && impact[0].id === 'shared', 'Only tasks whose main tag stays are asked about');
  const session = { id: 's', task_id: 'mine', item_key: 'mine', start: at(5, 9, 30), planned_end: at(5, 10, 30), end: null, status: 'provisional' };
  const state = { tags, tasks: list, dependencies: [], occurrences: [], sessions: [session] };
  const result = actions.pauseTag(state, 'uni', { choices: { shared: 'remove' } }, at(5, 10));
  const ended = result.ops.find(o => o.collection === 'work_sessions').after;
  assert(ended.status === 'confirmed' && ended.end === at(5, 10), 'A running session ends and keeps the time worked');
  assert(JSON.stringify(result.ops.find(o => o.id === 'shared').after.tag_ids) === '["home"]', 'Remove the tag removes only the paused one');
  assert(actions.adoptPlannedBlock({ ...state, tags: paused('uni'), sessions: [], events: [], plan: [{ task_id: 'mine', item_key: 'mine', start: at(5, 9), end: at(5, 11) }] }, at(5, 10)) === null,
    'A saved plan does not start a paused task');
}

console.log('Two devices');
{
  const daily = task('daily', {
    tag_ids: ['uni'],
    recurrence: { type: 'daily', interval: 1, accumulates: true, next_occurrence: at(6, 9) }
  });
  // The offline device counted the days as missed and was running the task
  const offline = { ...daily, accumulated_count: 3, recurrence: { ...daily.recurrence, next_occurrence: at(9, 9) } };
  const session = { id: 's', task_id: 'daily', item_key: 'x', start: at(8, 9), planned_end: at(8, 17), end: null, status: 'provisional' };
  const changes = reconcile({ tasks: [offline], tags: paused('uni'), dependencies: [], work_sessions: [session], occurrences: [] }, at(8, 12));
  assert(changes.find(c => c.collection === 'tasks').data.accumulated_count === 0, 'Once they sync, the backlog is as before the pause');
  assert(changes.filter(c => c.collection === 'occurrences').length === 3, 'with the skipped repeats recorded');
  assert(changes.find(c => c.collection === 'work_sessions').data.end === at(8, 12), 'and its running session ended');
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
