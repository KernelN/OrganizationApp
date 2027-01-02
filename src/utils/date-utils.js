const DAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/**
 * Safely converts a Date object, ISO date string ('YYYY-MM-DD'), or full ISO timestamp into a local Date object at 00:00:00.
 * @param {Date|string} date 
 * @returns {Date}
 */
export function parseISOToLocalDate(date) {
  if (!date) return new Date();
  if (date instanceof Date) return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (typeof date === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [y, m, d] = date.split('-').map(Number);
      return new Date(y, m - 1, d);
    }
    // Date-only values saved via new Date('YYYY-MM-DD').toISOString() are UTC midnight
    if (/^\d{4}-\d{2}-\d{2}T00:00:00(\.000)?Z$/.test(date)) {
      const [y, m, d] = date.slice(0, 10).split('-').map(Number);
      return new Date(y, m - 1, d);
    }
  }
  const d = new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Returns 0-based day of week where 0 = Monday and 6 = Sunday.
 * @param {Date|string} date 
 * @returns {number} 0..6
 */
export function getDayOfWeekIndex(date) {
  const d = parseISOToLocalDate(date);
  const jsDay = d.getDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  return (jsDay + 6) % 7;   // Convert to 0 = Mon ... 6 = Sun
}

/**
 * Returns lowercase day name ('monday'...'sunday') for a date.
 * @param {Date|string} date 
 * @returns {string}
 */
export function getDayName(date) {
  return DAY_NAMES[getDayOfWeekIndex(date)];
}

/**
 * Converts 'HH:MM' string and Date base to a Date object.
 * @param {Date|string} baseDate 
 * @param {string} timeStr - 'HH:MM'
 * @returns {Date}
 */
export function parseHHMM(baseDate, timeStr) {
  const [hours, minutes] = timeStr.split(':').map(Number);
  const d = parseISOToLocalDate(baseDate);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

/**
 * Converts 'HH:MM' string to minutes from midnight (0..1440).
 * @param {string} hhmmStr 
 * @returns {number}
 */
export function parseHHMMToMins(hhmmStr) {
  if (!hhmmStr || typeof hhmmStr !== 'string') return 0;
  const [h, m] = hhmmStr.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Formats a Date object as 'HH:MM' 24h string.
 * @param {Date|string} date 
 * @returns {string} 'HH:MM'
 */
export function formatHHMM(date) {
  const d = new Date(date);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * Formats a Date object as local ISO date string 'YYYY-MM-DD'.
 * @param {Date|string} date 
 * @returns {string}
 */
export function formatDateISO(date) {
  if (!date) return '';
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return date;
  }
  const d = new Date(date);
  if (isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Computes difference between two Date objects or ISO strings in decimal hours.
 * @param {Date|string} start 
 * @param {Date|string} end 
 * @returns {number} hours
 */
export function diffHours(start, end) {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  return Math.max(0, (e - s) / (1000 * 60 * 60));
}

/**
 * Adds decimal hours to a Date object and returns a new Date.
 * @param {Date|string} date 
 * @param {number} hours 
 * @returns {Date}
 */
export function addHours(date, hours) {
  const d = new Date(date);
  d.setTime(d.getTime() + Math.round(hours * 60 * 60 * 1000));
  return d;
}

/**
 * Adds N days to a Date object and returns a new Date.
 * @param {Date|string} date 
 * @param {number} days 
 * @returns {Date}
 */
export function addDays(date, days) {
  const d = parseISOToLocalDate(date);
  d.setDate(d.getDate() + days);
  return d;
}

class TimeSlot {
  constructor(startMs, endMs, dateStr, startMins, endMins, dayOfWeek, durationHours, isBreak) {
    this.startMs = startMs;
    this.endMs = endMs;
    this.dateStr = dateStr;
    this.startMins = startMins;
    this.endMins = endMins;
    this.dayOfWeek = dayOfWeek;
    this.duration_hours = durationHours;
    this.is_break = isBreak;
    this.occupied = false;
    this.tagReserved = false;
  }
  get start() {
    return new Date(this.startMs).toISOString();
  }
  get end() {
    return new Date(this.endMs).toISOString();
  }
}

/**
 * Generates all discrete time slots between now and horizon according to work and break windows.
 * @param {Date|string} now 
 * @param {Date|string} horizon 
 * @param {Object} workWindows - { monday: [{start, end}], ... }
 * @param {Object} breakWindows - { monday: [{start, end}], ... }
 * @param {number} slotSizeHours - e.g. 0.25 for 15 minutes
 * @param {Object|null} [extraMinutesByDate] - Optional map of YYYY-MM-DD -> extra minutes extending that day's last work window
 * @param {Function|null} [workWindowsForDate] - Optional (dateStr, dayName) => [{start, end}] override (e.g. paused days & custom modes)
 * @returns {Array<{ start: string, end: string, dayOfWeek: number, duration_hours: number, is_break: boolean, occupied: boolean, tagReserved: boolean }>}
 */
export function generateTimeSlots(now, horizon, workWindows = {}, breakWindows = {}, slotSizeHours = 0.25, extraMinutesByDate = null, workWindowsForDate = null) {
  const slots = [];
  const startLocal = new Date(now);
  const endLocal = new Date(horizon);
  const endMs = endLocal.getTime();

  // Round startLocal up to the next slot boundary
  const slotMs = Math.round(slotSizeHours * 60 * 60 * 1000);
  const slotMins = Math.round(slotSizeHours * 60);
  const minStartMs = Math.ceil(startLocal.getTime() / slotMs) * slotMs;

  if (minStartMs >= endMs || slotMins <= 0) {
    return slots;
  }

  const parseWindowList = (raw) => (raw || [])
    .map(w => ({ startMins: parseHHMMToMins(w.start), endMins: parseHHMMToMins(w.end) }))
    .filter(w => w.startMins < w.endMins)
    .sort((a, b) => a.startMins - b.startMins);

  // Pre-parse work and break windows per day name once
  const parsedWork = {};
  const parsedBreaks = {};
  for (const dayName of DAY_NAMES) {
    parsedWork[dayName] = parseWindowList(workWindows[dayName]);

    const rawBreaks = breakWindows[dayName] || [];
    parsedBreaks[dayName] = rawBreaks
      .map(b => ({ startMins: parseHHMMToMins(b.start), endMins: parseHHMMToMins(b.end) }))
      .filter(b => b.startMins < b.endMins);
  }

  // Iterate day-by-day from the local day of minStartMs through endLocal
  const dayCursor = parseISOToLocalDate(new Date(minStartMs));

  while (dayCursor.getTime() < endMs) {
    const year = dayCursor.getFullYear();
    const month = dayCursor.getMonth();
    const day = dayCursor.getDate();
    const dayIdx = (dayCursor.getDay() + 6) % 7;
    const dayName = DAY_NAMES[dayIdx];
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const extraMins = extraMinutesByDate ? (extraMinutesByDate[dateStr] || 0) : 0;
    let dayWorkWindows = workWindowsForDate
      ? parseWindowList(workWindowsForDate(dateStr, dayName))
      : parsedWork[dayName];
    if (extraMins > 0) {
      if (dayWorkWindows.length > 0) {
        dayWorkWindows = dayWorkWindows.map((w, idx) => idx === dayWorkWindows.length - 1
          ? { startMins: w.startMins, endMins: Math.min(1440, w.endMins + extraMins) }
          : w);
      } else {
        const baseMins = dateStr === formatDateISO(startLocal)
          ? startLocal.getHours() * 60 + startLocal.getMinutes()
          : 9 * 60;
        const startMins = Math.ceil(baseMins / slotMins) * slotMins;
        if (startMins < 1440) {
          dayWorkWindows = [{ startMins, endMins: Math.min(1440, startMins + extraMins) }];
        }
      }
    }

    if (dayWorkWindows.length > 0) {
      const dayBreakWindows = parsedBreaks[dayName];
      const dayStartDate = new Date(year, month, day, 0, 0, 0, 0);
      const dayEndDate = new Date(year, month, day, 23, 59, 0, 0);
      const dayMidnightMs = dayStartDate.getTime();
      const isDstDay = dayStartDate.getTimezoneOffset() !== dayEndDate.getTimezoneOffset();
      let lastSlotStartMins = -1;

      for (const w of dayWorkWindows) {
        let sMins = Math.max(w.startMins, lastSlotStartMins + slotMins);
        // Align to slotMins grid relative to midnight
        const rem = sMins % slotMins;
        if (rem !== 0) sMins += (slotMins - rem);

        while (sMins + slotMins <= w.endMins) {
          const eMins = sMins + slotMins;
          const sStartMs = isDstDay
            ? new Date(year, month, day, 0, sMins, 0, 0).getTime()
            : dayMidnightMs + sMins * 60000;

          if (sStartMs >= endMs) break;

          if (sStartMs >= minStartMs) {
            const sEndMs = sStartMs + slotMs;

            let isBreak = false;
            for (let bIdx = 0; bIdx < dayBreakWindows.length; bIdx++) {
              const b = dayBreakWindows[bIdx];
              if (sMins < b.endMins && eMins > b.startMins) {
                isBreak = true;
                break;
              }
            }

            slots.push(new TimeSlot(sStartMs, sEndMs, dateStr, sMins, eMins, dayIdx, slotSizeHours, isBreak));
            lastSlotStartMins = sMins;
          }

          sMins += slotMins;
        }
      }
    }

    dayCursor.setDate(dayCursor.getDate() + 1);
  }

  return slots;
}

/**
 * Returns the date of the Nth weekday in a given month (0-indexed month, 0=Mon..6=Sun).
 * If nth is 5 or -1, returns the last occurrence of that weekday in the month.
 * @param {number} year 
 * @param {number} month - 0-indexed (0=Jan..11=Dec)
 * @param {number} nth - 1..4, or 5 / -1 for last
 * @param {number} dayOfWeek - 0=Mon..6=Sun
 * @returns {Date}
 */
export function getNthWeekdayOfMonth(year, month, nth, dayOfWeek) {
  const matchingDates = [];
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day);
    if (getDayOfWeekIndex(d) === dayOfWeek) {
      matchingDates.push(d);
    }
  }

  if (matchingDates.length === 0) {
    return new Date(year, month, 1);
  }

  if (nth === -1 || nth > matchingDates.length) {
    return matchingDates[matchingDates.length - 1];
  }

  return matchingDates[nth - 1];
}

/**
 * Calculates the next occurrence timestamp given a reference date and recurrence rule.
 * @param {Date|string} currentDate 
 * @param {Object} rule 
 * @returns {Date}
 */
export function advanceRecurrenceOccurrence(currentDate, rule) {
  if (!rule) return new Date(currentDate);
  const curr = new Date(currentDate);
  const interval = Math.max(1, rule.interval || 1);

  switch (rule.type) {
    case 'hourly': {
      return new Date(curr.getTime() + (interval * 60 * 60 * 1000));
    }

    case 'daily': {
      const next = new Date(curr);
      next.setDate(next.getDate() + interval);
      return next;
    }

    case 'weekly': {
      const days = Array.isArray(rule.days_of_week) && rule.days_of_week.length > 0
        ? [...rule.days_of_week].sort((a, b) => a - b)
        : [getDayOfWeekIndex(curr)];

      const currentDayIdx = getDayOfWeekIndex(curr);
      // Look for a day later in the same week
      const nextDayThisWeek = days.find(d => d > currentDayIdx);

      if (nextDayThisWeek !== undefined) {
        const diffDays = nextDayThisWeek - currentDayIdx;
        const next = new Date(curr);
        next.setDate(next.getDate() + diffDays);
        return next;
      } else {
        // Jump interval weeks and pick the first matching day
        const daysUntilNextWeek = (7 - currentDayIdx) + ((interval - 1) * 7) + days[0];
        const next = new Date(curr);
        next.setDate(next.getDate() + daysUntilNextWeek);
        return next;
      }
    }

    case 'monthly': {
      const targetYear = curr.getFullYear();
      const targetMonth = curr.getMonth() + interval;
      const targetDate = new Date(targetYear, targetMonth, 1, curr.getHours(), curr.getMinutes(), curr.getSeconds());

      if (rule.monthly_mode === 'nth_weekday' && rule.nth_weekday) {
        const nth = rule.nth_weekday.nth || 1;
        const dayOfWeek = rule.nth_weekday.day_of_week ?? 0;
        const resultDate = getNthWeekdayOfMonth(targetDate.getFullYear(), targetDate.getMonth(), nth, dayOfWeek);
        resultDate.setHours(curr.getHours(), curr.getMinutes(), curr.getSeconds(), 0);
        return resultDate;
      } else {
        // Day of month (e.g. 15th)
        const targetDay = rule.day_of_month || curr.getDate();
        const maxDays = new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 0).getDate();
        const clampedDay = Math.min(targetDay, maxDays);
        targetDate.setDate(clampedDay);
        return targetDate;
      }
    }

    default: {
      const next = new Date(curr);
      next.setDate(next.getDate() + interval);
      return next;
    }
  }
}

/**
 * Identifier of one repeat of a routine. Built from task and date so that two
 * devices marking the same repeat agree. Hourly routines need the time too.
 * @param {string} taskId
 * @param {Object} rule
 * @param {Date|string} occurrence
 * @returns {string}
 */
export function occurrenceId(taskId, rule, occurrence) {
  const when = rule?.type === 'hourly' ? new Date(occurrence).toISOString() : formatDateISO(occurrence);
  return `${taskId}:${when}`;
}

/**
 * Checks for missed occurrences for a recurring task and computes new state.
 * @param {Object} task 
 * @param {Date|string} now 
 * @param {Set<string>} [handled] - Ids of repeats already done, skipped or moved
 * @returns {{ missedCount: number, newNextOccurrence: string, newAccumulatedCount: number }}
 */
export function checkMissedOccurrences(task, now, handled = new Set()) {
  if (!task.recurrence || task.status !== 'active') {
    return {
      missedCount: 0,
      newNextOccurrence: task.recurrence?.next_occurrence || null,
      newAccumulatedCount: task.accumulated_count || 0
    };
  }

  const nowMs = new Date(now).getTime();
  const rule = task.recurrence;
  let nextOccurrence = rule.next_occurrence ? new Date(rule.next_occurrence) : new Date(task.created_at || now);

  let missedCount = 0;
  let passed = 0;
  while (nextOccurrence.getTime() <= nowMs) {
    passed++;
    if (!handled.has(occurrenceId(task.id, rule, nextOccurrence))) missedCount++;
    nextOccurrence = advanceRecurrenceOccurrence(nextOccurrence, rule);
  }

  let newAccumulatedCount = task.accumulated_count || 0;
  if (passed > 0 && missedCount === 0) {
    return { missedCount: 0, advanced: true, newNextOccurrence: nextOccurrence.toISOString(), newAccumulatedCount };
  }
  if (missedCount > 0) {
    if (rule.accumulates) {
      const cap = rule.accumulation_cap || 5;
      newAccumulatedCount = Math.min(newAccumulatedCount + missedCount, cap);
    } else {
      newAccumulatedCount = 0;
    }
  }

  return {
    missedCount,
    newNextOccurrence: nextOccurrence.toISOString(),
    newAccumulatedCount
  };
}

/**
 * Formats duration in hours into a concise string:
 * - If less than 1 hour (< 1h): formatted in minutes (e.g. 0.5h -> "30m", 0.75h -> "45m")
 * - If 1 hour or more (>= 1h): formatted in hours up to 2 decimal places with trailing zeros stripped (e.g. 1.25h -> "1.25h", 1.5h -> "1.5h", 2h -> "2h")
 * @param {number} hours 
 * @returns {string}
 */
export function formatDuration(hours) {
  if (typeof hours !== 'number' || isNaN(hours) || hours <= 0) {
    return '0m';
  }
  const totalMins = Math.round(hours * 60);
  if (totalMins < 60) {
    return `${totalMins}m`;
  }
  const roundedHours = parseFloat(hours.toFixed(2));
  return `${roundedHours}h`;
}

/** A stored instant as the local "YYYY-MM-DDTHH:mm" that date inputs expect. */
export function toLocalInput(date) {
  if (!date) return '';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
