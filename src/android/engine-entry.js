/**
 * The shared engine as the phone runs it: records in, changes and what the
 * native screens show out.
 * Built into one script for QuickJS by `npm run build:android`.
 */
import { computeSchedule } from '../engine/scheduler.js';
import { describeNow, diffPlans, suggestMeal, breakMinutesTaken } from '../engine/live-day.js';
import * as actions from '../state/live-actions.js';
import { pauseState, pausedRepeats, pausedSessions } from '../engine/pause.js';
import { planRoom } from '../engine/make-room.js';
import { generateULID } from '../utils/ulid.js';
import { checkMissedOccurrences, formatDateISO, getDayName, getDayOfWeekIndex, parseHHMMToMins } from '../utils/date-utils.js';
import { DEFAULT_SETTINGS, DEFAULT_MEAL_SLOTS, buildTask, editTask } from '../data/idb-adapter.js';
import { phoneSync } from './phone-sync.js';

const COLLECTIONS = ['tasks', 'tags', 'dependencies', 'time_logs', 'work_sessions', 'day_events', 'meal_slots', 'occurrences'];
const DAYS_SHOWN = 7;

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
  tags: data.tags,
  dependencies: data.dependencies,
  sessions: data.work_sessions,
  events: data.day_events,
  occurrences: data.occurrences,
  mealSlots: data.meal_slots,
  settings: data.settings,
  plan: blocks
});

/** Applies ops to the records in hand; a null `after` removes. Returns what undoes them. */
function apply(data, ops) {
  const undo = [];
  for (const op of ops) {
    const list = data[op.collection];
    const index = list.findIndex(r => r.id === op.id);
    undo.unshift({ collection: op.collection, id: op.id, data: index === -1 ? null : list[index] });
    if (!op.after) {
      if (index !== -1) list.splice(index, 1);
    } else if (index === -1) list.push(op.after);
    else list[index] = op.after;
  }
  return undo;
}

const taskOp = task => ({ collection: 'tasks', id: task.id, after: task });
const findTask = (data, id) => data.tasks.find(t => t.id === id);

/**
 * Answering for a block that has ended: the same task may already have been picked
 * up again since, and that second session must not be asked about too.
 */
function answering(result, session, data, now) {
  if (!result) return result;
  const others = closeSessions(data, session.task_id, 'skipped', now)
    .filter(op => op.id !== session.id && !result.ops.some(o => o.id === op.id));
  return { ...result, ops: [...others, ...result.ops] };
}

/** Ends work in progress or unanswered prompts on a task completed or removed. */
const closeSessions = (data, taskId, status, now) => data.work_sessions
  .filter(s => s.task_id === taskId && !s.end && s.status !== 'skipped')
  .map(s => ({ collection: 'work_sessions', id: s.id, after: { ...s, end: s.planned_end < now ? s.planned_end : now, status } }));

/**
 * What each button on the phone does. Each returns `{ label, ops, repack }` or
 * null; the day's buttons are the web's own actions.
 */
function actionFor(name, args, data, blocks, view, now) {
  const state = liveState(data, blocks);
  const session = data.work_sessions.find(s => s.id === args.session_id);
  const event = data.day_events.find(e => e.id === args.event_id);
  const block = args.item_key ? { task_id: args.task_id, item_key: args.item_key, start: args.start, end: args.end } : null;

  switch (name) {
    case 'done': {
      if (session) {
        const done = actions.finishItem(state, { session }, now);
        return findTask(data, session.task_id)?.recurrence ? done : answering(done, session, data, now);
      }
      if (block) return actions.finishItem(state, { block }, now);
      // The widget's button: what is running, or with nothing running the next task
      const { current, upNext } = view;
      const target = current && !current.kind ? current : upNext.find(b => !b.kind);
      if (!target) return null;
      const running = data.work_sessions.find(s => s.id === target.session_id);
      return actions.finishItem(state, running ? { session: running } : { block: target }, now);
    }
    case 'moreTime': return session && answering(actions.moreTime(state, session, 15, now), session, data, now);
    case 'didNotStart': return session && answering(actions.didNotStart(state, session, now), session, data, now);
    case 'notToday': return (session || block) && actions.notToday(state, session ? { session } : { block }, now);
    case 'startTask': return block && actions.startTask(state, block, now);
    case 'startMeal': return actions.startMeal(state, data.meal_slots.find(m => m.id === args.meal_id) || null, now);
    case 'startBreak': return actions.startBreak(state, data.settings.break_pool?.typical_minutes || 15, now);
    case 'cameUp': return actions.somethingCameUp(state, { minutes: args.minutes, title: args.title }, now);
    case 'adjustEvent': return event && actions.adjustEvent(state, event, args.minutes, now);
    case 'skipRest': return actions.skipRest(state, now);
    // From the "it's over" notification of a meal, break or interruption
    case 'extendEvent': {
      if (!event) return null;
      const longer = actions.adjustEvent(state, event, args.minutes, now);
      const begun = data.work_sessions.filter(s => !s.end && s.status === 'provisional' && s.start >= event.end);
      return { ...longer, ops: [...begun.map(s => ({ collection: 'work_sessions', id: s.id, after: { ...s, end: s.start, status: 'skipped' } })), ...longer.ops] };
    }
    case 'startNext': {
      if (view.current) return null;
      const next = view.upNext.find(b => !b.kind);
      return next ? actions.startTask(state, next, now) : null;
    }
    case 'startFresh': return actions.startFresh(state, now);
    case 'makeLighter': return actions.makeLighter(state, now);
    case 'changeFullness': return actions.changeFullness(state, args.direction, now);
    case 'closeDay': return actions.closeDay(state, now);
    case 'lookGood': return actions.acknowledgeMorning(state, now);
    case 'moveDeadline': return actions.moveDeadline(state, args.task_id, now);
    case 'unlink': return actions.unlinkDependency(state, args.task_id, args.depends_on_id);
    case 'makeRoom': return actions.applyMakeRoom(state, args, now);
    case 'cancelEvent': return actions.cancelEvent(state, args.event_id, now);

    case 'addTask': {
      const task = buildTask({ title: args.title, priority: 0, duration_hours: args.minutes ? args.minutes / 60 : null, tag_ids: args.tag_id ? [args.tag_id] : [] }, generateULID(), now);
      const paused = pauseState(data.tags, [task], [], now).tasks.has(task.id);
      return { label: paused ? 'Added. It is paused with its tag' : 'Added', ops: [taskOp(task)], repack: false };
    }
    case 'saveTask': {
      const task = findTask(data, args.id);
      if (!task) return null;
      const duration = args.minutes ? args.minutes / 60 : (task.recurrence || task.manual_schedule ? task.duration_hours : null);
      const changes = { title: args.title, priority: args.priority, duration_hours: duration, deadline: args.deadline || null };
      if (task.manual_schedule?.start && duration) {
        const end = new Date(ms(task.manual_schedule.start) + duration * 3600000).toISOString();
        changes.manual_schedule = { ...task.manual_schedule, end };
      }
      return { label: 'Saved', ops: [taskOp(editTask(task, changes, now))], repack: false };
    }
    case 'completeTask': {
      const task = findTask(data, args.id);
      if (!task) return null;
      const key = !task.recurrence ? task.id
        : task.accumulated_count > 0 ? `${task.id}:catchup:1`
          : `${task.id}:occ:${task.recurrence.next_occurrence || now}`;
      const done = actions.finishItem(state, { block: { task_id: task.id, item_key: key } }, now);
      const closed = closeSessions(data, task.id, 'confirmed', now)
        .filter(op => !task.recurrence || data.work_sessions.find(s => s.id === op.id)?.item_key === key);
      return { ...done, ops: [...closed, ...done.ops] };
    }
    case 'deleteTask': {
      const remove = (collection, list) => list.map(r => ({ collection, id: r.id, after: null }));
      return {
        label: 'Task deleted',
        ops: [
          ...closeSessions(data, args.id, 'skipped', now),
          ...remove('dependencies', data.dependencies.filter(d => d.task_id === args.id || d.depends_on_id === args.id)),
          ...remove('time_logs', data.time_logs.filter(l => l.task_id === args.id)),
          ...remove('tasks', data.tasks.filter(t => t.id === args.id))
        ],
        repack: true
      };
    }
    default: throw new Error(`Unknown action: ${name}`);
  }
}

const ms = value => new Date(value).getTime();
// An alarm can arrive a little late
const same = (a, b) => Math.abs(ms(a) - ms(b)) < 60000;

/** The next moment something starts or ends, for the phone to wake up at. */
function nextWake(data, schedule, now) {
  const nowMs = ms(now);
  const times = [
    ...(schedule.blocks || []).filter(b => !b.kind).flatMap(b => [b.start, b.end]),
    ...data.work_sessions.filter(s => !s.end && s.status !== 'skipped').map(s => s.planned_end),
    ...data.day_events.filter(e => e.type === 'meal' || e.type === 'break' || e.type === 'exception').map(e => e.end)
  ].map(ms).filter(t => t > nowMs);
  // Refresh widgets at the start of the next local day so Morning view and Today lists roll over offline
  const nextDay = new Date(now);
  nextDay.setHours(24, 1, 0, 0);
  times.push(nextDay.getTime());
  return new Date(Math.min(...times)).toISOString();
}

/**
 * What to say when the phone wakes at `at`, judged from how things stand now, so
 * something already answered says nothing.
 */
function noticeFor(data, schedule, at, now) {
  const blocks = schedule.blocks || [];
  const title = id => findTask(data, id)?.title || 'Task';
  const open = data.work_sessions.filter(s => !s.end && s.status !== 'skipped');
  const running = open.find(s => ms(s.start) <= ms(now) && ms(s.planned_end) > ms(now));
  const current = running && { title: title(running.task_id), end: running.planned_end };

  const over = data.day_events.find(e => (e.type === 'meal' || e.type === 'break' || e.type === 'exception') && same(e.end, at) && ms(e.end) <= ms(now));
  if (over) return { type: 'timer', title: over.title, event_id: over.id, next: current || null };

  const ended = open.find(s => same(s.planned_end, at) && ms(s.planned_end) <= ms(now));
  if (ended) return { type: 'ended', title: title(ended.task_id), session_id: ended.id, next: current || null };

  const fixed = blocks.find(b => b.is_locked && !b.kind && same(b.start, at));
  if (fixed) return { type: 'appointment', title: title(fixed.task_id), end: fixed.end };

  if (running && same(running.start, at)) return { type: 'started', title: title(running.task_id), session_id: running.id, end: running.planned_end };
  return null;
}

/** The meal, break or interruption running now, shown as a countdown. */
function timerNow(data, now) {
  const event = data.day_events.find(e => (e.type === 'meal' || e.type === 'break' || e.type === 'exception') && ms(e.start) <= ms(now) && ms(e.end) > ms(now));
  return event ? { event_id: event.id, title: event.title, end: event.end } : null;
}

/** Everything the native screens and widgets show. */
function screens(data, schedule, now) {
  const nowMs = new Date(now).getTime();
  const today = formatDateISO(now);
  const day = getDayOfWeekIndex(new Date(now));
  const now_ = describeNow(schedule, { sessions: data.work_sessions, events: data.day_events }, now);

  const item = block => {
    if (!block) return null;
    const task = block.kind ? null : findTask(data, block.task_id);
    return {
      title: block.kind ? block.title : task?.title || 'Task',
      icon: block.icon || '',
      kind: block.kind || '',
      color: task?.color || '',
      start: block.start,
      end: block.end,
      task_id: block.task_id,
      item_key: block.item_key || '',
      session_id: block.session_id || '',
      event_id: block.event_id || '',
      locked: Boolean(block.is_locked),
      current: Boolean(block.is_current)
    };
  };

  const blocks = [...(schedule.blocks || [])].sort((a, b) => new Date(a.start) - new Date(b.start));
  const days = [];
  for (let n = 0; n < DAYS_SHOWN; n++) {
    const date = new Date(now);
    date.setDate(date.getDate() + n);
    const key = formatDateISO(date);
    days.push({ date: key, items: blocks.filter(b => b.listed !== false && formatDateISO(b.start) === key && new Date(b.end).getTime() > nowMs).map(item) });
  }

  let morning = null;
  if (now_.morning) {
    const work = now_.blocks.filter(b => !b.kind);
    const windows = data.settings.work_windows?.[getDayName(new Date(now))] || [];
    const open = windows.reduce((sum, w) => sum + Math.max(0, parseHHMMToMins(w.end) - parseHHMMToMins(w.start)), 0);
    const planned = work.reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)) / 60000, 0);
    const share = open ? planned / open : 0;
    morning = {
      first: item(work[0] || now_.blocks[0]),
      fullness: share >= 0.85 ? 'A full day' : share >= 0.5 ? 'A steady day' : 'A light day',
      minutes: Math.round(planned),
      fixed: now_.blocks.filter(b => b.is_locked).map(item),
      meals: now_.blocks.filter(b => b.kind === 'meal').map(item)
    };
  }

  const pause = pauseState(data.tags, data.tasks, data.dependencies, now);
  const question = now_.question && findTask(data, now_.question.task_id);
  const late = (schedule.alerts || [])
    .filter(a => a.level === 'red')
    .map(a => findTask(data, a.task_id))
    .filter((t, i, list) => t && t.deadline && formatDateISO(t.deadline) <= today && list.indexOf(t) === i)
    .slice(0, 2);
  const suggested = suggestMeal(data.meal_slots, data.day_events, nowMs);
  const pool = data.settings.break_pool;

  return {
    now: {
      current: item(now_.current),
      upcoming: now_.blocks.filter(b => b !== now_.current).map(item),
      question: question ? { session_id: now_.question.id, title: question.title, until: now_.question.planned_end } : null,
      morning,
      light: now_.light ? { closed: Boolean(now_.light.closed) } : null,
      late: late.map(t => ({ task_id: t.id, title: t.title, recurring: Boolean(t.recurrence) })),
      breaks: pool && (pool.days || []).includes(day)
        ? { used: Math.round(breakMinutesTaken(data.day_events, today)), total: pool.minutes_per_day }
        : null
    },
    meals: data.meal_slots.filter(m => (m.days || []).includes(day)).map(m => ({
      id: m.id, name: m.name, icon: m.icon || '', minutes: m.duration_minutes, suggested: m.id === suggested?.id
    })),
    days,
    tasks: data.tasks.filter(t => t.status === 'active').map(t => ({
      id: t.id,
      title: t.title,
      color: t.color || '',
      minutes: t.duration_hours ? Math.round(t.duration_hours * 60) : 0,
      priority: t.priority || 0,
      deadline: t.deadline || '',
      tag_ids: t.tag_ids || [],
      recurring: Boolean(t.recurrence),
      locked: Boolean(t.manual_schedule),
      paused: pause.tasks.has(t.id),
      waiting_id: pause.waiting.get(t.id) || '',
      waiting_for: findTask(data, pause.waiting.get(t.id))?.title || ''
    })),
    tags: data.tags.filter(t => !t.archived).map(t => ({ id: t.id, name: t.name, color: t.color || '', paused: pause.tags.has(t.id) }))
  };
}

/**
 * @param {string} json - { records: {collection: [...]}, settings, previous: blocks[], action: {name, args}|null, fired: time|null, now }
 * @returns {string} - { ops, plan, view, change: {label, moved, undo}|null, alerts: {wake, notice, timer, open} }
 */
function run(json) {
  const { records, settings, previous = [], action, fired, now } = JSON.parse(json);
  const data = { settings };
  for (const name of COLLECTIONS) data[name] = records[name] || [];

  const ops = [];

  // What a pause covers, perhaps one made on another device: its repeats are not
  // missed, and work on it ends
  const { held } = pauseState(data.tags, data.tasks, data.dependencies, now);
  const settled = [
    ...pausedRepeats(data.tasks, data.tags, data.occurrences, now).map(r => ({ collection: 'occurrences', id: r.id, after: r })),
    ...pausedSessions(data.work_sessions, held, now).map(s => ({ collection: 'work_sessions', id: s.id, after: s }))
  ];
  apply(data, settled);
  ops.push(...settled);

  // Repeats that went by unanswered, as the web app counts them when it opens
  const handled = new Set(data.occurrences.map(o => o.id));
  for (const task of data.tasks) {
    if (!task.recurrence || task.status !== 'active') continue;
    const { missedCount, advanced, newNextOccurrence, newAccumulatedCount } = checkMissedOccurrences(task, now, handled);
    if (missedCount === 0 && !advanced) continue;
    const after = { ...task, accumulated_count: newAccumulatedCount, recurrence: { ...task.recurrence, next_occurrence: newNextOccurrence }, updated_at: now };
    const op = taskOp(after);
    apply(data, [op]);
    ops.push(op);
  }

  // A block that has started is assumed to be followed, as on the web. It is looked for
  // in the saved plan first: a fresh one starts no earlier than now.
  const adopt = blocks => {
    const result = actions.adoptPlannedBlock(liveState(data, blocks), now);
    if (!result) return false;
    apply(data, result.ops);
    ops.push(...result.ops);
    return true;
  };
  const adopted = adopt(previous);
  let schedule = plan(data, now, previous);
  if (!adopted && adopt(schedule.blocks)) schedule = plan(data, now, schedule.blocks);

  let change = null;
  if (action) {
    const view = describeNow(schedule, { sessions: data.work_sessions, events: data.day_events }, now);
    const result = actionFor(action.name, action.args || {}, data, schedule.blocks, view, now);
    if (result) {
      const before = schedule.blocks;
      const undo = apply(data, result.ops);
      ops.push(...result.ops);
      schedule = plan(data, now, result.repack ? [] : before);
      change = {
        label: result.label,
        moved: diffPlans(before, schedule.blocks, now).map(m => ({ title: findTask(data, m.task_id)?.title || 'Task', to: m.to })),
        undo
      };
    }
  }

  return JSON.stringify({
    ops,
    plan: schedule.blocks,
    view: screens(data, schedule, now),
    change,
    alerts: {
      wake: nextWake(data, schedule, now),
      notice: fired ? noticeFor(data, schedule, fired, now) : null,
      timer: timerNow(data, now),
      // Sessions still waiting for an answer, so an answered notification can be taken down
      open: data.work_sessions.filter(s => !s.end && s.status !== 'skipped').map(s => s.id)
    },
    utcOffsetMinutes: -new Date(now).getTimezoneOffset()
  });
}

/** What a new install starts with, the same as on the web. */
function defaults() {
  return JSON.stringify({ settings: DEFAULT_SETTINGS, meals: DEFAULT_MEAL_SLOTS });
}

/**
 * @param {Object} host - load, save, push, pull
 * @param {'capture'|'sync'|'link'|'unlink'} task - `capture` notes local changes without the network
 */
async function sync(host, task, userId) {
  const engine = phoneSync(host);
  if (task === 'capture') await engine.capture();
  else if (task === 'link') await engine.link(userId, 'merge');
  else if (task === 'unlink') await engine.unlink();
  else await engine.sync();
  return JSON.stringify({ pending: await engine.pending() });
}

/**
 * Evaluates "Help me make room" options without mutating anything.
 * @param {string} json - { records, settings, minutes, title, now }
 */
function room(json) {
  const { records, settings, minutes, title = '', now } = JSON.parse(json);
  const data = { settings };
  for (const name of COLLECTIONS) data[name] = records[name] || [];
  return JSON.stringify(planRoom({
    tasks: data.tasks,
    tags: data.tags,
    dependencies: data.dependencies,
    settings: data.settings,
    live: {
      sessions: data.work_sessions,
      events: data.day_events,
      mealSlots: data.meal_slots,
      breakPool: settings.break_pool,
      handled: data.occurrences.map(o => o.id)
    },
    now,
    minutes,
    title
  }));
}

globalThis.cronograma = { run, defaults, sync, room };
