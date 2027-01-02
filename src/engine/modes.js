/**
 * Modes and Paused Days (pure engine helpers; no browser or storage APIs).
 *
 * Built-in modes:
 *   - 'normal': default everyday schedule
 *   - 'paused': Full Pause / Paused Day (zero work slots, silence meals & breaks,
 *               skip non-locked routines with no backlog, keep locked appointments)
 *
 * Custom modes (stored in `settings.modes`):
 *   { id, name, icon, color, silence_meals, silence_breaks, work_windows }
 *
 * Active mode resolution on any dateStr (local YYYY-MM-DD):
 *   1. Scheduled `day_events` with `type === 'mode_schedule'` covering `dateStr`
 *      (`paused` wins over custom modes if overlapping; else latest entry wins).
 *   2. Manual `settings.active_mode` (`{ mode_id, activated_at, until_date }`)
 *      from its activation day up to (exclusive) `until_date`, or indefinitely.
 *   3. Default: 'normal'.
 */
import { advanceRecurrenceOccurrence, formatDateISO, occurrenceId, parseISOToLocalDate } from '../utils/date-utils.js';

export const NORMAL_MODE_ID = 'normal';
export const PAUSED_MODE_ID = 'paused';

const EMPTY_WORK_WINDOWS = Object.freeze({
  monday: [], tuesday: [], wednesday: [], thursday: [], friday: [], saturday: [], sunday: []
});

export const NORMAL_MODE = Object.freeze({
  id: NORMAL_MODE_ID,
  name: 'Normal',
  icon: '☀️',
  color: '#6366F1',
  builtin: true,
  silence_meals: false,
  silence_breaks: false,
  work_windows: null
});

export const PAUSED_MODE = Object.freeze({
  id: PAUSED_MODE_ID,
  name: 'Full Pause',
  icon: '⏸️',
  color: '#64748B',
  builtin: true,
  silence_meals: true,
  silence_breaks: true,
  work_windows: EMPTY_WORK_WINDOWS
});

const ms = value => new Date(value).getTime();

/** All modes: built-in Normal & Full Pause followed by user-defined custom modes. */
export function allModes(settings = {}) {
  const custom = Array.isArray(settings?.modes)
    ? settings.modes.filter(m => m && m.id && m.id !== NORMAL_MODE_ID && m.id !== PAUSED_MODE_ID)
    : [];
  return [NORMAL_MODE, PAUSED_MODE, ...custom];
}

/** Custom user-defined modes only. */
export function customModes(settings = {}) {
  return allModes(settings).filter(m => !m.builtin);
}

/** Looks up a mode by id, falling back to Normal. */
export function getModeById(modeId, settings = {}) {
  if (!modeId || modeId === NORMAL_MODE_ID) return NORMAL_MODE;
  if (modeId === PAUSED_MODE_ID) return PAUSED_MODE;
  const found = (settings?.modes || []).find(m => m && m.id === modeId);
  return found || NORMAL_MODE;
}

/** Normalizes a mode_schedule event's inclusive [start_date, end_date]. */
export function scheduleRangeOf(event) {
  if (!event || event.type !== 'mode_schedule') return null;
  const start = event.start_date || event.date || (event.start ? formatDateISO(event.start) : null);
  if (!start) return null;
  const end = event.end_date || start;
  return start <= end ? { start, end } : { start: end, end: start };
}

/** All mode_schedule events covering `dateStr`. */
export function modeSchedulesOn(dateStr, events = []) {
  const matches = [];
  for (const e of events || []) {
    if (e.type !== 'mode_schedule') continue;
    const range = scheduleRangeOf(e);
    if (range && dateStr >= range.start && dateStr <= range.end) {
      matches.push(e);
    }
  }
  return matches;
}

/**
 * Resolves the active mode for a given local YYYY-MM-DD date.
 * @returns {{ mode: Object, event: Object|null, label: string, source: 'schedule'|'manual'|'default', until_date: string|null }}
 */
export function modeForDate(dateStr, settings = {}, events = [], now = new Date().toISOString()) {
  const matches = modeSchedulesOn(dateStr, events);
  if (matches.length > 0) {
    const sortLatest = (a, b) => String(a.start || a.id || '').localeCompare(String(b.start || b.id || ''));
    const pausedMatches = matches.filter(e => e.mode_id === PAUSED_MODE_ID).sort(sortLatest);
    const chosen = pausedMatches.length > 0
      ? pausedMatches[pausedMatches.length - 1]
      : [...matches].sort(sortLatest)[matches.length - 1];
    const mode = getModeById(chosen.mode_id, settings);
    return {
      mode,
      event: chosen,
      label: (chosen.title || '').trim() || (mode.id === PAUSED_MODE_ID ? 'Paused day' : mode.name),
      source: 'schedule',
      until_date: scheduleRangeOf(chosen)?.end || null
    };
  }

  const manual = settings?.active_mode;
  if (manual && manual.mode_id && manual.mode_id !== NORMAL_MODE_ID) {
    const known = manual.mode_id === PAUSED_MODE_ID || (settings?.modes || []).some(m => m && m.id === manual.mode_id);
    if (known) {
      const activatedDay = manual.activated_at ? formatDateISO(new Date(manual.activated_at)) : formatDateISO(new Date(now));
      const until = manual.until_date || null;
      if (dateStr >= activatedDay && (!until || dateStr < until)) {
        const mode = getModeById(manual.mode_id, settings);
        return {
          mode,
          event: null,
          label: mode.name,
          source: 'manual',
          until_date: until
        };
      }
    }
  }

  return {
    mode: NORMAL_MODE,
    event: null,
    label: NORMAL_MODE.name,
    source: 'default',
    until_date: null
  };
}

/** True when `dateStr` is in Full Pause (paused day or full app pause). */
export function isPausedDate(dateStr, settings = {}, events = [], now = new Date().toISOString()) {
  return modeForDate(dateStr, settings, events, now).mode.id === PAUSED_MODE_ID;
}

/** Effective mode for today. */
export function todayModeInfo(settings = {}, events = [], now = new Date().toISOString()) {
  return modeForDate(formatDateISO(new Date(now)), settings, events, now);
}

/**
 * Work windows for a specific local date, accounting for Paused Days and
 * optional per-mode work_windows overrides.
 */
export function dayWorkWindowsForDate(dateStr, dayName, settings = {}, events = [], now = new Date().toISOString()) {
  const { mode } = modeForDate(dateStr, settings, events, now);
  if (mode.id === PAUSED_MODE_ID) return [];
  if (mode.work_windows && typeof mode.work_windows === 'object') {
    return mode.work_windows[dayName] || [];
  }
  return (settings?.work_windows || {})[dayName] || [];
}

/**
 * Modes a tag belongs to (subtags inherit from their nearest ancestor with explicit `modes`).
 * Root tags without explicit `modes` default to `['normal']`.
 */
export function effectiveTagModes(tagId, tags = []) {
  const byId = new Map((tags || []).map(t => [t.id, t]));
  const seen = new Set();
  for (let tag = byId.get(tagId); tag && !seen.has(tag.id); tag = byId.get(tag.parent_tag_id)) {
    seen.add(tag.id);
    if (Array.isArray(tag.modes) && tag.modes.length > 0) {
      return [...tag.modes];
    }
  }
  return [NORMAL_MODE_ID];
}

/**
 * Modes a task belongs to:
 *   - Explicit non-empty `task.modes` wins (lets users include or exclude individual tasks).
 *   - Otherwise inherits the union of its tags' effective modes.
 *   - Untagged tasks with no override default to `['normal']`.
 */
export function effectiveTaskModes(task, tags = []) {
  if (Array.isArray(task?.modes) && task.modes.length > 0) {
    return [...task.modes];
  }
  const tagIds = Array.isArray(task?.tag_ids) ? task.tag_ids : [];
  if (tagIds.length > 0) {
    const byId = new Map((tags || []).map(t => [t.id, t]));
    const union = new Set();
    for (const tid of tagIds) {
      if (!byId.has(tid)) continue;
      for (const m of effectiveTagModes(tid, tags)) union.add(m);
    }
    if (union.size > 0) return [...union];
  }
  return [NORMAL_MODE_ID];
}

/** True if `tag` is active in `modeId`. Nothing is active in Full Pause. */
export function isTagActiveInMode(tag, modeId, tags = []) {
  if (!tag || modeId === PAUSED_MODE_ID) return false;
  return effectiveTagModes(tag.id, tags).includes(modeId);
}

/** True if `task` is active in `modeId`. Nothing is active in Full Pause. */
export function isTaskActiveInMode(task, modeId, tags = []) {
  if (!task || modeId === PAUSED_MODE_ID) return false;
  return effectiveTaskModes(task, tags).includes(modeId);
}

/**
 * Mode IDs reachable from `now` onward. Used before Phase 0 to detect tasks
 * held indefinitely by an indefinite manual mode (e.g. Full Pause or Vacation
 * with no return date) so their deadlines stay silent and don't lengthen the horizon.
 */
export function reachableModesFrom(settings = {}, events = [], now = new Date().toISOString()) {
  const todayStr = formatDateISO(new Date(now));
  const modes = new Set();
  const manual = settings?.active_mode;
  const isManualActive = Boolean(
    manual && manual.mode_id && manual.mode_id !== NORMAL_MODE_ID &&
    (manual.mode_id === PAUSED_MODE_ID || (settings?.modes || []).some(m => m && m.id === manual.mode_id)) &&
    (!manual.until_date || todayStr < manual.until_date)
  );

  if (isManualActive && !manual.until_date) {
    modes.add(manual.mode_id);
  } else {
    modes.add(NORMAL_MODE_ID);
    if (isManualActive) modes.add(manual.mode_id);
  }

  for (const e of events || []) {
    if (e.type !== 'mode_schedule') continue;
    const range = scheduleRangeOf(e);
    if (range && range.end >= todayStr) {
      modes.add(getModeById(e.mode_id, settings).id);
    }
  }
  return modes;
}

/**
 * Tasks held across the entire planning horizon (and tasks hard-depending on them)
 * when an indefinite manual mode leaves them with no active days ahead.
 * Locked tasks are never held by a mode (locked fixed appointments stay visible).
 * @returns {{ tasks: Set<string>, waiting: Map<string,string>, held: Set<string> }}
 */
export function indefiniteModeHold(tasks = [], tags = [], dependencies = [], settings = {}, events = [], now = new Date().toISOString()) {
  const reachable = reachableModesFrom(settings, events, now);
  const active = (tasks || []).filter(t => t.status === 'active');
  const heldByMode = new Set();

  for (const task of active) {
    if (task.manual_schedule) continue;
    const taskModes = effectiveTaskModes(task, tags);
    const anyReachable = taskModes.some(m => m !== PAUSED_MODE_ID && reachable.has(m));
    if (!anyReachable) heldByMode.add(task.id);
  }

  const waiting = new Map();
  const held = new Set(heldByMode);
  if (heldByMode.size > 0) {
    const activeIds = new Set(active.map(t => t.id));
    const hard = (dependencies || []).filter(d => d.type === 'hard' && activeIds.has(d.task_id));
    for (let grew = true; grew;) {
      grew = false;
      for (const dep of hard) {
        if (held.has(dep.task_id) || !held.has(dep.depends_on_id)) continue;
        held.add(dep.task_id);
        waiting.set(dep.task_id, dep.depends_on_id);
        grew = true;
      }
    }
  }

  return { tasks: heldByMode, waiting, held };
}

/**
 * Tasks inactive on today's effective mode (for UI dimming / widget filtering).
 * Locked appointments stay active even on a paused day.
 */
export function inactiveTodayTaskIds(tasks = [], tags = [], settings = {}, events = [], now = new Date().toISOString()) {
  const { mode } = todayModeInfo(settings, events, now);
  const inactive = new Set();
  for (const t of tasks || []) {
    if (t.status !== 'active' || t.manual_schedule) continue;
    if (!isTaskActiveInMode(t, mode.id, tags)) inactive.add(t.id);
  }
  return inactive;
}

/**
 * Routine repeats up to `now` that fell on a paused day or a day whose mode
 * excluded the routine, and have no occurrence row yet. Written as `skipped`
 * rows (with `reason: 'mode'`) before missed repeats are counted so backlog
 * never builds on off-days or vacations.
 */
export function modeSkippedRepeats(tasks = [], tags = [], settings = {}, events = [], occurrences = [], now = new Date().toISOString()) {
  const hasSchedule = (events || []).some(e => e.type === 'mode_schedule');
  const hasManual = Boolean(settings?.active_mode?.mode_id && settings.active_mode.mode_id !== NORMAL_MODE_ID);
  if (!hasSchedule && !hasManual) return [];

  const handled = new Set((occurrences || []).map(o => o.id));
  const nowMs = ms(now);
  const rows = [];

  for (const task of tasks || []) {
    const rule = task.recurrence;
    if (!rule || task.status !== 'active' || task.manual_schedule) continue;

    let next = new Date(rule.base?.next_occurrence || rule.next_occurrence || task.created_at || now);
    for (let i = 0; i < 100000 && next.getTime() <= nowMs; i++) {
      const id = occurrenceId(task.id, rule, next);
      if (!handled.has(id)) {
        const dStr = formatDateISO(next);
        const { mode } = modeForDate(dStr, settings, events, now);
        if (!isTaskActiveInMode(task, mode.id, tags)) {
          handled.add(id);
          rows.push({
            id,
            task_id: task.id,
            status: 'skipped',
            reason: 'mode',
            date: dStr,
            updated_at: new Date(nowMs).toISOString()
          });
        }
      }
      next = advanceRecurrenceOccurrence(next, rule);
    }
  }
  return rows;
}

/**
 * Minimum month-view horizon date: at least the end of the current month AND at
 * least 35 days ahead of `now`, or further if `requestedEndDate` is later.
 */
export function defaultMonthHorizonDate(now = new Date().toISOString(), requestedEndDate = null) {
  const d = parseISOToLocalDate(new Date(now));
  const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const plus35 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 35);
  let target = endOfMonth > plus35 ? endOfMonth : plus35;
  if (requestedEndDate) {
    const req = parseISOToLocalDate(requestedEndDate);
    if (req > target) target = req;
  }
  return formatDateISO(target);
}
