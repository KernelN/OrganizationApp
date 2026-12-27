/**
 * The shared engine as the phone runs it: records in, changes and "what now" out.
 * Built into one script for QuickJS by `npm run build:android`.
 */
import { computeSchedule } from '../engine/scheduler.js';
import { describeNow } from '../engine/live-day.js';
import * as actions from '../state/live-actions.js';
import { generateULID } from '../utils/ulid.js';

const COLLECTIONS = ['tasks', 'tags', 'dependencies', 'work_sessions', 'day_events', 'meal_slots', 'occurrences'];

function plan(data, now, previousBlocks) {
  const settings = data.settings;
  return computeSchedule(data.tasks, data.tags, data.dependencies, settings, now, generateULID, {
    sessions: data.work_sessions,
    events: data.day_events,
    mealSlots: data.meal_slots,
    breakPool: settings.break_pool,
    handled: data.occurrences.map(o => o.id),
    previousBlocks
  });
}

const liveState = (data, blocks) => ({
  tasks: data.tasks,
  sessions: data.work_sessions,
  events: data.day_events,
  occurrences: data.occurrences,
  mealSlots: data.meal_slots,
  settings: data.settings,
  plan: blocks
});

function apply(data, ops) {
  for (const op of ops) {
    const list = data[op.collection];
    const index = list.findIndex(r => r.id === op.id);
    if (index === -1) list.push(op.after);
    else list[index] = op.after;
  }
}

/**
 * @param {string} json - { records: {collection: [...]}, settings, action: null|'done', now }
 * @returns {string} - { ops, current, next }
 */
function run(json) {
  const { records, settings, action, now } = JSON.parse(json);
  const data = { settings };
  for (const name of COLLECTIONS) data[name] = records[name] || [];

  const ops = [];
  const perform = result => {
    if (!result) return false;
    apply(data, result.ops);
    ops.push(...result.ops);
    return true;
  };

  let schedule = plan(data, now, []);
  // A block that has started is assumed to be followed, as on the web
  if (perform(actions.adoptPlannedBlock(liveState(data, schedule.blocks), now))) schedule = plan(data, now, schedule.blocks);

  const view = () => describeNow(schedule, { sessions: data.work_sessions, events: data.day_events }, now);
  if (action === 'done') {
    const { current, upNext } = view();
    // With nothing running, Done finishes the next task
    const block = current && !current.kind ? current : upNext.find(b => !b.kind);
    if (block) {
      const session = data.work_sessions.find(s => s.id === block.session_id);
      perform(actions.finishItem(liveState(data, schedule.blocks), session ? { session } : { block }, now));
      schedule = plan(data, now, []);
    }
  }

  const title = block => block && (block.kind ? block.title : data.tasks.find(t => t.id === block.task_id)?.title || 'Task');
  const brief = block => (block ? { title: title(block), start: block.start, end: block.end } : null);
  const { current, upNext } = view();
  return JSON.stringify({ ops, current: brief(current), next: brief(upNext[0]), utcOffsetMinutes: -new Date(now).getTimezoneOffset() });
}

globalThis.cronograma = { run };
