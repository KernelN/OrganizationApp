import { generateTimeSlots, formatDateISO, parseHHMMToMins, getDayName, diffHours, parseISOToLocalDate } from '../utils/date-utils.js';
import { buildDependencyGraph, hasHardDependency } from './dependency-resolver.js';
import { computeAlertLevel, computeSlack } from './alert-evaluator.js';
import { expandManualWindows, generateAutoWindows, subtractTimeWindows, sliceChunks, formatMinsToHHMM } from './tag-window-expander.js';
import { takeFirstN, findFirstContiguousBlock, markSlotsOccupied } from './slot-allocator.js';
import { processRecurrence } from './recurrence-engine.js';
import { planReserves, creditedMs, runningSession, lightDay, extraWorkMinutes } from './live-day.js';
import { pauseState } from './pause.js';
import {
  modeForDate,
  dayWorkWindowsForDate,
  isTagActiveInMode,
  isTaskActiveInMode,
  indefiniteModeHold,
  NORMAL_MODE_ID
} from './modes.js';

/**
 * Merges a sorted array of allocated slots into contiguous time ranges.
 * @param {Array} allocatedSlots
 * @returns {Array<{ start: string, end: string, startMs: number, endMs: number }>}
 */
function mergeAllocatedSlots(allocatedSlots) {
  if (!allocatedSlots || allocatedSlots.length === 0) return [];

  const merged = [];
  let current = {
    start: allocatedSlots[0].start,
    end: allocatedSlots[0].end,
    startMs: allocatedSlots[0].startMs,
    endMs: allocatedSlots[0].endMs
  };

  for (let i = 1; i < allocatedSlots.length; i++) {
    const slot = allocatedSlots[i];
    if (slot.startMs === current.endMs) {
      current.end = slot.end;
      current.endMs = slot.endMs;
    } else {
      merged.push(current);
      current = {
        start: slot.start,
        end: slot.end,
        startMs: slot.startMs,
        endMs: slot.endMs
      };
    }
  }
  merged.push(current);
  return merged;
}

/**
 * Builds a stable deterministic block ID from task, occurrence, and part index.
 * @param {Object} task
 * @param {number} partIndex
 * @returns {string}
 */
function buildStableBlockId(task, partIndex) {
  const baseTaskId = task.parent_task_id || task.id;
  if (task.is_catchup_instance) {
    return `${baseTaskId}:catchup:${task.accumulated_index || 1}:${partIndex}`;
  }
  if (task.is_recurring_instance && task.scheduled_occurrence) {
    return `${baseTaskId}:occ:${task.scheduled_occurrence}:${partIndex}`;
  }
  return `${baseTaskId}:once:${partIndex}`;
}

/**
 * A routine repeat belongs to the days after the previous repeat, up to its own day.
 * @param {Object} instance - Recurring instance
 * @param {string} dateStr - Local YYYY-MM-DD
 * @returns {boolean}
 */
function isInRepeatPeriod(instance, dateStr) {
  const ownDay = formatDateISO(instance.scheduled_occurrence);
  return dateStr === ownDay || (dateStr > formatDateISO(instance.previous_occurrence) && dateStr < ownDay);
}

/**
 * Whether any day of a repeat's period has work hours at all. A repeat without
 * any cannot happen, so it is left out instead of being reported as a shortfall.
 * @param {Object} instance - Recurring instance
 * @param {Object} workWindows
 * @returns {boolean}
 */
function hasWorkDayInPeriod(instance, workWindows, workWindowsForDate = null, dayAllowed = null) {
  const day = new Date(instance.scheduled_occurrence);
  // Seven days cover every weekday, however long the period is
  for (let i = 0; i < 7 && isInRepeatPeriod(instance, formatDateISO(day)); i++) {
    const dStr = formatDateISO(day);
    const dayName = getDayName(day);
    const wins = workWindowsForDate ? workWindowsForDate(dStr, dayName) : (workWindows[dayName] || []);
    if (wins.length > 0 && (!dayAllowed || dayAllowed(dStr))) return true;
    day.setDate(day.getDate() - 1);
  }
  return false;
}

/**
 * Core pure function scheduling engine implementing the 9 Phases of Cronograma.
 *
 * @param {Array} tasks - Active & template tasks
 * @param {Array} tags - System tags
 * @param {Array} dependencies - Task dependency relationships
 * @param {Object} settings - User settings (work windows, break windows, horizon, granularity)
 * @param {Date|string} now - Reference timestamp
 * @param {Function} ulidGen - ULID generator function dependency (kept for signature compatibility)
 * @param {Object} live - Live day input: { sessions, events, mealSlots, breakPool, handled, previousBlocks }
 * @returns {Object} Computed Schedule object { computed_at, horizon_end, blocks, alerts, tag_windows_computed }
 */
export function computeSchedule(tasks = [], tags = [], dependencies = [], settings = {}, now = new Date().toISOString(), ulidGen = () => Math.random().toString(36).substr(2, 9), live = {}) {
  const plan = buildSchedule(tasks, tags, dependencies, settings, now, ulidGen, live);
  if (!live.previousBlocks?.length) return plan;

  // Keeping blocks in place must never cost a deadline: compare with a fresh repack
  const shortfall = s => s.alerts.reduce((sum, a) => sum + (a.deficit_hours || 0), 0);
  if (shortfall(plan) === 0) return plan;
  const repacked = buildSchedule(tasks, tags, dependencies, settings, now, ulidGen, { ...live, previousBlocks: [] });
  return shortfall(repacked) < shortfall(plan) ? repacked : plan;
}

function buildSchedule(allTasks, allTags, dependencies, settings, now, ulidGen, live) {
  const liveEvents = live.events || [];
  // Paused tasks (by tag or indefinite mode), and those waiting for one, are not planned
  const pause = pauseState(allTags, allTasks, dependencies, now);
  const modeHold = indefiniteModeHold(allTasks, allTags, dependencies, settings, liveEvents, now);
  const heldTaskIds = new Set([...pause.held, ...modeHold.held]);
  const tasks = heldTaskIds.size ? allTasks.filter(t => !heldTaskIds.has(t.id)) : allTasks;
  const tags = pause.tags.size ? allTags.filter(t => !pause.tags.has(t.id)) : allTags;

  const hasModeLogic = Boolean(
    (settings?.active_mode?.mode_id && settings.active_mode.mode_id !== NORMAL_MODE_ID) ||
    liveEvents.some(e => e.type === 'mode_schedule') ||
    (Array.isArray(settings?.modes) && settings.modes.length > 0)
  );
  const modeCache = new Map();
  const modeInfoOf = (dateStr) => {
    let cached = modeCache.get(dateStr);
    if (!cached) {
      cached = modeForDate(dateStr, settings, liveEvents, now);
      modeCache.set(dateStr, cached);
    }
    return cached;
  };
  const modeOf = (dateStr) => modeInfoOf(dateStr).mode;
  const workWindowsForDate = hasModeLogic
    ? (dateStr, dayName) => dayWorkWindowsForDate(dateStr, dayName, settings, liveEvents, now)
    : null;

  const nowObj = new Date(now);
  const nowMs = nowObj.getTime();

  // ── PHASE 0: Setup ─────────────────────────────────────
  let farthestDeadline = null;
  for (const t of tasks) {
    if (t.deadline) {
      const dTime = new Date(t.deadline).getTime();
      if (!farthestDeadline || dTime > farthestDeadline) {
        farthestDeadline = dTime;
      }
    }
  }

  const fallbackDays = settings.scheduling_horizon_days || 7;
  const fallbackHorizonMs = nowMs + (fallbackDays * 24 * 60 * 60 * 1000);
  // Whole days only: a window ending at the current time would cut its last day short
  const endOfDay = ms => new Date(ms).setHours(23, 59, 59, 999);
  const minHorizonMs = live.minHorizonDate ? endOfDay(parseISOToLocalDate(live.minHorizonDate).getTime()) : 0;
  const horizonMs = endOfDay(Math.max(farthestDeadline || 0, fallbackHorizonMs, minHorizonMs));
  // Repeats stop a day earlier, unless a deadline or requested horizon reaches further
  const repeatsEnd = new Date(endOfDay(Math.max(farthestDeadline || 0, fallbackHorizonMs - 24 * 60 * 60 * 1000, minHorizonMs))).toISOString();
  const horizon = new Date(horizonMs).toISOString();

  const slotSizeHours = (settings.slot_granularity_minutes || 15) / 60;
  // Schedule today's work from `now` only (never place unfinished work in past hours)
  const allSlots = generateTimeSlots(nowObj, horizon, settings.work_windows || {}, settings.break_windows || {}, slotSizeHours, extraWorkMinutes(liveEvents), workWindowsForDate);

  // Index slots by local YYYY-MM-DD date string for O(1) day lookup
  const slotsByDate = new Map();
  for (let i = 0; i < allSlots.length; i++) {
    const slot = allSlots[i];
    let dayList = slotsByDate.get(slot.dateStr);
    if (!dayList) {
      dayList = [];
      slotsByDate.set(slot.dateStr, dayList);
    }
    dayList.push(slot);
  }

  const alerts = [];
  const scheduledBlocks = [];
  // Track latest end timestamp per task_id (used to enforce hard dependency start bounds)
  const taskEndTimeMap = new Map();

  const recordTaskEnd = (taskId, endMs) => {
    const prev = taskEndTimeMap.get(taskId);
    if (prev === undefined || endMs > prev) {
      taskEndTimeMap.set(taskId, endMs);
    }
  };

  // Helper to mark every slot touched by [startMs, endMs) as occupied
  const markOverlappingSlotsOccupied = (startMs, endMs) => {
    const startDateStr = formatDateISO(new Date(startMs));
    const endDateStr = formatDateISO(new Date(endMs));
    if (startDateStr === endDateStr) {
      const daySlots = slotsByDate.get(startDateStr);
      if (!daySlots) return;
      for (let i = 0; i < daySlots.length; i++) {
        const s = daySlots[i];
        if (s.startMs < endMs && s.endMs > startMs) {
          s.occupied = true;
        }
      }
    } else {
      for (let i = 0; i < allSlots.length; i++) {
        const s = allSlots[i];
        if (s.startMs >= endMs) break;
        if (s.startMs < endMs && s.endMs > startMs) {
          s.occupied = true;
        }
      }
    }
  };

  // ── Process Recurrence for the Horizon ─────────────────
  const { instances: recurringInstances, lockedRecurringBlocks } = processRecurrence(tasks, now, repeatsEnd, ulidGen, new Set(live.handled || []));

  // ── PHASE 1: Reserve Locked Blocks ─────────────────────
  // 1a. One-off locked tasks
  const lockedTasks = tasks.filter(t => t.status === 'active' && !t.recurrence && t.manual_schedule && t.manual_schedule.start && t.manual_schedule.end);
  for (const task of lockedTasks) {
    const startMs = new Date(task.manual_schedule.start).getTime();
    const endMs = new Date(task.manual_schedule.end).getTime();

    markOverlappingSlotsOccupied(startMs, endMs);
    recordTaskEnd(task.id, endMs);

    scheduledBlocks.push({
      id: `${task.id}:locked:0`,
      task_id: task.id,
      tag_id: task.tag_ids && task.tag_ids[0] ? task.tag_ids[0] : null,
      start: task.manual_schedule.start,
      end: task.manual_schedule.end,
      is_locked: true,
      is_recurring: false,
      item_key: task.id,
      alert_level: 'none',
      is_split_part: false,
      split_index: 0
    });
  }

  // 1b. Recurring locked blocks
  for (const recBlock of lockedRecurringBlocks) {
    const startMs = new Date(recBlock.start).getTime();
    const endMs = new Date(recBlock.end).getTime();

    markOverlappingSlotsOccupied(startMs, endMs);
    // Recorded per repeat: dependents wait for one repeat, not the last in the horizon
    recordTaskEnd(recBlock.id, endMs);
    scheduledBlocks.push(recBlock);
  }

  // 1c. The running session, meals and breaks
  const todayStr = formatDateISO(nowObj);
  const todayModeId = modeOf(todayStr).id;
  // A session still open on a held or today-inactive task no longer takes up the present
  const sessions = (live.sessions || []).filter(s => {
    if (s.end) return true;
    if (heldTaskIds.has(s.task_id)) return false;
    if (hasModeLogic) {
      const t = allTasks.find(item => item.id === s.task_id);
      if (t && !t.manual_schedule && !isTaskActiveInMode(t, todayModeId, allTags)) return false;
    }
    return true;
  });
  const running = runningSession(sessions, nowMs);
  const reserves = planReserves({
    nowMs,
    horizonMs,
    live: { ...live, sessions },
    workWindows: settings.work_windows || {},
    settings,
    busy: scheduledBlocks.map(b => ({ startMs: new Date(b.start).getTime(), endMs: new Date(b.end).getTime() }))
  });
  for (const { listed, ...block } of reserves) {
    markOverlappingSlotsOccupied(new Date(block.start).getTime(), new Date(block.end).getTime());
    if (listed) scheduledBlocks.push(block);
    if (block.is_current && block.item_key) recordTaskEnd(block.item_key, new Date(block.end).getTime());
  }

  // ── PHASE 2: Compute Tag Time Windows (Hierarchical & Multi-Tag Budgeting) ──
  const tagWindowMap = {};
  const tagWindowsComputedList = [];
  const parentUnreservedMap = {};

  for (const tag of tags) {
    tagWindowMap[tag.id] = {};
  }

  const tagById = new Map();
  for (const tg of tags) {
    tagById.set(tg.id, tg);
  }

  const depthCache = new Map();
  const getDepth = (tagId, visited = new Set()) => {
    if (!tagId) return 1;
    if (depthCache.has(tagId)) return depthCache.get(tagId);
    if (visited.has(tagId)) return 1;
    visited.add(tagId);
    const tg = tagById.get(tagId);
    const d = !tg || !tg.parent_tag_id ? 1 : 1 + getDepth(tg.parent_tag_id, visited);
    depthCache.set(tagId, d);
    return d;
  };

  const ancestorCache = new Map();
  const getAncestorIds = (tagId) => {
    if (ancestorCache.has(tagId)) return ancestorCache.get(tagId);
    const list = [];
    let curr = tagById.get(tagId);
    const visited = new Set();
    while (curr && curr.parent_tag_id && !visited.has(curr.id)) {
      visited.add(curr.id);
      const p = tagById.get(curr.parent_tag_id);
      if (p) {
        list.push(p.id);
        curr = p;
      } else {
        break;
      }
    }
    ancestorCache.set(tagId, list);
    return list;
  };

  const childTags = new Map();
  for (const tg of tags) {
    if (!tg.parent_tag_id) continue;
    if (!childTags.has(tg.parent_tag_id)) childTags.set(tg.parent_tag_id, []);
    childTags.get(tg.parent_tag_id).push(tg);
  }
  const descendantCache = new Map();
  const getDescendantTags = (parentId) => {
    if (descendantCache.has(parentId)) return descendantCache.get(parentId);
    const result = [];
    const visited = new Set([parentId]);
    const stack = [...(childTags.get(parentId) || [])];
    while (stack.length > 0) {
      const child = stack.pop();
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push(child);
      for (const grand of childTags.get(child.id) || []) {
        stack.push(grand);
      }
    }
    descendantCache.set(parentId, result);
    return result;
  };

  // 1. Gather all top-level manual tag windows (like Gym) so auto tags seamlessly flow around them
  const topLevelManualWindowsMap = {};
  for (const tag of tags) {
    if (!tag.parent_tag_id && tag.time_window_mode === 'manual') {
      const rawExpanded = expandManualWindows(tag.time_windows || {}, now, horizon);
      if (hasModeLogic) {
        const filtered = {};
        for (const [dateStr, winList] of Object.entries(rawExpanded)) {
          if (isTagActiveInMode(tag, modeOf(dateStr).id, allTags)) {
            filtered[dateStr] = winList;
          }
        }
        tagWindowMap[tag.id] = filtered;
      } else {
        tagWindowMap[tag.id] = rawExpanded;
      }
      for (const [dateStr, winList] of Object.entries(tagWindowMap[tag.id])) {
        if (!topLevelManualWindowsMap[dateStr]) topLevelManualWindowsMap[dateStr] = [];
        topLevelManualWindowsMap[dateStr].push(...winList);
      }
    }
  }

  // 2. Multi-Tag Daily Budgeting for Root Auto Tags
  // The work to make windows for: what is left of each one-off task, and each routine repeat
  const remainingDemandHours = (item) => {
    let doneMs = creditedMs(sessions, item.id);
    if (running && running.item_key === item.id) {
      doneMs += new Date(running.planned_end).getTime() - new Date(running.start).getTime();
    }
    return (item.duration_hours || 0) - doneMs / 3600000;
  };
  const isRoutineRepeatAllowed = (instance) => {
    if (!instance.is_recurring_instance) return true;
    const ownDate = formatDateISO(instance.scheduled_occurrence);
    if (hasModeLogic && !isTaskActiveInMode(instance, modeOf(ownDate).id, allTags)) return false;
    return hasWorkDayInPeriod(
      instance,
      settings.work_windows || {},
      workWindowsForDate,
      hasModeLogic ? (dStr) => isTaskActiveInMode(instance, modeOf(dStr).id, allTags) : null
    );
  };
  const demandItems = [];
  for (const t of tasks) {
    if (t.status !== 'active' || t.manual_schedule || t.recurrence) continue;
    const left = remainingDemandHours(t);
    if (left > 0.001) demandItems.push({ ...t, duration_hours: left });
  }
  for (const instance of recurringInstances) {
    if (!isRoutineRepeatAllowed(instance)) continue;
    const left = remainingDemandHours(instance);
    if (left > 0.001) demandItems.push({ ...instance, duration_hours: left });
  }

  // Whether a day's window can serve an item. A repeat wants its own day, or any day
  // of its period when its tag does not run on that one.
  const canServe = (item, dateStr, assignedDays) => {
    if (item.not_before && dateStr < formatDateISO(item.not_before)) return false;
    if (!item.is_recurring_instance) return true;
    const own = parseISOToLocalDate(item.scheduled_occurrence);
    if (assignedDays.includes((own.getDay() + 6) % 7)) return dateStr === formatDateISO(own);
    return isInRepeatPeriod(item, dateStr);
  };

  // Build dependency graph early so it is available during budgeting and queue sorting
  const depGraph = buildDependencyGraph(dependencies, tasks);

  const effectivePriority = new Map();
  for (const t of demandItems) {
    effectivePriority.set(t.id, t.priority ?? 0);
  }

  // Propagate hard dependencies: if task A depends on task B with a hard dependency,
  // B inherits A's priority so B (and B's tag) is budgeted first to unblock A
  let depPropagated = true;
  while (depPropagated) {
    depPropagated = false;
    for (const dep of dependencies) {
      if (dep.type === 'hard' && effectivePriority.has(dep.task_id) && effectivePriority.has(dep.depends_on_id)) {
        const parentP = effectivePriority.get(dep.task_id);
        const childP = effectivePriority.get(dep.depends_on_id);
        if (parentP > childP) {
          effectivePriority.set(dep.depends_on_id, parentP);
          depPropagated = true;
        }
      }
    }
  }

  // Track remaining task hours across the horizon simulation
  const remainingTaskHours = {};
  for (const t of demandItems) {
    remainingTaskHours[t.id] = t.duration_hours;
  }

  const rootTags = tags.filter(t => !t.parent_tag_id);
  const autoRootTags = rootTags.filter(t => t.time_window_mode === 'auto' && t.auto_expand_config);

  const currD = parseISOToLocalDate(nowObj);
  const endD = parseISOToLocalDate(new Date(horizonMs));

  // Only work under an auto tag shapes windows: once it is all placed, the walk can stop
  const autoFamilyIds = new Set(autoRootTags.flatMap(r => [r.id, ...getDescendantTags(r.id).map(c => c.id)]));
  const autoItems = demandItems.filter(t => (t.tag_ids || []).some(id => autoFamilyIds.has(id)));
  const hasDemand = () => autoItems.some(t => remainingTaskHours[t.id] > 0.001);

  while (autoRootTags.length > 0 && currD.getTime() <= endD.getTime() && hasDemand()) {
    const dStr = formatDateISO(currD);
    const dayIdx = (currD.getDay() + 6) % 7; // 0=Mon ... 6=Sun

    let availChunks = [];
    for (const slot of slotsByDate.get(dStr) || []) {
      if (slot.occupied || slot.is_break) continue;
      const last = availChunks[availChunks.length - 1];
      if (last && parseHHMMToMins(last.end) === slot.startMins) last.end = formatMinsToHHMM(slot.endMins);
      else availChunks.push({ start: formatMinsToHHMM(slot.startMins), end: formatMinsToHHMM(slot.endMins) });
    }
    if (topLevelManualWindowsMap[dStr]) {
      availChunks = subtractTimeWindows(availChunks, topLevelManualWindowsMap[dStr]);
    }

    const dayCap = availChunks.reduce((sum, c) => {
      return sum + diffHours(`2000-01-01T${c.start}:00Z`, `2000-01-01T${c.end}:00Z`);
    }, 0);

    if (dayCap > 0 && autoRootTags.length > 0) {
      const dayModeId = hasModeLogic ? modeOf(dStr).id : NORMAL_MODE_ID;
      const todays = demandItems.filter(item => {
        if (hasModeLogic && !isTaskActiveInMode(item, dayModeId, allTags)) return false;
        const tag = (item.tag_ids || []).map(id => tagById.get(id)).find(tg => tg?.auto_expand_config);
        return canServe(item, dStr, tag?.auto_expand_config.assigned_days || [0, 1, 2, 3, 4]);
      });

      const eligibleRoots = autoRootTags.filter(t => {
        if (hasModeLogic && !isTagActiveInMode(t, dayModeId, allTags)) return false;
        const assigned = t.auto_expand_config.assigned_days || [0, 1, 2, 3, 4];
        if (!assigned.includes(dayIdx)) return false;
        if (t.start_date && parseISOToLocalDate(t.start_date) > currD) return false;
        if (t.deadline && parseISOToLocalDate(t.deadline) < currD) return false;
        return true;
      });

      const rootMinAllocations = {};
      for (const rTag of eligibleRoots) {
        const children = getDescendantTags(rTag.id);
        const extendChildren = children.filter(c => c.subtag_allocation_mode === 'extend');
        const carveChildren = children.filter(c => c.subtag_allocation_mode !== 'extend');

        const rootAndCarveTagIds = new Set([rTag.id, ...carveChildren.map(c => c.id)]);
        const familyTasks = todays.filter(t =>
          Array.isArray(t.tag_ids) && t.tag_ids.some(tid => rootAndCarveTagIds.has(tid))
        );
        const familyDemand = familyTasks.reduce((sum, t) => sum + (remainingTaskHours[t.id] || 0), 0);

        const rMinDaily = typeof rTag.auto_expand_config.minimum_daily_hours === 'number'
          ? rTag.auto_expand_config.minimum_daily_hours
          : 1.0;
        let trueMin = Math.min(rMinDaily, familyDemand);

        for (const eChild of extendChildren) {
          if (!eChild.auto_expand_config) continue;
          const eAssigned = eChild.auto_expand_config.assigned_days || [0, 1, 2, 3, 4];
          if (!eAssigned.includes(dayIdx)) continue;
          const eTasks = todays.filter(t =>
            Array.isArray(t.tag_ids) && t.tag_ids.includes(eChild.id)
          );
          const eDemand = eTasks.reduce((sum, t) => sum + (remainingTaskHours[t.id] || 0), 0);
          const eMin = typeof eChild.auto_expand_config.minimum_daily_hours === 'number'
            ? eChild.auto_expand_config.minimum_daily_hours
            : 1.0;
          trueMin += Math.min(eMin, eDemand);
        }

        if (slotSizeHours > 0) {
          trueMin = Math.round(trueMin / slotSizeHours) * slotSizeHours;
        }
        rootMinAllocations[rTag.id] = trueMin;
      }

      const totalMinReq = Object.values(rootMinAllocations).reduce((sum, h) => sum + h, 0);

      const getRootMaxPriority = (rootId) => {
        const allFamilyTagIds = new Set([rootId, ...getDescendantTags(rootId).map(c => c.id)]);
        const famTasks = todays.filter(t =>
          (remainingTaskHours[t.id] || 0) > 0.001 &&
          Array.isArray(t.tag_ids) && t.tag_ids.some(tid => allFamilyTagIds.has(tid))
        );
        if (famTasks.length === 0) return -1;
        return Math.max(...famTasks.map(t => effectivePriority.get(t.id) ?? 0));
      };

      const rootStartPriorities = {};
      for (const rTag of eligibleRoots) {
        rootStartPriorities[rTag.id] = getRootMaxPriority(rTag.id);
      }

      const dailyAllocatedHours = {};
      for (const rTag of eligibleRoots) {
        dailyAllocatedHours[rTag.id] = 0;
      }

      // Helper to check if tagA depends on tagB (hard dependency)
      const tagDependsOn = (tagAId, tagBId) => {
        if (tagAId === '__untagged__' || tagBId === '__untagged__') return false;
        const allA = new Set([tagAId, ...getDescendantTags(tagAId).map(c => c.id)]);
        const allB = new Set([tagBId, ...getDescendantTags(tagBId).map(c => c.id)]);
        const tasksA = todays.filter(t => Array.isArray(t.tag_ids) && t.tag_ids.some(tid => allA.has(tid)));
        const tasksB = todays.filter(t => Array.isArray(t.tag_ids) && t.tag_ids.some(tid => allB.has(tid)));
        for (const tA of tasksA) {
          for (const tB of tasksB) {
            if (hasHardDependency(tA, tB, depGraph)) {
              return true;
            }
          }
        }
        return false;
      };

      if (totalMinReq > dayCap) {
        const sortedRoots = [...eligibleRoots].sort((a, b) => {
          const pDiff = (rootStartPriorities[b.id] ?? -1) - (rootStartPriorities[a.id] ?? -1);
          if (pDiff !== 0) return pDiff;
          if (tagDependsOn(a.id, b.id)) return 1;
          if (tagDependsOn(b.id, a.id)) return -1;
          return 0;
        });

        let remCap = dayCap;
        for (const rTag of sortedRoots) {
          const req = rootMinAllocations[rTag.id];
          if (req > 0 && req <= remCap) {
            dailyAllocatedHours[rTag.id] = req;
            remCap -= req;
          } else {
            dailyAllocatedHours[rTag.id] = 0;
          }
        }
        if (remCap > 0) {
          for (const rTag of sortedRoots) {
            if (dailyAllocatedHours[rTag.id] > 0) {
              dailyAllocatedHours[rTag.id] += remCap;
              remCap = 0;
              break;
            }
          }
        }
      } else {
        for (const rTag of eligibleRoots) {
          dailyAllocatedHours[rTag.id] = rootMinAllocations[rTag.id];
        }
        let surplus = dayCap - totalMinReq;

        if (surplus > 0) {
          const simTodayRemaining = {};
          for (const t of todays) {
            simTodayRemaining[t.id] = remainingTaskHours[t.id] || 0;
          }

          for (const rTag of eligibleRoots) {
            let budget = dailyAllocatedHours[rTag.id];
            const allFamilyTagIds = new Set([rTag.id, ...getDescendantTags(rTag.id).map(c => c.id)]);
            const famTasks = todays
              .filter(t => Array.isArray(t.tag_ids) && t.tag_ids.some(tid => allFamilyTagIds.has(tid)))
              .sort((a, b) => {
                if (hasHardDependency(a, b, depGraph)) return 1;
                if (hasHardDependency(b, a, depGraph)) return -1;
                return (effectivePriority.get(b.id) ?? 0) - (effectivePriority.get(a.id) ?? 0);
              });

            for (const t of famTasks) {
              if (budget <= 0.001) break;
              const hardDeps = (depGraph.get(t.id) || []).filter(d => d.type === 'hard');
              const hasUnfinishedDep = hardDeps.some(hd => (simTodayRemaining[hd.depends_on_id] || 0) > 0.001);
              if (hasUnfinishedDep) continue;

              const take = Math.min(simTodayRemaining[t.id], budget);
              simTodayRemaining[t.id] -= take;
              budget -= take;
            }
          }

          const unallocatedTasks = todays
            .filter(t => {
              if (simTodayRemaining[t.id] <= 0.001) return false;
              const hardDeps = (depGraph.get(t.id) || []).filter(d => d.type === 'hard');
              const hasUnfinishedDep = hardDeps.some(hd => (simTodayRemaining[hd.depends_on_id] || 0) > 0.001);
              return !hasUnfinishedDep;
            })
            .sort((a, b) => {
              if (hasHardDependency(a, b, depGraph)) return 1;
              if (hasHardDependency(b, a, depGraph)) return -1;
              const pDiff = (effectivePriority.get(b.id) ?? 0) - (effectivePriority.get(a.id) ?? 0);
              if (pDiff !== 0) return pDiff;
              return (a.duration_hours || 0) - (b.duration_hours || 0);
            });

          while (surplus > 0.001 && unallocatedTasks.length > 0) {
            const nextTask = unallocatedTasks[0];
            const needed = simTodayRemaining[nextTask.id];
            const take = Math.min(needed, surplus);

            let ownerRoot = null;
            if (Array.isArray(nextTask.tag_ids)) {
              for (const rTag of eligibleRoots) {
                const allFam = new Set([rTag.id, ...getDescendantTags(rTag.id).map(c => c.id)]);
                if (nextTask.tag_ids.some(tid => allFam.has(tid))) {
                  ownerRoot = rTag;
                  break;
                }
              }
            }

            if (ownerRoot) {
              dailyAllocatedHours[ownerRoot.id] = (dailyAllocatedHours[ownerRoot.id] || 0) + take;
            } else {
              dailyAllocatedHours['__untagged__'] = (dailyAllocatedHours['__untagged__'] || 0) + take;
            }

            surplus -= take;
            simTodayRemaining[nextTask.id] -= take;
            if (simTodayRemaining[nextTask.id] <= 0.001) {
              unallocatedTasks.shift();
            }
          }
        }
      }

      // Deduct total allocated hours from remainingTaskHours for future simulation days
      for (const [rId, hours] of Object.entries(dailyAllocatedHours)) {
        if (rId === '__untagged__') continue;
        let toDeduct = hours;
        const allFamilyTagIds = new Set([rId, ...getDescendantTags(rId).map(c => c.id)]);
        const famTasks = todays
          .filter(t => Array.isArray(t.tag_ids) && t.tag_ids.some(tid => allFamilyTagIds.has(tid)))
          .sort((a, b) => {
            if (hasHardDependency(a, b, depGraph)) return 1;
            if (hasHardDependency(b, a, depGraph)) return -1;
            return (effectivePriority.get(b.id) ?? 0) - (effectivePriority.get(a.id) ?? 0);
          });

        for (const t of famTasks) {
          if (toDeduct <= 0.001) break;
          const take = Math.min(remainingTaskHours[t.id] || 0, toDeduct);
          remainingTaskHours[t.id] -= take;
          toDeduct -= take;
        }
      }

      // Order entities by rootStartPriorities descending (highest priority earliest in morning)
      // Break ties by hard dependency (if A depends on B, B comes first)
      const orderedEntities = Object.keys(dailyAllocatedHours)
        .filter(id => dailyAllocatedHours[id] > 0.001)
        .sort((a, b) => {
          const pA = a === '__untagged__' ? 0 : (rootStartPriorities[a] ?? -1);
          const pB = b === '__untagged__' ? 0 : (rootStartPriorities[b] ?? -1);
          if (pB !== pA) return pB - pA;
          if (tagDependsOn(a, b)) return 1;  // a depends on b -> b comes before a
          if (tagDependsOn(b, a)) return -1; // b depends on a -> a comes before b
          return 0;
        });

      // Slice available chunks sequentially
      const sliceState = { chunkIndex: 0, currentMins: parseHHMMToMins(availChunks[0].start) };
      for (const entityId of orderedEntities) {
        const hours = dailyAllocatedHours[entityId];
        const winSlices = sliceChunks(availChunks, hours, sliceState);
        if (entityId !== '__untagged__') {
          tagWindowMap[entityId][dStr] = winSlices;
        }
      }
    }

    currD.setDate(currD.getDate() + 1);
  }

  // 3. Subtag Hierarchical Carving
  const sortedSubtags = tags
    .filter(t => Boolean(t.parent_tag_id))
    .sort((a, b) => {
      const depthDiff = getDepth(a.id) - getDepth(b.id);
      if (depthDiff !== 0) return depthDiff;
      if (a.time_window_mode === 'manual' && b.time_window_mode !== 'manual') return -1;
      if (a.time_window_mode !== 'manual' && b.time_window_mode === 'manual') return 1;
      return 0;
    });

  const subtagDayCursors = {};

  for (const tag of sortedSubtags) {
    if (!tag.time_window_mode || tag.time_window_mode === 'none') continue;
    const parentWindows = tagWindowMap[tag.parent_tag_id] || {};

    if (tag.time_window_mode === 'manual') {
      const rawSub = expandManualWindows(tag.time_windows || {}, now, horizon, parentWindows);
      if (hasModeLogic) {
        const filtered = {};
        for (const [d, wList] of Object.entries(rawSub)) {
          if (isTagActiveInMode(tag, modeOf(d).id, allTags)) filtered[d] = wList;
        }
        tagWindowMap[tag.id] = filtered;
      } else {
        tagWindowMap[tag.id] = rawSub;
      }
      if (!parentUnreservedMap[tag.parent_tag_id]) {
        parentUnreservedMap[tag.parent_tag_id] = {};
        for (const [d, wList] of Object.entries(parentWindows)) {
          parentUnreservedMap[tag.parent_tag_id][d] = [...wList];
        }
      }
      for (const [d, wList] of Object.entries(tagWindowMap[tag.id])) {
        if (parentUnreservedMap[tag.parent_tag_id][d]) {
          parentUnreservedMap[tag.parent_tag_id][d] = subtractTimeWindows(parentUnreservedMap[tag.parent_tag_id][d], wList);
        }
      }
    } else if (tag.time_window_mode === 'auto' && tag.auto_expand_config) {
      if (!parentUnreservedMap[tag.parent_tag_id]) {
        parentUnreservedMap[tag.parent_tag_id] = {};
        for (const [d, wList] of Object.entries(parentWindows)) {
          parentUnreservedMap[tag.parent_tag_id][d] = [...wList];
        }
      }

      const effectiveParent = parentUnreservedMap[tag.parent_tag_id];
      const subtagCursors = subtagDayCursors[tag.parent_tag_id] = subtagDayCursors[tag.parent_tag_id] || {};

      const assignedDays = tag.auto_expand_config.assigned_days || [0, 1, 2, 3, 4];
      const minDaily = typeof tag.auto_expand_config.minimum_daily_hours === 'number'
        ? tag.auto_expand_config.minimum_daily_hours
        : 1.0;
      const startDate = tag.start_date && new Date(tag.start_date) > nowObj ? tag.start_date : nowObj;
      const endDate = tag.deadline || new Date(horizonMs);

      const parentTagObj = tags.find(t => t.id === tag.parent_tag_id);
      const subFamilyIds = new Set([tag.id, ...getDescendantTags(tag.id).map(c => c.id)]);
      const subTasks = demandItems.filter(t => (t.tag_ids || []).some(id => subFamilyIds.has(id)));
      const parentTasks = demandItems.filter(t =>
        parentTagObj && (t.tag_ids || []).includes(parentTagObj.id) && !(t.tag_ids || []).some(id => subFamilyIds.has(id))
      );

      const sortedSubTasks = [...subTasks].sort((a, b) => {
        if (hasHardDependency(a, b, depGraph)) return 1;
        if (hasHardDependency(b, a, depGraph)) return -1;
        if ((b.priority ?? 0) !== (a.priority ?? 0)) return (b.priority ?? 0) - (a.priority ?? 0);
        return (a.duration_hours || 0) - (b.duration_hours || 0);
      });
      const sortedParentTasks = [...parentTasks].sort((a, b) => {
        if (hasHardDependency(a, b, depGraph)) return 1;
        if (hasHardDependency(b, a, depGraph)) return -1;
        if ((b.priority ?? 0) !== (a.priority ?? 0)) return (b.priority ?? 0) - (a.priority ?? 0);
        return (a.duration_hours || 0) - (b.duration_hours || 0);
      });

      const subTaskQueue = sortedSubTasks.map(t => ({
        item: t,
        priority: t.priority ?? 0,
        remainingHours: t.duration_hours
      }));
      const parentTaskQueue = sortedParentTasks.map(t => ({
        item: t,
        priority: t.priority ?? 0,
        remainingHours: t.duration_hours
      }));

      const dailyHoursMap = {};
      const subCurrD = parseISOToLocalDate(startDate);
      const subEndD = parseISOToLocalDate(endDate);

      while (subCurrD.getTime() <= subEndD.getTime()) {
        const dIdx = (subCurrD.getDay() + 6) % 7;
        const dStr = formatDateISO(subCurrD);

        if (!assignedDays.includes(dIdx) || (hasModeLogic && !isTagActiveInMode(tag, modeOf(dStr).id, allTags))) {
          dailyHoursMap[dStr] = 0;
          subCurrD.setDate(subCurrD.getDate() + 1);
          continue;
        }

        const pChunks = effectiveParent[dStr] || [];
        const parentAvailHours = pChunks.reduce((sum, c) => {
          return sum + diffHours(`2000-01-01T${c.start}:00Z`, `2000-01-01T${c.end}:00Z`);
        }, 0);

        const dayQueue = subTaskQueue.filter(t => canServe(t.item, dStr, assignedDays));
        const subRemaining = dayQueue.reduce((sum, t) => sum + t.remainingHours, 0);

        if (parentAvailHours <= 0 || subRemaining <= 0) {
          dailyHoursMap[dStr] = 0;
          subCurrD.setDate(subCurrD.getDate() + 1);
          continue;
        }

        const guaranteedHours = Math.min(minDaily, subRemaining, parentAvailHours);

        let simSubQueue = dayQueue.map(t => ({ ...t }));
        let simGuaranteedRemaining = guaranteedHours;
        for (const st of simSubQueue) {
          if (simGuaranteedRemaining <= 0) break;
          const deduct = Math.min(st.remainingHours, simGuaranteedRemaining);
          st.remainingHours -= deduct;
          simGuaranteedRemaining -= deduct;
        }

        let extraCarveHours = 0;
        let remParentCap = parentAvailHours - guaranteedHours;
        let simParentQueue = parentTaskQueue.filter(t => canServe(t.item, dStr, assignedDays)).map(t => ({ ...t }));

        while (remParentCap > 0.001) {
          const nextSub = simSubQueue.find(t => t.remainingHours > 0.001);
          const nextParent = simParentQueue.find(t => t.remainingHours > 0.001);

          if (!nextSub) break;

          if (!nextParent) {
            const take = Math.min(nextSub.remainingHours, remParentCap);
            extraCarveHours += take;
            remParentCap -= take;
            nextSub.remainingHours -= take;
          } else {
            if (nextSub.priority >= nextParent.priority) {
              const take = Math.min(nextSub.remainingHours, remParentCap);
              extraCarveHours += take;
              remParentCap -= take;
              nextSub.remainingHours -= take;
            } else {
              const pTake = Math.min(nextParent.remainingHours, remParentCap);
              remParentCap -= pTake;
              nextParent.remainingHours -= pTake;
            }
          }
        }

        let totalCarve = guaranteedHours + extraCarveHours;
        if (slotSizeHours > 0) {
          const slotsCount = Math.ceil(totalCarve / slotSizeHours);
          totalCarve = slotsCount * slotSizeHours;
        }
        totalCarve = Math.min(totalCarve, subRemaining, parentAvailHours);

        dailyHoursMap[dStr] = totalCarve;

        let toDeduct = totalCarve;
        for (const st of dayQueue) {
          if (toDeduct <= 0) break;
          const d = Math.min(st.remainingHours, toDeduct);
          st.remainingHours -= d;
          toDeduct -= d;
        }

        let toDeductParent = Math.max(0, parentAvailHours - totalCarve);
        const dayParentQueue = parentTaskQueue.filter(t => canServe(t.item, dStr, assignedDays));
        for (const pt of dayParentQueue) {
          if (toDeductParent <= 0.001) break;
          const d = Math.min(pt.remainingHours, toDeductParent);
          pt.remainingHours -= d;
          toDeductParent -= d;
        }

        subCurrD.setDate(subCurrD.getDate() + 1);
      }

      tagWindowMap[tag.id] = generateAutoWindows(
        assignedDays,
        dailyHoursMap,
        settings.work_windows || {},
        settings.break_windows || {},
        startDate,
        endDate,
        subtagCursors,
        effectiveParent,
        null
      );

      for (const [d, wList] of Object.entries(tagWindowMap[tag.id])) {
        if (parentUnreservedMap[tag.parent_tag_id][d]) {
          parentUnreservedMap[tag.parent_tag_id][d] = subtractTimeWindows(parentUnreservedMap[tag.parent_tag_id][d], wList);
        }
      }
    }
  }

  for (const tag of tags) {
    if (tagWindowMap[tag.id]) {
      for (const [date, windows] of Object.entries(tagWindowMap[tag.id])) {
        if (Array.isArray(windows) && windows.length > 0) {
          tagWindowsComputedList.push({ tag_id: tag.id, date, windows });
        }
      }
    }
  }

  // ── PHASE 3: Tag Reservation (Day-Indexed O(days × slots/day)) ──
  const slotsByTagId = new Map();
  const addSlotToTagIndex = (tagId, slot) => {
    let list = slotsByTagId.get(tagId);
    if (!list) {
      list = [];
      slotsByTagId.set(tagId, list);
    }
    list.push(slot);
  };

  for (const tag of tags) {
    const tagWindows = tagWindowMap[tag.id];
    if (!tagWindows) continue;

    for (const [dateStr, fullList] of Object.entries(tagWindows)) {
      // A parent with carved subtags only reserves what they left
      const windowList = parentUnreservedMap[tag.id]
        ? (parentUnreservedMap[tag.id][dateStr] || [])
        : fullList;
      const daySlots = slotsByDate.get(dateStr);
      if (!daySlots || daySlots.length === 0) continue;

      for (let wi = 0; wi < windowList.length; wi++) {
        const w = windowList[wi];
        const wStartMins = parseHHMMToMins(w.start);
        const wEndMins = parseHHMMToMins(w.end);

        for (let si = 0; si < daySlots.length; si++) {
          const slot = daySlots[si];
          if (slot.startMins >= wStartMins && slot.endMins <= wEndMins) {
            if (tag.needs_dedicated_timeslot) {
              slot.tagReserved = true;
              slot.tagReservedId = tag.id;
            }
            if (!slot.matchingTagIds) slot.matchingTagIds = new Set();
            if (!slot.matchingTagIds.has(tag.id)) {
              slot.matchingTagIds.add(tag.id);
              addSlotToTagIndex(tag.id, slot);
            }
          }
        }
      }
    }
  }

  // Slots are indexed tag by tag, so restore time order within each tag
  for (const list of slotsByTagId.values()) {
    list.sort((a, b) => a.startMs - b.startMs);
  }

  // ── PHASE 4: Handle Recurring Tasks ────────────────────
  const schedulablePool = [];

  // 4a. Add standard active tasks (non-recurring, non-locked) as shallow clones
  for (const task of tasks) {
    // Tasks without a duration wait in the Inbox
    if (task.status === 'active' && !task.manual_schedule && !task.recurrence && task.duration_hours > 0) {
      schedulablePool.push({ ...task });
    }
  }

  // 4b. Add recurring & catch-up instances generated for the horizon
  for (const instance of recurringInstances) {
    if (!isRoutineRepeatAllowed(instance)) continue;
    if (!(instance.duration_hours > 0)) continue;
    schedulablePool.push({ ...instance });
  }

  // Only the time not yet worked, or being worked right now, still needs planning
  for (let i = schedulablePool.length - 1; i >= 0; i--) {
    const item = schedulablePool[i];
    let doneMs = creditedMs(sessions, item.id);
    if (running && running.item_key === item.id) {
      doneMs += new Date(running.planned_end).getTime() - new Date(running.start).getTime();
    }
    if (doneMs <= 0) continue;
    const left = item.duration_hours - doneMs / 3600000;
    if (left > 0.001) item.duration_hours = left;
    else schedulablePool.splice(i, 1);
  }

  // ── PHASE 5: Scoring ─────────────────────────────────────
  const alertOrder = { red: 0, orange: 1, none: 2 };
  for (const task of schedulablePool) {
    const scoringSlots = hasModeLogic && task.deadline
      ? allSlots.filter(s => isTaskActiveInMode(task, modeOf(s.dateStr).id, allTags))
      : allSlots;
    task._alert_level = computeAlertLevel(task, now, scoringSlots);
    task._slack = computeSlack(task, now);
    task._eff_alert_order = alertOrder[task._alert_level];
    task._eff_priority = task.priority ?? 0;
    task._eff_slack = task._slack;
  }

  // ── PHASE 6: Resolve Dependencies & Propagate Urgency ──
  const poolById = new Map();
  for (const t of schedulablePool) {
    poolById.set(t.id, t);
  }

  // A dependency on a routine means one of its repeats. List them in time order.
  const repeatsByTask = new Map();
  const addRepeat = (taskId, key, when) => {
    let list = repeatsByTask.get(taskId);
    if (!list) {
      list = [];
      repeatsByTask.set(taskId, list);
    }
    list.push({ key, dateStr: formatDateISO(when), ms: new Date(when).getTime() });
  };
  for (const t of schedulablePool) {
    if (t.is_recurring_instance) addRepeat(t.parent_task_id, t.id, t.scheduled_occurrence);
  }
  for (const block of lockedRecurringBlocks) {
    addRepeat(block.task_id, block.id, block.start);
  }
  // With only a backlog left, the first catch-up stands for the routine
  for (const t of schedulablePool) {
    if (t.is_catchup_instance && !repeatsByTask.has(t.parent_task_id)) addRepeat(t.parent_task_id, t.id, horizon);
  }
  for (const list of repeatsByTask.values()) {
    list.sort((a, b) => a.ms - b.ms);
  }

  // Which scheduled item a dependent waits for: a routine dependent takes the latest
  // prerequisite repeat up to its own day, anything else takes the next one.
  const resolvePrereqKey = (prereqId, dependent) => {
    const repeats = repeatsByTask.get(prereqId);
    if (!repeats) return prereqId;
    if (!dependent.scheduled_occurrence) return repeats[0].key;
    const ownDay = formatDateISO(dependent.scheduled_occurrence);
    let key = null;
    for (const r of repeats) {
      if (r.dateStr > ownDay) break;
      key = r.key;
    }
    return key;
  };

  // Hard prerequisites of every schedulable item (locked prerequisites included)
  const prereqsByItem = new Map();
  for (const t of schedulablePool) {
    const taskId = t.parent_task_id || t.id;
    const prereqs = [];
    for (const dep of dependencies) {
      if (dep.type !== 'hard' || dep.task_id !== taskId) continue;
      const key = resolvePrereqKey(dep.depends_on_id, t);
      if (key) prereqs.push({ key, taskId: dep.depends_on_id });
    }
    prereqsByItem.set(t.id, prereqs);
  }

  // Build hard dependency adjacency within schedulablePool: prereq -> dependents
  const hardDependents = new Map();
  const hardInDegree = new Map();
  for (const t of schedulablePool) {
    hardDependents.set(t.id, []);
    hardInDegree.set(t.id, 0);
  }
  for (const [itemId, prereqs] of prereqsByItem) {
    for (const { key } of prereqs) {
      if (hardDependents.has(key)) {
        hardDependents.get(key).push(itemId);
        hardInDegree.set(itemId, hardInDegree.get(itemId) + 1);
      }
    }
  }

  // Propagate urgency from dependents to their hard prerequisites so urgent chains run early
  const propagateUrgency = (task) => {
    const visited = new Set([task.id]);
    const queue = [task.id];
    while (queue.length > 0) {
      const currId = queue.shift();
      const prereqs = prereqsByItem.get(currId) || [];
      for (const { key } of prereqs) {
        if (!visited.has(key)) {
          visited.add(key);
          const prereq = poolById.get(key);
          if (prereq) {
            if (task._eff_alert_order < prereq._eff_alert_order) {
              prereq._eff_alert_order = task._eff_alert_order;
            }
            if (task._eff_priority > prereq._eff_priority) {
              prereq._eff_priority = task._eff_priority;
            }
            if (task._eff_slack < prereq._eff_slack) {
              prereq._eff_slack = task._eff_slack;
            }
            queue.push(prereq.id);
          }
        }
      }
    }
  };
  for (const task of schedulablePool) {
    propagateUrgency(task);
  }

  // ── PHASE 7: Priority-Aware Topological Queue ──────────
  const hasWindowedTag = (task) => (task.tag_ids || []).some(id => {
    const tag = tagById.get(id);
    return tag && tag.time_window_mode && tag.time_window_mode !== 'none';
  });
  for (const task of schedulablePool) {
    task._windowed = hasWindowedTag(task) ? 0 : 1;
  }

  const compareTasks = (a, b) => {
    if (a._windowed !== b._windowed) {
      return a._windowed - b._windowed;
    }
    if (a._eff_alert_order !== b._eff_alert_order) {
      return a._eff_alert_order - b._eff_alert_order;
    }
    if (a._eff_priority !== b._eff_priority) {
      return b._eff_priority - a._eff_priority;
    }
    if (a._eff_slack !== b._eff_slack) {
      return a._eff_slack - b._eff_slack;
    }
    return a.duration_hours - b.duration_hours;
  };

  const ready = [];
  for (const t of schedulablePool) {
    if (hardInDegree.get(t.id) === 0) {
      ready.push(t);
    }
  }
  ready.sort(compareTasks);

  const priorityQueue = [];
  const queuedIds = new Set();
  while (ready.length > 0) {
    const next = ready.shift();
    priorityQueue.push(next);
    queuedIds.add(next.id);

    const dependents = hardDependents.get(next.id) || [];
    let added = false;
    for (const depTaskId of dependents) {
      const nextDeg = hardInDegree.get(depTaskId) - 1;
      hardInDegree.set(depTaskId, nextDeg);
      if (nextDeg === 0) {
        const depTask = poolById.get(depTaskId);
        if (depTask) {
          ready.push(depTask);
          added = true;
        }
      }
    }
    if (added) {
      ready.sort(compareTasks);
    }
  }

  // Fallback for any cycle-blocked tasks (should never happen due to DAL cycle detection)
  if (priorityQueue.length < schedulablePool.length) {
    const remaining = schedulablePool.filter(t => !queuedIds.has(t.id)).sort(compareTasks);
    priorityQueue.push(...remaining);
  }

  // A light day: limited time today for anything not due, starting with something small
  const light = lightDay(live.events || [], todayStr);
  const isDueToday = (task) => Boolean(task.deadline) && formatDateISO(task.deadline) <= todayStr;
  let lightSlotsLeft = Infinity;
  if (light) {
    const since = new Date(light.start).getTime();
    const workedMs = sessions
      .filter(s => (s.status === 'confirmed' || s === running) && new Date(s.start).getTime() >= since)
      .reduce((sum, s) => sum + Math.max(0, new Date(s.end || s.planned_end).getTime() - new Date(s.start).getTime()), 0);
    lightSlotsLeft = light.closed ? 0 : Math.max(0, Math.floor((light.budget_minutes - workedMs / 60000) / (slotSizeHours * 60)));
    // Work due today is always planned, and uses up the allowance first
    for (const task of schedulablePool) {
      if (!light.closed && isDueToday(task)) lightSlotsLeft -= Math.ceil(task.duration_hours / slotSizeHours);
    }
    lightSlotsLeft = Math.max(0, lightSlotsLeft);

    if (light.type === 'fresh_start' && !running && !light.closed) {
      const ready = priorityQueue.filter(t => prereqsByItem.get(t.id).length === 0);
      const due = ready.filter(isDueToday);
      const first = (due.length ? due : ready).sort((a, b) => a.duration_hours - b.duration_hours)[0];
      if (first) priorityQueue.unshift(...priorityQueue.splice(priorityQueue.indexOf(first), 1));
    }
  }

  // Where each item sat last time, so that it stays there unless forced to move
  const previousByItem = new Map();
  for (const b of live.previousBlocks || []) {
    if (!b.item_key || b.is_current || b.is_locked) continue;
    if (!previousByItem.has(b.item_key)) previousByItem.set(b.item_key, []);
    previousByItem.get(b.item_key).push([new Date(b.start).getTime(), new Date(b.end).getTime()]);
  }

  // ── PHASE 8: Allocate Slots (Greedy Fill) ──────────────
  // Items that did not fully fit: nothing that depends on them can be scheduled
  const unfinishedKeys = new Set();
  const titleById = new Map(tasks.map(t => [t.id, t.title]));

  for (const task of priorityQueue) {
    const prereqs = prereqsByItem.get(task.id);
    const blocker = prereqs.find(p => unfinishedKeys.has(p.key));
    if (blocker) {
      unfinishedKeys.add(task.id);
      task._alert_level = 'red';
      alerts.push({
        task_id: task.parent_task_id || task.id,
        level: 'red',
        message: `Task "${task.title}" is waiting for "${titleById.get(blocker.taskId)}", which does not fit.`,
        deficit_hours: task.duration_hours
      });
      continue;
    }

    const taskTags = Array.isArray(task.tag_ids)
      ? task.tag_ids.map(id => tagById.get(id)).filter(Boolean)
      : [];
    const windowedTaskTags = taskTags.filter(tg => tg.time_window_mode && tg.time_window_mode !== 'none');

    // Pick the innermost (deepest) windowed tag in the chain
    let targetTag = null;
    if (windowedTaskTags.length > 0) {
      targetTag = windowedTaskTags.sort((a, b) => getDepth(b.id) - getDepth(a.id))[0];
    }

    // Earliest start enforced by hard dependencies and "not today"
    // A catch-up can be put off on its own, without moving the routine's repeats
    const notBefore = [task.not_before, task.is_catchup_instance && task.catchup_not_before]
      .filter(Boolean)
      .map(t => new Date(t).getTime());
    let earliestStartMs = Math.max(nowMs, ...notBefore);
    for (const { key } of prereqs) {
      const prereqEndMs = taskEndTimeMap.get(key);
      if (prereqEndMs !== undefined && prereqEndMs > earliestStartMs) {
        earliestStartMs = prereqEndMs;
      }
    }

    // Enforce deadline upper bound for non-recurring tasks (recurring instances use scheduled_occurrence day)
    const hasHardDeadline = Boolean(task.deadline) && !task.is_recurring_instance;
    const deadlineMs = hasHardDeadline ? new Date(task.deadline).getTime() : Infinity;
    const scheduledOccDateStr = task.scheduled_occurrence ? formatDateISO(task.scheduled_occurrence) : null;

    const targetAncestorIds = targetTag ? getAncestorIds(targetTag.id) : [];
    const hasTagWindow = Boolean(targetTag && tagWindowMap[targetTag.id]);

    const slotsNeeded = Math.ceil(task.duration_hours / slotSizeHours);

    const filterSlots = (slotsToScan, dayAllowed, maxEndMs, limit) => {
      const result = [];
      let todayCount = 0;
      // Work that cannot be split must fit the light-day allowance whole
      const todayLimit = !task.splittable && slotsNeeded > lightSlotsLeft ? 0 : lightSlotsLeft;
      for (let i = 0; i < slotsToScan.length; i++) {
        const s = slotsToScan[i];
        if (s.startMs < earliestStartMs) continue;
        if (s.endMs > maxEndMs) break;
        if (s.occupied) continue;
        if (hasTagWindow) {
          if (s.tagReserved && s.tagReservedId !== targetTag.id && !targetAncestorIds.includes(s.tagReservedId)) continue;
          if (!s.matchingTagIds || !s.matchingTagIds.has(targetTag.id)) continue;
        } else if (s.tagReserved) {
          // Dedicated windows stay exclusive; other windows give their leftovers
          continue;
        }
        if (!task.ignore_breaks && s.is_break) continue;
        if (hasModeLogic && !isTaskActiveInMode(task, modeOf(s.dateStr).id, allTags)) continue;
        if (Array.isArray(task.allowed_cumulative_days) && !task.allowed_cumulative_days.includes(s.dayOfWeek)) continue;
        if (dayAllowed && !dayAllowed(s.dateStr)) continue;
        if (light && s.dateStr === todayStr && (light.closed || (!isDueToday(task) && todayCount >= todayLimit))) continue;
        if (s.dateStr === todayStr) todayCount++;
        result.push(s);
        if (limit && result.length >= limit) break;
      }
      return result;
    };

    const basePool = hasTagWindow ? (slotsByTagId.get(targetTag.id) || []) : allSlots;
    const sourceSlots = scheduledOccDateStr
      ? (slotsByDate.get(scheduledOccDateStr) || [])
      : basePool;

    const previous = previousByItem.get(task.id);
    const scanLimit = task.splittable && !previous ? slotsNeeded : 0;
    const onOwnDay = scheduledOccDateStr ? (dateStr) => dateStr === scheduledOccDateStr : null;
    let candidateSlots = filterSlots(sourceSlots, onOwnDay, deadlineMs, scanLimit);

    // Fallback: if the repeat's own day has no room, use an earlier day of its period only
    if (candidateSlots.length === 0 && task.scheduled_occurrence) {
      const occDeadlineMs = task.deadline ? new Date(task.deadline).getTime() : Infinity;
      candidateSlots = filterSlots(basePool, (dateStr) => isInRepeatPeriod(task, dateStr), occDeadlineMs, scanLimit);
    }

    let allocated = [];

    const kept = previous
      ? candidateSlots.filter(s => previous.some(([from, to]) => s.startMs >= from && s.endMs <= to))
      : [];

    if (task.splittable) {
      allocated = takeFirstN(kept, slotsNeeded);
      if (allocated.length < slotsNeeded) {
        const used = new Set(allocated);
        allocated = allocated
          .concat(takeFirstN(candidateSlots.filter(s => !used.has(s)), slotsNeeded - allocated.length))
          .sort((a, b) => a.startMs - b.startMs);
      }
    } else {
      allocated = findFirstContiguousBlock(kept, slotsNeeded) || findFirstContiguousBlock(candidateSlots, slotsNeeded);
      if (!allocated) {
        allocated = takeFirstN(candidateSlots, slotsNeeded);
        if (allocated.length > 0) {
          alerts.push({
            task_id: task.parent_task_id || task.id,
            level: 'orange',
            message: `Task "${task.title}" could not fit contiguously; forced split as fallback.`
          });
        }
      }
    }

    if (allocated.length < slotsNeeded) {
      const deficit = (slotsNeeded - allocated.length) * slotSizeHours;
      task._alert_level = 'red';
      alerts.push({
        task_id: task.parent_task_id || task.id,
        level: 'red',
        message: `Task "${task.title}" missing ${deficit.toFixed(2)}h before deadline/horizon.`,
        deficit_hours: deficit
      });
    }

    markSlotsOccupied(allocated);
    if (light && !isDueToday(task)) {
      lightSlotsLeft -= allocated.filter(s => s.dateStr === todayStr).length;
    }

    if (allocated.length < slotsNeeded) unfinishedKeys.add(task.id);
    if (allocated.length > 0) {
      recordTaskEnd(task.id, allocated[allocated.length - 1].endMs);
    }

    // Merge contiguous allocated slots into single blocks with stable deterministic IDs
    const mergedParts = mergeAllocatedSlots(allocated);
    for (let partIdx = 0; partIdx < mergedParts.length; partIdx++) {
      const part = mergedParts[partIdx];
      scheduledBlocks.push({
        id: buildStableBlockId(task, partIdx),
        task_id: task.parent_task_id || task.id,
        item_key: task.id,
        occurrence_id: task.occurrence_id || null,
        tag_id: targetTag ? targetTag.id : (Array.isArray(task.tag_ids) && task.tag_ids[0] ? task.tag_ids[0] : null),
        start: part.start,
        end: part.end,
        is_locked: false,
        is_recurring: Boolean(task.is_recurring_instance || task.parent_task_id),
        is_catchup: Boolean(task.is_catchup_instance),
        accumulated_index: task.accumulated_index || 0,
        alert_level: task._alert_level,
        is_split_part: mergedParts.length > 1,
        split_index: partIdx
      });
    }
  }

  // ── PHASE 9: Compute Alerts ────────────────────────────
  for (const task of schedulablePool) {
    if (task._alert_level === 'orange' && !alerts.some(a => a.task_id === task.id)) {
      alerts.push({
        task_id: task.id,
        level: 'orange',
        message: `Task "${task.title}" is approaching deadline.`,
        deadline: task.deadline
      });
    }
  }

  scheduledBlocks.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const dayModes = {};
  if (hasModeLogic) {
    const d = parseISOToLocalDate(nowObj);
    const endDay = parseISOToLocalDate(new Date(horizonMs));
    while (d.getTime() <= endDay.getTime()) {
      const dStr = formatDateISO(d);
      const info = modeInfoOf(dStr);
      if (info.mode.id !== NORMAL_MODE_ID) {
        dayModes[dStr] = {
          mode_id: info.mode.id,
          name: info.mode.name,
          icon: info.mode.icon || '',
          color: info.mode.color || '#64748B',
          label: info.label,
          source: info.source,
          event_id: info.event?.id || null
        };
      }
      d.setDate(d.getDate() + 1);
    }
  }

  return {
    computed_at: now,
    horizon_end: horizon,
    blocks: scheduledBlocks,
    alerts,
    tag_windows_computed: tagWindowsComputedList,
    day_modes: dayModes
  };
}
