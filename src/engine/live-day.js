/**
 * Pure helpers for the live day: work sessions, meals, breaks, fresh starts and
 * what the Now screen shows. No browser or storage APIs; `now` is always passed in.
 *
 * Records:
 *  - session  { id, task_id, item_key, occurrence_id, is_catchup, start, planned_end, end, status }
 *             status: 'provisional' | 'confirmed' | 'skipped'
 *  - event    { id, type, date, start, end, title, meal_slot_id }
 *             type: 'meal' | 'break' | 'exception' | 'fresh_start' | 'lighter' | 'morning_ack' | 'extend'
 *  - meal slot{ id, name, icon, duration_minutes, preferred_time, latest_time, days }
 */
import { formatDateISO, parseHHMMToMins, parseISOToLocalDate, getDayOfWeekIndex } from '../utils/date-utils.js';
import { modeForDate, dayWorkWindowsForDate, PAUSED_MODE_ID } from './modes.js';

const MINUTE = 60000;
const GRID = 15 * MINUTE;
const TIMED_TYPES = ['meal', 'break', 'exception'];
/** Meals and breaks are reserved for every day, but only listed this far ahead. */
const LISTED_DAYS = 14;

const ms = iso => new Date(iso).getTime();
const iso = value => new Date(value).toISOString();
const atMinutes = (day, mins) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, mins).getTime();

/** Time already confirmed as worked on an item. Unanswered time is not credited. */
export function creditedMs(sessions = [], itemKey) {
  let total = 0;
  for (const s of sessions) {
    if (s.item_key === itemKey && s.status === 'confirmed' && s.end) total += Math.max(0, ms(s.end) - ms(s.start));
  }
  return total;
}

/** The session in progress at `nowMs`, if any. The later start wins. */
export function runningSession(sessions = [], nowMs) {
  let found = null;
  for (const s of sessions) {
    if (s.status === 'skipped' || s.end || ms(s.start) > nowMs || ms(s.planned_end) <= nowMs) continue;
    if (!found || ms(s.start) > ms(found.start)) found = s;
  }
  return found;
}

/** Today's latest block that ended without an answer. */
export function unansweredSession(sessions = [], nowMs) {
  const today = formatDateISO(new Date(nowMs));
  let found = null;
  for (const s of sessions) {
    if (s.status !== 'provisional' || s.end || ms(s.planned_end) > nowMs) continue;
    if (formatDateISO(s.start) !== today) continue;
    if (!found || ms(s.planned_end) > ms(found.planned_end)) found = s;
  }
  return found;
}

/** The meal, break or interruption happening at `nowMs`, if any. */
export function activeEvent(events = [], nowMs) {
  let found = null;
  for (const e of events) {
    if (!TIMED_TYPES.includes(e.type) || ms(e.start) > nowMs || ms(e.end) <= nowMs) continue;
    if (!found || ms(e.start) > ms(found.start)) found = e;
  }
  return found;
}

/** The latest "start fresh" or "make it lighter" made on the given day. */
export function lightDay(events = [], dateStr) {
  let found = null;
  for (const e of events) {
    if ((e.type !== 'fresh_start' && e.type !== 'lighter') || e.date !== dateStr) continue;
    if (!found || ms(e.start) > ms(found.start)) found = e;
  }
  return found;
}

/** Extra work minutes added by "extend today" day_events, keyed by YYYY-MM-DD. */
export function extraWorkMinutes(events = []) {
  const byDate = {};
  for (const e of events) {
    if (e.type !== 'extend' || !e.date || !(e.minutes > 0)) continue;
    byDate[e.date] = (byDate[e.date] || 0) + e.minutes;
  }
  return byDate;
}

/** Break minutes already used on a day. Meals never count here. */
export function breakMinutesTaken(events = [], dateStr) {
  return events
    .filter(e => e.type === 'break' && e.date === dateStr)
    .reduce((sum, e) => sum + Math.max(0, ms(e.end) - ms(e.start)) / MINUTE, 0);
}

/** The unused meal whose preferred time is closest to `nowMs`. */
export function suggestMeal(mealSlots = [], events = [], nowMs) {
  const now = new Date(nowMs);
  const dateStr = formatDateISO(now);
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const dayIdx = getDayOfWeekIndex(now);
  const taken = new Set(events.filter(e => e.type === 'meal' && e.date === dateStr).map(e => e.meal_slot_id));
  return mealSlots
    .filter(m => !taken.has(m.id) && (m.days || []).includes(dayIdx))
    .sort((a, b) => Math.abs(parseHHMMToMins(a.preferred_time) - nowMins) - Math.abs(parseHHMMToMins(b.preferred_time) - nowMins))[0] || null;
}

/**
 * Time taken up by things other than planned tasks: the running session, the
 * meal or break in progress, upcoming meals and the day's break allowance.
 * @param {Object} input
 * @param {number} input.nowMs
 * @param {number} input.horizonMs
 * @param {Object} input.live - { sessions, events, mealSlots, breakPool }
 * @param {Object} input.workWindows
 * @param {Array<{startMs:number,endMs:number}>} input.busy - Locked blocks
 * @returns {Array<Object>} Blocks; `listed` is false for far-off days.
 */
export function planReserves({ nowMs, horizonMs, live = {}, workWindows = {}, settings = null, busy = [] }) {
  const { sessions = [], events = [], mealSlots = [], breakPool = null } = live;
  const effSettings = settings || { work_windows: workWindows };
  const nowIso = iso(nowMs);
  const reserves = [];
  const taken = [...busy];
  const add = (block) => {
    reserves.push({ task_id: block.id, is_locked: false, is_recurring: false, alert_level: 'none', is_split_part: false, split_index: 0, listed: true, ...block });
    taken.push({ startMs: ms(block.start), endMs: ms(block.end) });
  };
  const overlaps = (startMs, endMs) => taken.find(t => t.startMs < endMs && t.endMs > startMs);

  const running = runningSession(sessions, nowMs);
  if (running) {
    add({
      id: `${running.item_key}:current`,
      task_id: running.task_id,
      item_key: running.item_key,
      session_id: running.id,
      is_current: true,
      start: running.start,
      end: running.planned_end
    });
  }

  const active = activeEvent(events, nowMs);
  if (active) {
    add({ id: `event:${active.id}`, kind: active.type, title: active.title, event_id: active.id, is_current: true, start: active.start, end: active.end });
  }

  // Booked exceptions later today (e.g. from "Help me make room")
  for (const e of events) {
    if (e.type !== 'exception' || e === active || ms(e.start) <= nowMs || ms(e.start) >= horizonMs) continue;
    add({ id: `event:${e.id}`, kind: 'exception', title: e.title || 'Time set aside', event_id: e.id, start: e.start, end: e.end });
  }

  const today = formatDateISO(new Date(nowMs));
  const light = lightDay(events, today);
  // The rest after a fresh start ends as soon as anything else is started
  const resumed = light && (active || sessions.some(s => s.status !== 'skipped' && ms(s.start) >= ms(light.start)));
  if (light && !light.closed && !resumed && light.rest_until && ms(light.rest_until) > nowMs) {
    add({ id: `rest:${light.id}`, kind: 'break', title: 'Breathe first', is_current: true, start: light.start, end: light.rest_until });
  }

  const day = parseISOToLocalDate(new Date(nowMs));
  const dayNames = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  for (let n = 0; atMinutes(day, 0) < horizonMs && n < 800; n++, day.setDate(day.getDate() + 1)) {
    const dateStr = formatDateISO(day);
    const dayIdx = getDayOfWeekIndex(day);
    const listed = n < LISTED_DAYS;
    const { mode: dayMode } = modeForDate(dateStr, effSettings, events, nowIso);

    if (!dayMode.silence_meals) {
      for (const meal of mealSlots) {
        if (!(meal.days || []).includes(dayIdx)) continue;
        if (events.some(e => e.type === 'meal' && e.meal_slot_id === meal.id && e.date === dateStr)) continue;

        const length = meal.duration_minutes * MINUTE;
        const latest = atMinutes(day, parseHHMMToMins(meal.latest_time || meal.preferred_time));
        let start = atMinutes(day, parseHHMMToMins(meal.preferred_time));
        if (start < nowMs) start = Math.ceil(nowMs / GRID) * GRID;
        // Move past anything already there, but never beyond the latest start
        let clash = overlaps(start, start + length);
        while (clash && start <= latest) {
          start = Math.ceil(clash.endMs / GRID) * GRID;
          clash = overlaps(start, start + length);
        }
        if (start > latest) continue;
        add({ id: `meal:${meal.id}:${dateStr}`, kind: 'meal', title: meal.name, icon: meal.icon, meal_slot_id: meal.id, start: iso(start), end: iso(start + length), listed });
      }
    }

    if (dayMode.silence_breaks) continue;
    if (dateStr === today && light?.closed) continue;
    if (!breakPool || !breakPool.typical_minutes || !(breakPool.days || []).includes(dayIdx)) continue;
    const windows = dayWorkWindowsForDate(dateStr, dayNames[dayIdx], effSettings, events, nowIso)
      .map(w => ({ start: parseHHMMToMins(w.start), end: parseHHMMToMins(w.end) }))
      .sort((a, b) => a.start - b.start);
    if (windows.length === 0) continue;

    const typical = breakPool.typical_minutes;
    const total = Math.floor(breakPool.minutes_per_day / typical);
    let left = Math.floor((breakPool.minutes_per_day - breakMinutesTaken(events, dateStr)) / typical);
    const first = windows[0].start;
    const last = windows[windows.length - 1].end;
    const snapIntoWindow = (startMs, lengthMs) => {
      let cursor = startMs;
      for (const w of windows) {
        const wStart = atMinutes(day, w.start);
        const wEnd = atMinutes(day, w.end);
        if (cursor < wStart) cursor = wStart;
        let clash = overlaps(cursor, cursor + lengthMs);
        while (clash && cursor + lengthMs <= wEnd) {
          cursor = Math.ceil(clash.endMs / GRID) * GRID;
          clash = overlaps(cursor, cursor + lengthMs);
        }
        if (cursor + lengthMs <= wEnd) return cursor;
      }
      return null;
    };

    // Positions are fixed for the day, so breaks do not drift as time passes
    for (let i = total; i >= 1 && left > 0; i--) {
      const target = first + ((last - first) * i) / (total + 1);
      const rawStart = atMinutes(day, Math.round(target / 15) * 15);
      if (rawStart < nowMs) break;
      const length = typical * MINUTE;
      const start = snapIntoWindow(rawStart, length);
      if (start === null) continue;
      add({ id: `break:${dateStr}:${i}`, kind: 'break', title: 'Break', start: iso(start), end: iso(start + length), listed });
      left--;
    }

    // Unused minutes whose position has passed stay reserved at the end of the day
    for (let extra = 1; left > 0; extra++) {
      const length = typical * MINUTE;
      let placed = null;
      for (let wIdx = windows.length - 1; wIdx >= 0 && placed === null; wIdx--) {
        const wStart = atMinutes(day, windows[wIdx].start);
        let start = atMinutes(day, windows[wIdx].end) - length;
        while (start >= nowMs && start >= wStart && overlaps(start, start + length)) start -= GRID;
        if (start >= nowMs && start >= wStart) placed = start;
      }
      if (placed === null) break;
      add({ id: `break:${dateStr}:end${extra}`, kind: 'break', title: 'Break', start: iso(placed), end: iso(placed + length), listed });
      left--;
    }
  }

  return reserves;
}

/**
 * Which planned tasks start at a different time than before.
 * @returns {Array<{item_key:string, task_id:string, from:string, to:(string|null)}>}
 */
export function diffPlans(previousBlocks = [], nextBlocks = [], now) {
  const nowMs = ms(now);
  const firstStarts = (blocks) => {
    const map = new Map();
    for (const b of blocks) {
      if (!b.item_key || b.is_current || ms(b.end) <= nowMs) continue;
      const seen = map.get(b.item_key);
      if (!seen || ms(b.start) < ms(seen.start)) map.set(b.item_key, b);
    }
    return map;
  };
  const before = firstStarts(previousBlocks);
  const after = firstStarts(nextBlocks);
  const current = new Set(nextBlocks.filter(b => b.is_current).map(b => b.item_key));
  const moved = [];
  for (const [key, old] of before) {
    if (current.has(key) || ms(old.start) <= nowMs) continue;
    const next = after.get(key);
    if (next && next.start === old.start) continue;
    moved.push({ item_key: key, task_id: old.task_id, from: old.start, to: next ? next.start : null });
  }
  return moved;
}

/**
 * Everything the Now screen needs.
 * @param {Object} schedule - Computed schedule
 * @param {Object} live - { sessions, events }
 * @param {Date|string} now
 */
export function describeNow(schedule, live = {}, now, settings = null) {
  const { sessions = [], events = [] } = live;
  const nowMs = ms(now);
  const today = formatDateISO(new Date(nowMs));
  const modeInfo = modeForDate(today, settings || {}, events, now);
  const isPausedDay = modeInfo.mode.id === PAUSED_MODE_ID;
  const todays = (schedule.blocks || [])
    .filter(b => formatDateISO(b.start) === today && ms(b.end) > nowMs)
    .sort((a, b) => ms(a.start) - ms(b.start));

  // What is running wins over a fixed appointment that happens to cover now
  const current = todays.find(b => b.is_current)
    || todays.find(b => ms(b.start) <= nowMs && b.is_locked)
    || null;
  const upNext = todays.filter(b => b !== current).slice(0, 3);
  const tasksToday = todays.filter(b => !b.kind);

  const started = sessions.some(s => formatDateISO(s.start) === today)
    || events.some(e => e.date === today && (TIMED_TYPES.includes(e.type) || e.type === 'morning_ack' || e.type === 'fresh_start'));
  const morning = !isPausedDay && !started && !current && tasksToday.length > 0 && ms(tasksToday[0].start) > nowMs;

  return {
    morning,
    current,
    upNext,
    question: unansweredSession(sessions, nowMs),
    event: activeEvent(events, nowMs),
    light: lightDay(events, today),
    blocks: todays,
    mode: modeInfo,
    isPausedDay
  };
}
