import { diffHours } from '../utils/date-utils.js';

/**
 * Computes slack time for a task in hours: deadline - now - duration_hours.
 * @param {Object} task 
 * @param {Date|string} now 
 * @returns {number} slack in hours (Infinity if no deadline)
 */
export function computeSlack(task, now) {
  if (!task.deadline) return Infinity;
  const hoursUntilDeadline = diffHours(now, task.deadline);
  return hoursUntilDeadline - task.duration_hours;
}

/**
 * Computes Red/Orange/None alert level for a task.
 * @param {Object} task 
 * @param {Date|string} now 
 * @param {Array} allSlots 
 * @returns {'red'|'orange'|'none'}
 */
export function computeAlertLevel(task, now, allSlots = []) {
  if (!task.deadline) {
    return 'none';
  }

  const nowMs = new Date(now).getTime();
  const deadlineMs = new Date(task.deadline).getTime();

  if (deadlineMs <= nowMs) {
    return 'red';
  }

  // Count available slot hours between now and deadline
  let availableHours = 0;
  for (let i = 0; i < allSlots.length; i++) {
    const s = allSlots[i];
    const sStart = s.startMs !== undefined ? s.startMs : new Date(s.start).getTime();
    if (sStart >= deadlineMs) break;
    if (sStart < nowMs) continue;
    const sEnd = s.endMs !== undefined ? s.endMs : new Date(s.end).getTime();
    if (sEnd <= deadlineMs && !s.occupied && (!s.is_break || task.ignore_breaks)) {
      availableHours += s.duration_hours;
    }
  }

  if (availableHours < task.duration_hours) {
    return 'red';
  }

  if (typeof task.alert_window_hours === 'number' && task.alert_window_hours > 0) {
    const alertStartMs = deadlineMs - (task.alert_window_hours * 60 * 60 * 1000);
    if (nowMs >= alertStartMs) {
      return 'orange';
    }
  }

  return 'none';
}
