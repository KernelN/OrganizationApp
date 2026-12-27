/**
 * Repairs combinations that no single device could have made: two edits that are
 * each fine on their own but not together. Every device applies the same rules to
 * the same data, so they all end up with the same result.
 */
import { detectCycleFromDependencies } from '../engine/dependency-resolver.js';
import { deriveRoutine } from '../engine/routine-state.js';

const order = (...keys) => (a, b) => {
  for (const key of keys) {
    const x = String(a[key] ?? '');
    const y = String(b[key] ?? '');
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

/**
 * @param {Object} data - { tasks, dependencies, tags, work_sessions, occurrences }
 * @returns {Array} Changes: { collection, id, data } (data null means delete)
 */
export function reconcile({ tasks = [], dependencies = [], tags = [], work_sessions = [], occurrences = [] }, now) {
  const changes = [];

  // Two devices each running something: the later start wins and the earlier one ends there
  const running = work_sessions.filter(s => !s.end && s.status !== 'skipped').sort(order('start', 'id'));
  for (let i = 0; i < running.length - 1; i++) {
    const session = running[i];
    const nextStart = running[i + 1].start;
    if (session.planned_end <= nextStart) continue;
    changes.push({ collection: 'work_sessions', id: session.id, data: { ...session, end: nextStart, status: 'confirmed' } });
  }

  // A before B on one device and B before A on the other: the newer link goes
  const kept = [];
  for (const dep of [...dependencies].sort(order('created_at', 'id'))) {
    if (detectCycleFromDependencies(kept, dep)) changes.push({ collection: 'dependencies', id: dep.id, data: null });
    else kept.push(dep);
  }

  // The same for tags placed inside each other: the last one moved goes to the top level
  const parents = new Map(tags.map(t => [t.id, t.parent_tag_id]));
  for (const tag of [...tags].sort(order('updated_at', 'id')).reverse()) {
    const seen = new Set([tag.id]);
    let parent = parents.get(tag.id);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      parent = parents.get(parent);
    }
    if (parent === tag.id) {
      parents.set(tag.id, null);
      changes.push({ collection: 'tags', id: tag.id, data: { ...tag, parent_tag_id: null } });
    }
  }

  for (const task of tasks) {
    if (task.status !== 'active' || !task.recurrence?.base) continue;
    const derived = deriveRoutine(task, occurrences, now);
    if (JSON.stringify(derived) !== JSON.stringify(task)) changes.push({ collection: 'tasks', id: task.id, data: derived });
  }

  return changes;
}
