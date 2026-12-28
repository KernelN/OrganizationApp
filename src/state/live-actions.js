/**
 * What each button on the Now screen changes. Every action is a pure function of
 * the current state that returns `{ label, ops, repack }`, where each op replaces
 * one record. That keeps them testable and lets any of them be undone.
 *
 * `repack` is true when the action frees or takes time, so the plan should be
 * laid out again instead of keeping blocks where they were.
 */
import { advanceRecurrenceOccurrence, occurrenceId, formatDateISO, parseHHMMToMins, getDayName } from '../utils/date-utils.js';
import { runningSession, activeEvent, lightDay, creditedMs } from '../engine/live-day.js';
import { generateULID } from '../utils/ulid.js';
import { catchupId } from '../engine/routine-state.js';
import { pauseState, pausedRepeats, pausedSessions, subtree, pauseImpact, isOwnPaused } from '../engine/pause.js';

const MINUTE = 60000;
const ms = value => new Date(value).getTime();
const iso = value => new Date(value).toISOString();

const sessionOp = record => ({ collection: 'work_sessions', id: record.id, after: record });
const eventOp = record => ({ collection: 'day_events', id: record.id, after: record });
const taskOp = (task, changes, now) => ({ collection: 'tasks', id: task.id, after: { ...task, ...changes, updated_at: iso(now) } });
const occurrenceOp = (id, taskId, status, now) => ({
  collection: 'occurrences',
  id,
  after: { id, task_id: taskId, status, updated_at: iso(now) }
});

/** Ends the running session and the running meal or break, crediting what was done. */
function stopEverything(state, now) {
  const ops = [];
  const session = runningSession(state.sessions, ms(now));
  if (session) ops.push(sessionOp({ ...session, end: iso(now), status: 'confirmed' }));
  const event = activeEvent(state.events, ms(now));
  if (event) ops.push(eventOp({ ...event, end: iso(now) }));
  return ops;
}

/** Clears any ended provisional blocks so missed work disappears on fresh start / close day. */
function dismissUnanswered(state, now) {
  const nowMs = ms(now);
  return (state.sessions || [])
    .filter(s => s.status === 'provisional' && !s.end && ms(s.planned_end) <= nowMs)
    .map(s => sessionOp({ ...s, end: s.planned_end, status: 'skipped' }));
}

function newSession(block, start, plannedEnd) {
  return {
    id: generateULID(),
    task_id: block.task_id,
    item_key: block.item_key,
    start: iso(start),
    planned_end: iso(plannedEnd),
    end: null,
    status: 'provisional'
  };
}

/** Marks one item (a task, a routine repeat or a catch-up) as finished. */
function completeItem(state, taskId, itemKey, now) {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task) return [];
  const rule = task.recurrence;
  if (!rule) return [taskOp(task, { status: 'completed', completed_at: iso(now) }, now)];

  const isCatchup = itemKey.includes(':catchup:');
  const completed = (rule.iterations_completed || 0) + 1;
  const backlog = Math.max(0, (task.accumulated_count || 0) - (isCatchup ? 1 : 0));
  const finished = Boolean(rule.max_repeats && completed >= rule.max_repeats && backlog === 0);
  const recurrence = { ...rule, iterations_completed: completed, last_occurrence: iso(now) };
  const ops = [];

  if (isCatchup) ops.push(occurrenceOp(catchupId(task.id, now, task.accumulated_count || 0), task.id, 'done', now));
  const when = itemKey.split(':occ:')[1];
  if (when) {
    const id = occurrenceId(task.id, rule, when);
    ops.push(occurrenceOp(id, task.id, 'done', now));
    if (rule.next_occurrence && occurrenceId(task.id, rule, rule.next_occurrence) === id) {
      recurrence.next_occurrence = iso(advanceRecurrenceOccurrence(new Date(rule.next_occurrence), rule));
    }
  }
  ops.push(taskOp(task, {
    recurrence,
    accumulated_count: backlog,
    status: finished ? 'completed' : 'active',
    completed_at: finished ? iso(now) : null
  }, now));
  return ops;
}

/** A planned block has started: assume it is being followed. Returns null when it should not be. */
export function adoptPlannedBlock(state, now) {
  const nowMs = ms(now);
  if (runningSession(state.sessions, nowMs) || activeEvent(state.events, nowMs)) return null;
  if (lightDay(state.events, formatDateISO(now))?.closed) return null;
  const block = (state.plan || []).find(b => !b.kind && !b.is_locked && !b.is_current && ms(b.start) <= nowMs && ms(b.end) > nowMs);
  if (!block) return null;
  // Already answered for this stretch of time
  const seen = state.sessions.some(s => s.item_key === block.item_key
    && ms(s.start) < ms(block.end) && ms(s.end || s.planned_end) > ms(block.start));
  if (seen) return null;
  const task = state.tasks.find(t => t.id === block.task_id);
  if (!task || task.status !== 'active') return null;
  // A saved plan may still hold a task paused since
  if (pauseState(state.tags, state.tasks, state.dependencies, now).held.has(task.id)) return null;
  const session = { ...newSession(block, block.start, block.end), id: `plan:${block.item_key}:${iso(block.start)}` };
  return { label: 'Started', ops: [sessionOp(session)], repack: false };
}

/** Switches to the task of a planned block. */
export function startTask(state, block, now) {
  const length = Math.max(15 * MINUTE, ms(block.end) - ms(block.start));
  return {
    label: 'Started',
    ops: [...stopEverything(state, now), sessionOp(newSession(block, now, ms(now) + length))],
    repack: true
  };
}

/** Done, for a running or ended session, or a fixed appointment block. */
export function finishItem(state, { session, block }, now) {
  const ops = [];
  if (session && !session.end) {
    const end = Math.min(ms(now), ms(session.planned_end));
    ops.push(sessionOp({ ...session, end: iso(end), status: 'confirmed' }));
  }
  const source = session || block;
  ops.push(...completeItem(state, source.task_id, source.item_key, now));
  return { label: 'Done', ops, repack: true };
}

export function moreTime(state, session, minutes, now) {
  const ops = [];
  const task = state.tasks.find(t => t.id === session.task_id);
  const alreadyMs = creditedMs(state.sessions, session.item_key);
  let plannedTotalMs;

  if (ms(session.planned_end) > ms(now)) {
    const newEndMs = ms(session.planned_end) + minutes * MINUTE;
    plannedTotalMs = alreadyMs + Math.max(0, newEndMs - ms(session.start));
    ops.push(sessionOp({ ...session, planned_end: iso(newEndMs) }));
  } else {
    // The block had ended: count it, and carry on from now
    plannedTotalMs = alreadyMs + Math.max(0, ms(session.planned_end) - ms(session.start)) + minutes * MINUTE;
    ops.push(
      sessionOp({ ...session, end: session.planned_end, status: 'confirmed' }),
      sessionOp(newSession(session, now, ms(now) + minutes * MINUTE))
    );
  }

  // Keep the extra time in the estimate for one-off tasks so an interruption won't drop it
  const neededHours = Math.round((plannedTotalMs / 3600000) * 100) / 100;
  if (task && !task.recurrence && neededHours > (task.duration_hours || 0)) {
    ops.push(taskOp(task, { duration_hours: neededHours }, now));
  }

  return { label: `${minutes} more minutes`, ops, repack: true };
}

export function didNotStart(state, session, now) {
  return { label: "Back in the plan", ops: [sessionOp({ ...session, end: iso(now), status: 'skipped' })], repack: true };
}

/** "Not doing this": a routine repeat is skipped, anything else waits until tomorrow. */
export function notToday(state, { session, block }, now) {
  const source = session || block;
  const task = state.tasks.find(t => t.id === source.task_id);
  const ops = [];
  if (session && !session.end) {
    const worked = ms(now) - ms(session.start);
    ops.push(sessionOp({ ...session, end: iso(now), status: worked >= 5 * MINUTE ? 'confirmed' : 'skipped' }));
  }
  const when = source.item_key.split(':occ:')[1];
  if (task && when) {
    ops.push(occurrenceOp(occurrenceId(task.id, task.recurrence, when), task.id, 'skipped', now));
  } else if (task) {
    // Move past whichever day the block was scheduled on (today or a future day)
    const base = source.start && ms(source.start) > ms(now) ? new Date(source.start) : new Date(now);
    base.setHours(24, 0, 0, 0);
    ops.push(taskOp(task, { not_before: iso(base) }, now));
  }
  return { label: 'Not today', ops, repack: true };
}

function startEvent(state, now, minutes, fields, label) {
  const event = {
    id: generateULID(),
    date: formatDateISO(now),
    start: iso(now),
    end: iso(ms(now) + minutes * MINUTE),
    ...fields
  };
  return { label, ops: [...stopEverything(state, now), eventOp(event)], repack: true };
}

export function startMeal(state, meal, now) {
  const minutes = meal?.duration_minutes || 20;
  const title = meal?.name || 'Something to eat';
  return startEvent(state, now, minutes, { type: 'meal', meal_slot_id: meal?.id || null, title }, `${title} started`);
}

export function startBreak(state, minutes, now) {
  return startEvent(state, now, minutes, { type: 'break', title: 'Break' }, 'Break started');
}

export function somethingCameUp(state, { minutes, title }, now) {
  return startEvent(state, now, minutes, { type: 'exception', title: title || 'Something came up' }, 'Time set aside');
}

/** Lengthens or shortens the running meal, break or interruption. Zero finishes it. */
export function adjustEvent(state, event, minutes, now) {
  const end = minutes === 0
    ? ms(now)
    : minutes > 0
      ? Math.max(ms(now), ms(event.end)) + minutes * MINUTE
      : Math.max(ms(now), ms(event.end) + minutes * MINUTE);
  return { label: minutes === 0 ? 'Finished' : 'Time changed', ops: [eventOp({ ...event, end: iso(end) })], repack: true };
}

/** Work minutes left today, leaving out fixed appointments. */
export function workMinutesLeft(state, now) {
  const date = new Date(now);
  const nowMins = date.getHours() * 60 + date.getMinutes();
  const windows = state.settings?.work_windows?.[getDayName(date)] || [];
  const open = windows.reduce((sum, w) => sum + Math.max(0, parseHHMMToMins(w.end) - Math.max(nowMins, parseHHMMToMins(w.start))), 0);
  const fixed = (state.plan || [])
    .filter(b => b.is_locked && formatDateISO(b.start) === formatDateISO(date))
    .reduce((sum, b) => sum + Math.max(0, ms(b.end) - Math.max(ms(b.start), ms(now))) / MINUTE, 0);
  return Math.max(0, Math.round(open - fixed));
}

/** Today's repeats of routines are dropped without adding to their backlog. */
function skipTodaysRoutines(state, now) {
  const today = formatDateISO(now);
  const ids = new Map();
  for (const task of state.tasks) {
    const next = task.recurrence?.next_occurrence;
    if (task.status !== 'active' || !next || task.manual_schedule || formatDateISO(next) !== today) continue;
    ids.set(occurrenceId(task.id, task.recurrence, next), task.id);
  }
  for (const b of state.plan || []) {
    if (b.occurrence_id && !b.is_locked && formatDateISO(b.start) === today) ids.set(b.occurrence_id, b.task_id);
  }
  const handled = new Set((state.occurrences || []).map(o => o.id));
  return [...ids].filter(([id]) => !handled.has(id)).map(([id, taskId]) => occurrenceOp(id, taskId, 'skipped', now));
}

function lightEvent(state, now, type, share) {
  const base = workMinutesLeft(state, now);
  return {
    id: generateULID(),
    type,
    date: formatDateISO(now),
    start: iso(now),
    end: iso(now),
    base_minutes: base,
    budget_minutes: Math.round(base * share),
    closed: false
  };
}

/** "Start fresh from now": put the old plan away and plan about half of what is left. */
export function startFresh(state, now) {
  const restMinutes = state.settings?.break_pool?.typical_minutes || 15;
  const event = { ...lightEvent(state, now, 'fresh_start', 0.5), rest_until: iso(ms(now) + restMinutes * MINUTE) };
  return {
    label: "Okay. Here's the rest of today.",
    ops: [...stopEverything(state, now), ...dismissUnanswered(state, now), ...skipTodaysRoutines(state, now), eventOp(event)],
    repack: true
  };
}

/** Ends the short breather after "Start fresh from now" early. */
export function skipRest(state, now) {
  const current = lightDay(state.events, formatDateISO(now));
  if (!current || !current.rest_until) return null;
  return { label: 'Ready to start', ops: [eventOp({ ...current, rest_until: iso(now) })], repack: true };
}

export function makeLighter(state, now) {
  return { label: 'Made today lighter', ops: [eventOp(lightEvent(state, now, 'lighter', 0.6))], repack: true };
}

/** "A bit more" / "A bit less". */
export function changeFullness(state, direction, now) {
  const current = lightDay(state.events, formatDateISO(now));
  if (!current) return null;
  const budget = Math.max(0, current.budget_minutes + direction * Math.max(15, Math.round(current.base_minutes * 0.15)));
  return {
    label: direction > 0 ? 'A bit more' : 'A bit less',
    ops: [eventOp({ ...current, budget_minutes: budget, closed: false })],
    repack: true
  };
}

/** "That's it for today": a normal ending. */
export function closeDay(state, now) {
  const current = lightDay(state.events, formatDateISO(now)) || lightEvent(state, now, 'lighter', 0);
  return {
    label: "That's it for today.",
    ops: [
      ...stopEverything(state, now),
      ...dismissUnanswered(state, now),
      ...skipTodaysRoutines(state, now),
      eventOp({ ...current, budget_minutes: 0, closed: true })
    ],
    repack: true
  };
}

export function acknowledgeMorning(state, now) {
  const event = { id: generateULID(), type: 'morning_ack', date: formatDateISO(now), start: iso(now), end: iso(now) };
  return { label: 'Looks good', ops: [eventOp(event)], repack: false };
}

const rowOp = (collection, after, id = after.id) => ({ collection, id, after });

/** Skipped rows owed by pauses so far. Written before anything that changes what they cover. */
const owedRows = (state, now) => pausedRepeats(state.tasks, state.tags, state.occurrences, now).map(r => rowOp('occurrences', r));

/**
 * Pauses a tag and everything under it, or changes when it comes back.
 * @param {Object} [options]
 * @param {string|null} [options.until] - When it resumes by itself
 * @param {Object} [options.choices] - By task id, 'remove' to untag a task from
 *   another main tag instead of pausing it (the default)
 */
export function pauseTag(state, tagId, { until = null, choices = {} } = {}, now) {
  const tag = state.tags.find(t => t.id === tagId);
  if (!tag) return null;
  const covered = subtree(tagId, state.tags);
  const paused = {
    ...tag,
    paused_at: isOwnPaused(tag, now) ? tag.paused_at : iso(now),
    paused_until: until ? iso(until) : null,
    updated_at: iso(now)
  };
  const untagged = pauseImpact(tagId, state.tags, state.tasks, now)
    .filter(t => choices[t.id] === 'remove')
    .map(t => ({ ...t, tag_ids: t.tag_ids.filter(id => !covered.has(id)), updated_at: iso(now) }));

  const tags = state.tags.map(t => t.id === tagId ? paused : t);
  const tasks = state.tasks.map(t => untagged.find(u => u.id === t.id) || t);
  const { held } = pauseState(tags, tasks, state.dependencies, now);
  return {
    label: `${tag.name} paused`,
    ops: [
      ...owedRows(state, now),
      rowOp('tags', paused),
      ...untagged.map(t => rowOp('tasks', t)),
      ...pausedSessions(state.sessions, held, now).map(s => rowOp('work_sessions', s))
    ],
    repack: true
  };
}

export function resumeTag(state, tagId, now) {
  const tag = state.tags.find(t => t.id === tagId);
  if (!tag?.paused_at) return null;
  return {
    label: `${tag.name} resumed`,
    ops: [...owedRows(state, now), rowOp('tags', { ...tag, paused_at: null, paused_until: null, updated_at: iso(now) })],
    repack: true
  };
}

/** Removes the one dependency that keeps a task waiting for a paused one. */
export function unlinkDependency(state, taskId, prereqId) {
  const links = state.dependencies.filter(d => d.task_id === taskId && d.depends_on_id === prereqId && d.type === 'hard');
  if (!links.length) return null;
  return { label: 'Unlinked', ops: links.map(d => rowOp('dependencies', null, d.id)), repack: true };
}

/** Moves a deadline one day later. */
export function moveDeadline(state, taskId, now) {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task?.deadline) return null;
  const next = new Date(task.deadline);
  next.setDate(next.getDate() + 1);
  return { label: 'Deadline moved a day', ops: [taskOp(task, { deadline: iso(next) }, now)], repack: true };
}
