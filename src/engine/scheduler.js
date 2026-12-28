import { generateTimeSlots, formatDateISO, parseHHMMToMins, getDayName } from '../utils/date-utils.js';
import { computeAlertLevel, computeSlack } from './alert-evaluator.js';
import { expandManualWindows, generateAutoWindows, subtractTimeWindows } from './tag-window-expander.js';
import { takeFirstN, findFirstContiguousBlock, markSlotsOccupied } from './slot-allocator.js';
import { processRecurrence } from './recurrence-engine.js';
import { planReserves, creditedMs, runningSession, lightDay, extraWorkMinutes } from './live-day.js';
import { pauseState } from './pause.js';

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
function hasWorkDayInPeriod(instance, workWindows) {
  const day = new Date(instance.scheduled_occurrence);
  // Seven days cover every weekday, however long the period is
  for (let i = 0; i < 7 && isInRepeatPeriod(instance, formatDateISO(day)); i++) {
    if ((workWindows[getDayName(day)] || []).length > 0) return true;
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
  // Paused tasks, and those waiting for one, are not planned; paused tags get no windows
  const pause = pauseState(allTags, allTasks, dependencies, now);
  const tasks = pause.held.size ? allTasks.filter(t => !pause.held.has(t.id)) : allTasks;
  const tags = pause.tags.size ? allTags.filter(t => !pause.tags.has(t.id)) : allTags;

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
  const horizonMs = endOfDay(Math.max(farthestDeadline || 0, fallbackHorizonMs));
  // Repeats stop a day earlier, unless a deadline reaches further: that many days of
  // them, each with its whole day to fit in
  const repeatsEnd = new Date(endOfDay(Math.max(farthestDeadline || 0, fallbackHorizonMs - 24 * 60 * 60 * 1000))).toISOString();
  const horizon = new Date(horizonMs).toISOString();

  const slotSizeHours = (settings.slot_granularity_minutes || 15) / 60;
  // Schedule today's work from `now` only (never place unfinished work in past hours)
  const allSlots = generateTimeSlots(nowObj, horizon, settings.work_windows || {}, settings.break_windows || {}, slotSizeHours, extraWorkMinutes(live.events));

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
  // A session still open on a held task no longer takes up the present
  const sessions = (live.sessions || []).filter(s => s.end || !pause.held.has(s.task_id));
  const running = runningSession(sessions, nowMs);
  const reserves = planReserves({
    nowMs,
    horizonMs,
    live: { ...live, sessions },
    workWindows: settings.work_windows || {},
    busy: scheduledBlocks.map(b => ({ startMs: new Date(b.start).getTime(), endMs: new Date(b.end).getTime() }))
  });
  for (const { listed, ...block } of reserves) {
    markOverlappingSlotsOccupied(new Date(block.start).getTime(), new Date(block.end).getTime());
    if (listed) scheduledBlocks.push(block);
    if (block.is_current && block.item_key) recordTaskEnd(block.item_key, new Date(block.end).getTime());
  }

  // ── PHASE 2: Compute Tag Time Windows (Hierarchical) ──
  const tagWindowMap = {};
  const tagWindowsComputedList = [];
  const globalDayCursors = {};
  const subtagDayCursors = {};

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

  // Sort tags by hierarchy depth, and manual before auto within same depth
  const sortedTags = [...tags].sort((a, b) => {
    const depthDiff = getDepth(a.id) - getDepth(b.id);
    if (depthDiff !== 0) return depthDiff;
    if (a.time_window_mode === 'manual' && b.time_window_mode !== 'manual') return -1;
    if (a.time_window_mode !== 'manual' && b.time_window_mode === 'manual') return 1;
    return 0;
  });

  // Process all tags in topological hierarchy order
  for (const tag of sortedTags) {
    if (!tag.time_window_mode || tag.time_window_mode === 'none') continue;

    const parentWindows = tag.parent_tag_id ? tagWindowMap[tag.parent_tag_id] : null;
    const activeDayCursors = tag.parent_tag_id
      ? (subtagDayCursors[tag.parent_tag_id] = subtagDayCursors[tag.parent_tag_id] || {})
      : globalDayCursors;

    if (tag.time_window_mode === 'manual') {
      tagWindowMap[tag.id] = expandManualWindows(tag.time_windows || {}, now, horizon, parentWindows);
      for (const [dateStr, winList] of Object.entries(tagWindowMap[tag.id])) {
        for (const w of winList) {
          if (!activeDayCursors[dateStr] || w.end > activeDayCursors[dateStr]) {
            activeDayCursors[dateStr] = w.end;
          }
        }
      }
    } else if (tag.time_window_mode === 'auto' && tag.auto_expand_config) {
      const tagTasks = tasks.filter(t => Array.isArray(t.tag_ids) && t.tag_ids.includes(tag.id) && t.status === 'active' && !t.manual_schedule);
      const totalHoursNeeded = tagTasks.reduce((sum, t) => sum + (t.duration_hours || 0), 0);

      const assignedDays = tag.auto_expand_config.assigned_days || [0, 1, 2, 3, 4];
      const minDaily = typeof tag.auto_expand_config.minimum_daily_hours === 'number' ? tag.auto_expand_config.minimum_daily_hours : 1.0;
      const startDate = tag.start_date && new Date(tag.start_date) > nowObj ? tag.start_date : now;
      const endDate = tag.deadline || horizon;

      // Count assigned active days in range
      let activeDaysCount = 0;
      const tempCurr = new Date(startDate);
      const tempEndMs = new Date(endDate).getTime();
      while (tempCurr.getTime() <= tempEndMs) {
        const dayIdx = (tempCurr.getDay() + 6) % 7;
        if (assignedDays.includes(dayIdx)) activeDaysCount++;
        tempCurr.setDate(tempCurr.getDate() + 1);
      }

      const requiredDailyHours = activeDaysCount > 0 && totalHoursNeeded > 0
        ? Math.max(minDaily, totalHoursNeeded / activeDaysCount)
        : minDaily;

      // If subtag, subtract any sibling manual windows from parent windows
      let effectiveParent = parentWindows;
      if (tag.parent_tag_id && parentWindows) {
        effectiveParent = {};
        for (const [dateStr, baseWins] of Object.entries(parentWindows)) {
          const siblingWins = [];
          for (const s of tags) {
            if (s.parent_tag_id === tag.parent_tag_id && s.id !== tag.id && s.time_window_mode === 'manual') {
              if (tagWindowMap[s.id] && tagWindowMap[s.id][dateStr]) {
                siblingWins.push(...tagWindowMap[s.id][dateStr]);
              }
            }
          }
          effectiveParent[dateStr] = subtractTimeWindows(baseWins, siblingWins);
        }
      }

      tagWindowMap[tag.id] = generateAutoWindows(
        assignedDays,
        requiredDailyHours,
        settings.work_windows || {},
        settings.break_windows || {},
        startDate,
        endDate,
        activeDayCursors,
        effectiveParent
      );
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

    const ancestorIds = getAncestorIds(tag.id);
    for (const [dateStr, windowList] of Object.entries(tagWindows)) {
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
            for (let ai = 0; ai < ancestorIds.length; ai++) {
              const aId = ancestorIds[ai];
              if (!slot.matchingTagIds.has(aId)) {
                slot.matchingTagIds.add(aId);
                addSlotToTagIndex(aId, slot);
              }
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
    if (instance.is_recurring_instance && !hasWorkDayInPeriod(instance, settings.work_windows || {})) continue;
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
    task._alert_level = computeAlertLevel(task, now, allSlots);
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

  return {
    computed_at: now,
    horizon_end: horizon,
    blocks: scheduledBlocks,
    alerts,
    tag_windows_computed: tagWindowsComputedList
  };
}
