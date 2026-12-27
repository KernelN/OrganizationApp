/**
 * A routine's counters, worked out from its history instead of being added to.
 * Two devices that each finish a different repeat offline would overwrite each
 * other's total; their `occurrences` rows do not collide, so counting those is safe.
 *
 * `recurrence.base` is where counting starts: the values the routine had when it
 * was created, edited or first synced.
 */
import { advanceRecurrenceOccurrence, occurrenceId } from '../utils/date-utils.js';

/** Fields of `recurrence` that follow from history. */
export const DERIVED_FIELDS = ['iterations_completed', 'next_occurrence', 'last_occurrence'];

export function routineBase(task, now) {
  const rule = task.recurrence;
  return {
    iterations_completed: rule.iterations_completed || 0,
    accumulated_count: task.accumulated_count || 0,
    next_occurrence: rule.next_occurrence || task.created_at || new Date(now).toISOString(),
    at: new Date(now).toISOString()
  };
}

/** True when two recurrence objects describe the same repeat rule (ignoring derived counters and base). */
export function sameRecurrenceRule(a, b) {
  if (!a || !b) return a === b;
  const strip = rule => {
    const out = {};
    for (const key of Object.keys(rule).sort()) {
      if (key === 'base' || DERIVED_FIELDS.includes(key) || rule[key] === undefined) continue;
      out[key] = rule[key];
    }
    return out;
  };
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

/**
 * Whether an edited routine may keep counting from where it was: the same repeat
 * rule, and a next date the user did not move (date inputs drop the seconds).
 */
export function keepsBase(previous, next) {
  const minute = value => Math.floor(new Date(value).getTime() / 60000);
  return Boolean(previous?.base) && sameRecurrenceRule(previous, next)
    && (!next.next_occurrence || minute(next.next_occurrence) === minute(previous.next_occurrence));
}

/** Id of the row for one make-up session, the same on every device with the same backlog. */
export function catchupId(taskId, now, backlog) {
  return `${taskId}:catchup:${new Date(now).toISOString().slice(0, 10)}:${backlog}`;
}

/**
 * @param {Object} task - A routine with `recurrence.base`
 * @param {Array} occurrences - All occurrence rows
 * @param {Date|string} now
 * @returns {Object} The task with its counters recalculated
 */
export function deriveRoutine(task, occurrences, now) {
  const rule = task.recurrence;
  const base = rule?.base;
  if (!base) return task;

  const nowMs = new Date(now).getTime();
  const rows = occurrences.filter(o => o.task_id === task.id);
  const handled = new Set(rows.map(o => o.id));
  const recent = rows.filter(o => o.updated_at > base.at);
  const done = recent.filter(o => o.status === 'done');

  // Missed repeats and make-up sessions, in the order they happened, so the cap applies as it did
  const history = done.filter(o => o.id.includes(':catchup:')).map(o => ({ at: new Date(o.updated_at).getTime(), change: -1 }));
  let next = new Date(base.next_occurrence);
  for (let i = 0; i < 10000; i++) {
    const answered = handled.has(occurrenceId(task.id, rule, next));
    if (next.getTime() > nowMs && !answered) break;
    if (!answered) history.push({ at: next.getTime(), change: 1 });
    next = advanceRecurrenceOccurrence(next, rule);
  }

  let backlog = base.accumulated_count;
  for (const entry of history.sort((a, b) => a.at - b.at)) {
    if (entry.change < 0) backlog = Math.max(0, backlog - 1);
    else backlog = rule.accumulates ? Math.min(backlog + 1, rule.accumulation_cap || 5) : 0;
  }

  const completed = base.iterations_completed + done.length;
  const finished = Boolean(rule.max_repeats && completed >= rule.max_repeats && backlog === 0);
  const lastDone = done.map(o => o.updated_at).sort().pop();

  return {
    ...task,
    accumulated_count: backlog,
    status: finished ? 'completed' : task.status,
    completed_at: finished ? task.completed_at || lastDone || new Date(now).toISOString() : task.completed_at,
    recurrence: {
      ...rule,
      iterations_completed: completed,
      next_occurrence: next.toISOString(),
      ...(lastDone ? { last_occurrence: lastDone } : {})
    }
  };
}
