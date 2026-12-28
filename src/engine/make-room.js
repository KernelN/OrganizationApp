/**
 * "Help me make room" (CRONOGRAMA_V2_PLAN.md section 2.4).
 * Given how much time the user wants today, either finds a free stretch to book
 * immediately, or simulates up to three ways to free room (move flexible work,
 * skip today's routine with no backlog, extend today) and states each option's
 * real cost. Pure: no browser or storage APIs; `now` is always passed in.
 */
import { computeSchedule } from './scheduler.js';
import { extraWorkMinutes } from './live-day.js';
import {
  formatDateISO,
  formatDuration,
  formatHHMM,
  generateTimeSlots,
  getDayName,
  occurrenceId,
  parseHHMMToMins,
  parseISOToLocalDate
} from '../utils/date-utils.js';

const MINUTE = 60000;
const DAY_MS = 86400000;
const GRID = 15 * MINUTE;
const ms = value => new Date(value).getTime();
const iso = value => new Date(value).toISOString();

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayLabel(dateStr, todayStr) {
  const target = parseISOToLocalDate(dateStr);
  const today = parseISOToLocalDate(todayStr);
  const diff = Math.round((target.getTime() - today.getTime()) / DAY_MS);
  if (diff === 1) return 'tomorrow';
  if (diff > 1 && diff < 7) return WEEKDAYS[target.getDay()];
  return `${WEEKDAYS[target.getDay()].slice(0, 3)} ${target.getDate()}`;
}

function formatMinsHHMM(totalMins) {
  const clamped = Math.min(1440, Math.max(0, Math.round(totalMins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Finds the earliest (or latest) contiguous free stretch of `minutes` within `slots` not overlapping `blocked`. */
function findFreeStretch(slots, blocked, minutes, latest = false) {
  if (!slots.length || minutes <= 0) return null;
  const slotMins = Math.round((slots[0].endMs - slots[0].startMs) / MINUTE);
  const needed = Math.ceil(minutes / slotMins);
  let run = [];
  let found = null;

  for (const s of slots) {
    if (s.is_break || blocked.some(b => b.startMs < s.endMs && b.endMs > s.startMs)) {
      run = [];
      continue;
    }
    if (run.length && s.startMs !== run[run.length - 1].endMs) run = [];
    run.push(s);
    if (run.length < needed) continue;
    const startMs = run[run.length - needed].startMs;
    found = { start: iso(startMs), end: iso(startMs + minutes * MINUTE) };
    if (!latest) break;
  }
  return found;
}

/** Finds a reasonable start/end today for the exception that avoids fixed appointments and active events. */
function pickBookingSlot(todaySlots, baseBlocks, nowMs, minutes, latest = false) {
  const range = b => ({ startMs: ms(b.start), endMs: ms(b.end) });
  const immovable = baseBlocks.filter(b => b.is_locked || b.is_current || b.kind === 'exception').map(range);

  // First try avoiding immovable items + meals/breaks within today's work slots
  const withReserves = [...immovable, ...baseBlocks.filter(b => b.kind === 'meal' || b.kind === 'break').map(range)];
  const clean = findFreeStretch(todaySlots, withReserves, minutes, latest) || findFreeStretch(todaySlots, immovable, minutes, latest);
  if (clean) return clean;

  // Fallback: earliest grid-aligned time from now that doesn't overlap immovable blocks
  let start = Math.ceil(nowMs / GRID) * GRID;
  const len = minutes * MINUTE;
  let clash = immovable.find(b => b.startMs < start + len && b.endMs > start);
  let guard = 0;
  while (clash && guard++ < 96) {
    start = Math.ceil(clash.endMs / GRID) * GRID;
    clash = immovable.find(b => b.startMs < start + len && b.endMs > start);
  }
  return { start: iso(start), end: iso(start + len) };
}

/**
 * Today's planned work that could give way, one entry per item: a one-off task can
 * move, a routine's repeat can be skipped, and its catch-ups can move together.
 */
function todaysFlexibleItems(baseBlocks, tasks, todayStr) {
  const byTaskId = new Map(tasks.map(t => [t.id, t]));
  const items = new Map();

  for (const b of baseBlocks) {
    if (b.kind || b.is_locked || b.is_current) continue;
    if (formatDateISO(b.start) !== todayStr) continue;
    const task = byTaskId.get(b.task_id);
    if (!task) continue;
    const itemKey = b.item_key || b.task_id;
    const catchup = itemKey.includes(':catchup:');
    const when = itemKey.includes(':occ:') ? itemKey.split(':occ:')[1] : null;
    const occId = catchup ? null : b.occurrence_id || (when && task.recurrence ? occurrenceId(task.id, task.recurrence, when) : null);
    // Moving anything else of a routine would move the whole routine
    if (task.recurrence && !catchup && !occId) continue;

    const key = catchup ? `${task.id}:catchup` : itemKey;
    const mins = Math.max(0, Math.round((ms(b.end) - ms(b.start)) / MINUTE));
    const existing = items.get(key);
    if (existing) {
      existing.minutes += mins;
      existing.itemKeys.add(itemKey);
      continue;
    }
    items.set(key, {
      key,
      itemKeys: new Set([itemKey]),
      task_id: task.id,
      title: catchup ? `${task.title} catch-up` : task.title,
      minutes: mins,
      kind: catchup ? 'catchup' : occId ? 'skip' : 'move',
      occurrence_id: occId,
      priority: task.priority || 0,
      deadline: catchup ? null : task.deadline || null
    });
  }
  return [...items.values()];
}

/** Where a moved item ends up, and how that compares with its deadline. */
function describeMoved(item, sim, todayStr) {
  const first = (sim.blocks || [])
    .filter(b => !b.kind && b.task_id === item.task_id && (item.kind !== 'catchup' || b.item_key.includes(':catchup:')))
    .sort((a, b) => ms(a.start) - ms(b.start))[0];

  if (!first) return { text: `${item.title} won't fit ${item.deadline ? 'before its deadline' : 'in the days ahead'}`, lost: true };
  const landedDate = formatDateISO(first.start);
  const where = dayLabel(landedDate, todayStr);
  if (!item.deadline) return { text: `${item.title} moves to ${where}` };

  const dueDate = formatDateISO(item.deadline);
  const daysBefore = Math.round((parseISOToLocalDate(dueDate).getTime() - parseISOToLocalDate(landedDate).getTime()) / DAY_MS);
  if (daysBefore < 0) return { text: `${item.title} moves to ${where}, after it's due` };
  if (daysBefore === 0) return { text: `${item.title} moves to ${where}, the day it's due` };
  return { text: `${item.title} moves to ${where}, still ${daysBefore} day${daysBefore === 1 ? '' : 's'} before its deadline` };
}

/** Minutes of planned work today, per item. */
function todayMinutes(blocks, todayStr) {
  const map = new Map();
  for (const b of blocks) {
    if (b.kind || formatDateISO(b.start) !== todayStr) continue;
    const key = b.item_key || b.task_id;
    map.set(key, (map.get(key) || 0) + Math.round((ms(b.end) - ms(b.start)) / MINUTE));
  }
  return map;
}

/** Hours short of a deadline, per task. */
function shortByTask(schedule) {
  const map = new Map();
  for (const a of schedule.alerts || []) {
    if (a.level === 'red') map.set(a.task_id, (map.get(a.task_id) || 0) + (a.deficit_hours || 0));
  }
  return map;
}

/**
 * What a simulated plan costs beyond what was chosen on purpose.
 * @param {Object} base - The plan without the booking
 * @param {Object} sim - The plan with it
 * @param {Object} context - { tasks, todayStr }
 * @param {Object} [chosen] - { keys: items moved or skipped on purpose, lost: task ids already reported }
 * @returns {{ notes: string[], shortHours: number, lostMinutes: number }}
 */
function sideEffects(base, sim, { tasks, todayStr }, { keys = new Set(), lost = new Set() } = {}) {
  const titles = new Map(tasks.map(t => [t.id, t.title]));
  const notes = [];
  let shortHours = 0;
  let lostMinutes = 0;

  const before = shortByTask(base);
  const short = new Set();
  for (const [taskId, hours] of shortByTask(sim)) {
    const extra = hours - (before.get(taskId) || 0);
    if (extra < 0.01) continue;
    shortHours += extra;
    short.add(taskId);
    if (!lost.has(taskId)) notes.push(`${titles.get(taskId)} is left ${formatDuration(extra)} short`);
  }

  const simToday = todayMinutes(sim.blocks || [], todayStr);
  for (const [key, mins] of todayMinutes(base.blocks || [], todayStr)) {
    const left = simToday.get(key) || 0;
    if (left >= mins || keys.has(key)) continue;
    lostMinutes += mins - left;
    const block = base.blocks.find(b => (b.item_key || b.task_id) === key);
    if (short.has(block.task_id) || lost.has(block.task_id)) continue;
    const later = (sim.blocks || []).find(b => !b.kind && (b.item_key || b.task_id) === key && formatDateISO(b.start) > todayStr);
    const title = titles.get(block.task_id);
    const amount = formatDuration((mins - left) / 60);
    if (!later) notes.push(`${title} loses ${amount}`);
    else if (left === 0) notes.push(`${title} also moves to ${dayLabel(formatDateISO(later.start), todayStr)}`);
    else notes.push(`${amount} of ${title} moves to ${dayLabel(formatDateISO(later.start), todayStr)}`);
  }

  const meals = new Set((sim.blocks || []).filter(b => b.kind === 'meal').map(b => b.id));
  for (const b of base.blocks || []) {
    if (b.kind === 'meal' && formatDateISO(b.start) === todayStr && !meals.has(b.id)) notes.push(`no room left for ${b.title}`);
  }

  return { notes, shortHours, lostMinutes };
}

const sentence = parts => parts.length ? ` ${parts.join('; ').replace(/^./, c => c.toUpperCase())}.` : '';
const clock = slot => `${formatHHMM(slot.start)}–${formatHHMM(slot.end)}`;

/**
 * Evaluates how to make `minutes` of room today. Every option is simulated, and
 * its text says what the simulated plan actually does.
 *
 * @param {Object} input
 * @param {Array} input.tasks
 * @param {Array} input.tags
 * @param {Array} input.dependencies
 * @param {Object} input.settings
 * @param {Object} [input.live]
 * @param {Date|string} input.now
 * @param {number} input.minutes - Requested duration in minutes
 * @param {string} [input.title] - Optional title for the time block
 * @returns {{ fits: boolean, minutes: number, title: string, needed_minutes: number, summary: string, slot: {start:string,end:string}, options: Array, customizable: Array }}
 */
export function planRoom({ tasks = [], tags = [], dependencies = [], settings = {}, live = {}, now, minutes, title = '' }) {
  const nowObj = new Date(now);
  const nowMs = nowObj.getTime();
  const todayStr = formatDateISO(nowObj);
  const cleanTitle = (title || '').trim() || 'Time set aside';
  const slotSizeHours = (settings.slot_granularity_minutes || 15) / 60;
  const slotMins = Math.round(slotSizeHours * 60);
  const endOfToday = new Date(nowObj.getFullYear(), nowObj.getMonth(), nowObj.getDate() + 1, 0, 0, 0, 0);

  const simLive = { ...live, previousBlocks: [] };
  const base = computeSchedule(tasks, tags, dependencies, settings, now, () => 'sim', simLive);
  const context = { tasks, todayStr };

  const extraByDate = extraWorkMinutes(live.events || []);
  const slotsWith = extra => generateTimeSlots(nowObj, endOfToday, settings.work_windows || {}, settings.break_windows || {}, slotSizeHours, extra);
  const todaySlots = slotsWith(extraByDate);
  const todayBlocks = (base.blocks || []).filter(b => formatDateISO(b.start) === todayStr);
  const occupied = todayBlocks.map(b => ({ startMs: ms(b.start), endMs: ms(b.end) }));
  const answer = { fits: false, minutes, title: cleanTitle, needed_minutes: 0, summary: '', options: [], customizable: [] };

  // 1. Check if there is already a contiguous free stretch today
  const openStretch = findFreeStretch(todaySlots, occupied, minutes);
  if (openStretch) return { ...answer, fits: true, slot: openStretch };

  const directSlot = pickBookingSlot(todaySlots, todayBlocks, nowMs, minutes);
  const booking = slot => ({ id: 'sim:room', type: 'exception', date: todayStr, start: slot.start, end: slot.end, title: cleanTitle });
  const simulate = (slot, { list = tasks, handled = [], events = [] } = {}) =>
    computeSchedule(list, tags, dependencies, settings, now, () => 'sim', {
      ...simLive,
      handled: [...(live.handled || []), ...handled],
      events: [...(live.events || []), ...events, booking(slot)]
    });
  const bookAnyway = cost => ({
    id: 'book',
    title: `Book ${clock(directSlot)} anyway`,
    cost,
    recommended: true,
    action: { kind: 'direct', minutes, title: cleanTitle, slot: directSlot }
  });

  // Nothing is booked into tomorrow without saying so
  if (ms(directSlot.end) > endOfToday.getTime()) {
    return {
      ...answer,
      summary: `There isn't ${formatDuration(minutes / 60)} left today.`,
      slot: directSlot,
      options: [bookAnyway(`It runs past midnight, into tomorrow, until ${formatHHMM(directSlot.end)}.`)]
    };
  }

  // 2. Check if simply booking the slot and repacking keeps everything on today with no added shortfall
  const directPlan = simulate(directSlot);
  const direct = sideEffects(base, directPlan, context);
  if (!direct.notes.length) return { ...answer, fits: true, slot: directSlot };

  // 3. Not enough free room: measure what gives way and build up to 3 suggestions
  const freeMinutes = todaySlots.filter(s => !s.is_break && !occupied.some(r => r.startMs < s.endMs && r.endMs > s.startMs)).length * slotMins;
  const afterDirect = todayMinutes(directPlan.blocks, todayStr);
  const displaced = [...todayMinutes(todayBlocks, todayStr)].reduce((sum, [key, mins]) => sum + Math.max(0, mins - (afterDirect.get(key) || 0)), 0);
  const neededMinutes = Math.max(slotMins, Math.ceil((displaced || minutes - freeMinutes) / slotMins) * slotMins);
  const items = todaysFlexibleItems(todayBlocks, tasks, todayStr);
  const tomorrowStart = iso(endOfToday);
  const candidates = [];

  const pickUntilEnough = (list) => {
    const picked = [];
    let freed = 0;
    for (const item of list) {
      picked.push(item);
      freed += item.minutes;
      if (freed >= neededMinutes) break;
    }
    return { picked, freed };
  };
  const keysOf = list => new Set(list.flatMap(p => [...p.itemKeys]));

  // Option A: Move flexible work to another day
  const movable = items
    .filter(it => it.kind === 'move' || it.kind === 'catchup')
    .sort((a, b) => {
      const aDueToday = a.deadline && formatDateISO(a.deadline) <= todayStr ? 1 : 0;
      const bDueToday = b.deadline && formatDateISO(b.deadline) <= todayStr ? 1 : 0;
      if (aDueToday !== bDueToday) return aDueToday - bDueToday;
      if (!a.deadline && b.deadline) return -1;
      if (a.deadline && !b.deadline) return 1;
      if (a.deadline && b.deadline) {
        const diff = ms(b.deadline) - ms(a.deadline);
        if (diff !== 0) return diff;
      }
      return a.priority - b.priority;
    });

  if (movable.length > 0) {
    const { picked, freed } = pickUntilEnough(movable);
    const idsOf = kind => picked.filter(p => p.kind === kind).map(p => p.task_id);
    const taskIds = idsOf('move');
    const catchupIds = idsOf('catchup');
    const list = tasks.map(t => ({
      ...t,
      ...(taskIds.includes(t.id) && { not_before: tomorrowStart }),
      ...(catchupIds.includes(t.id) && { catchup_not_before: tomorrowStart })
    }));
    const sim = simulate(directSlot, { list });
    const moved = picked.map(p => ({ ...describeMoved(p, sim, todayStr), task_id: p.task_id }));
    const effects = sideEffects(base, sim, context, { keys: keysOf(picked), lost: new Set(moved.filter(m => m.lost).map(m => m.task_id)) });
    const described = moved.slice(0, 2).map(m => m.text);
    if (moved.length > 2) described.push(`and ${moved.length - 2} more`);
    const comfortable = picked.every(p => !p.deadline
      || Math.round((parseISOToLocalDate(formatDateISO(p.deadline)).getTime() - parseISOToLocalDate(todayStr).getTime()) / DAY_MS) >= 2);

    candidates.push({
      id: 'move',
      title: picked.length === 1 ? `Move "${picked[0].title}" to later` : `Move ${picked.length} flexible tasks to later`,
      cost: `${described.join('; ')}.${sentence(effects.notes)}`,
      effects,
      rankBias: comfortable && freed >= neededMinutes ? 0 : 2,
      action: { kind: 'move', minutes, title: cleanTitle, slot: directSlot, task_ids: taskIds, catchup_task_ids: catchupIds }
    });
  }

  // Option B: Skip today's routine, with no backlog
  const routines = items
    .filter(it => it.kind === 'skip')
    .sort((a, b) => a.priority - b.priority || b.minutes - a.minutes);

  if (routines.length > 0) {
    const { picked, freed } = pickUntilEnough(routines);
    const sim = simulate(directSlot, { handled: picked.map(p => p.occurrence_id) });
    const effects = sideEffects(base, sim, context, { keys: keysOf(picked) });
    const names = picked.length === 1
      ? `"${picked[0].title}"`
      : picked.length === 2
        ? `"${picked[0].title}" and "${picked[1].title}"`
        : `${picked.length} routines`;
    const partly = freed < neededMinutes ? ` Frees ${formatDuration(freed / 60)} of ${formatDuration(neededMinutes / 60)} needed.` : '';

    candidates.push({
      id: 'skip',
      title: picked.length === 1 ? `Skip "${picked[0].title}" today` : `Skip ${picked.length} routines today`,
      cost: `Skips ${names} today with no backlog.${partly}${sentence(effects.notes)}`,
      effects,
      rankBias: freed >= neededMinutes ? 1 : 3,
      action: {
        kind: 'skip',
        minutes,
        title: cleanTitle,
        slot: directSlot,
        occurrences: picked.map(p => ({ id: p.occurrence_id, task_id: p.task_id }))
      }
    });
  }

  // Option C: Extend today, by as little as keeps everything on it
  const windows = (settings.work_windows?.[getDayName(nowObj)] || [])
    .map(w => ({ start: parseHHMMToMins(w.start), end: parseHHMMToMins(w.end) }))
    .filter(w => w.start < w.end)
    .sort((a, b) => a.start - b.start);
  const currentEndMins = windows.length
    ? Math.min(1440, windows[windows.length - 1].end + (extraByDate[todayStr] || 0))
    : Math.ceil((nowObj.getHours() * 60 + nowObj.getMinutes()) / slotMins) * slotMins;
  // Meals and breaks can need room too, so look a couple of hours past the time asked for.
  // The last slot of the day ends a slot before midnight.
  const maxExtend = Math.min(1440 - slotMins - currentEndMins, Math.max(minutes, neededMinutes) + 120);
  const weigh = (a, b) => (a.shortHours - b.shortHours) || (a.lostMinutes - b.lostMinutes) || (a.notes.length - b.notes.length);
  const tryExtension = (extra) => {
    const extendedSlots = slotsWith({ ...extraByDate, [todayStr]: (extraByDate[todayStr] || 0) + extra });
    const event = { id: 'sim:extend', type: 'extend', date: todayStr, minutes: extra, start: iso(nowMs), end: iso(nowMs) };
    let best = null;
    // Booking the time late leaves tag windows and earlier work where they are
    for (const latest of [false, true]) {
      const slot = pickBookingSlot(extendedSlots, todayBlocks, nowMs, minutes, latest);
      if (ms(slot.end) > endOfToday.getTime()) continue;
      const effects = sideEffects(base, simulate(slot, { events: [event] }), context);
      if (!best || weigh(effects, best.effects) < 0) best = { extra, slot, effects };
      if (!effects.notes.length) break;
    }
    return best;
  };

  // See what the longest extension achieves, then find the shortest that does as well.
  // Halving keeps the number of simulated plans small enough for a phone.
  const steps = Math.floor(maxExtend / slotMins);
  let extension = steps > 0 ? tryExtension(steps * slotMins) : null;
  for (let low = 1, high = steps - 1; extension && low <= high;) {
    const middle = Math.floor((low + high) / 2);
    const shorter = tryExtension(middle * slotMins);
    if (shorter && weigh(shorter.effects, extension.effects) <= 0) {
      extension = shorter;
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }

  if (extension && weigh(extension.effects, direct) < 0) {
    const { extra, slot, effects } = extension;
    const rest = effects.notes.length ? sentence(effects.notes) : " Everything stays on today's plan.";
    candidates.push({
      id: 'extend',
      title: `Extend today by ${formatDuration(extra / 60)}`,
      cost: `Work until ${formatMinsHHMM(currentEndMins + extra)}, with this at ${clock(slot)}.${rest}`,
      effects,
      rankBias: 1.5,
      action: { kind: 'extend', minutes, title: cleanTitle, slot, extend_minutes: extra }
    });
  }

  candidates.sort((a, b) => weigh(a.effects, b.effects) || (a.rankBias - b.rankBias));
  const options = candidates.slice(0, 3).map(({ effects, rankBias, ...opt }, index) => ({
    ...opt,
    recommended: index === 0
  }));
  if (!options.length) options.push(bookAnyway(sentence(direct.notes).trim()));

  const itemCost = (it) => {
    if (it.kind === 'skip') return 'Skips today, no backlog';
    if (it.kind === 'catchup') return 'Moves the catch-up to another day';
    return it.deadline && formatDateISO(it.deadline) <= todayStr ? 'Due today: moving it misses the deadline' : 'Moves to another day';
  };

  return {
    ...answer,
    needed_minutes: neededMinutes,
    summary: `For ${clock(directSlot)}, ${formatDuration(neededMinutes / 60)} of today's plan has to give way.`,
    slot: directSlot,
    options,
    customizable: items.map(it => ({
      key: it.key,
      task_id: it.task_id,
      title: it.title,
      minutes: it.minutes,
      kind: it.kind,
      occurrence_id: it.occurrence_id,
      cost: itemCost(it)
    }))
  };
}
