/**
 * Pausing a tag (CRONOGRAMA_V2_PLAN.md section 2.6). Only the tag the user paused
 * stores `paused_at` and `paused_until`; everything it covers is worked out here,
 * and the engine, web and phone all ask here. Pure: `now` is always passed in.
 */
import { advanceRecurrenceOccurrence, occurrenceId } from '../utils/date-utils.js';

const ms = value => new Date(value).getTime();

/** True when this tag itself (not an ancestor) is paused at `now`. */
export function isOwnPaused(tag, now) {
  return Boolean(tag?.paused_at) && (!tag.paused_until || ms(now) < ms(tag.paused_until));
}

/** The tag followed by its ancestors, nearest first. */
function chain(tagId, byId) {
  const list = [];
  const seen = new Set();
  for (let tag = byId.get(tagId); tag && !seen.has(tag.id); tag = byId.get(tag.parent_tag_id)) {
    seen.add(tag.id);
    list.push(tag);
  }
  return list;
}

const index = tags => new Map(tags.map(t => [t.id, t]));

/** Ids of a tag and every tag under it. */
export function subtree(tagId, tags) {
  const byId = index(tags);
  return new Set(tags.filter(t => chain(t.id, byId).some(a => a.id === tagId)).map(t => t.id));
}

/**
 * What is on hold at `now`.
 * @returns {{ tags: Map<string,{by:string, until:(string|null)}>, tasks: Set<string>, waiting: Map<string,string>, held: Set<string> }}
 *   `tasks` are paused, `waiting` maps an active task to the prerequisite holding it, `held` is both.
 */
export function pauseState(tags = [], tasks = [], dependencies = [], now) {
  const byId = index(tags);
  const pausedTags = new Map();
  for (const tag of tags) {
    // With several paused ancestors it comes back only when the last of them does
    let cover = null;
    for (const t of chain(tag.id, byId)) {
      if (!isOwnPaused(t, now)) continue;
      const until = t.paused_until || null;
      if (!cover || (cover.until && (!until || ms(until) > ms(cover.until)))) cover = { by: t.id, until };
    }
    if (cover) pausedTags.set(tag.id, cover);
  }

  const active = tasks.filter(t => t.status === 'active');
  const paused = new Set(active.filter(t => (t.tag_ids || []).some(id => pausedTags.has(id))).map(t => t.id));

  const waiting = new Map();
  const held = new Set(paused);
  if (paused.size) {
    const activeIds = new Set(active.map(t => t.id));
    const hard = dependencies.filter(d => d.type === 'hard' && activeIds.has(d.task_id));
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
  return { tags: pausedTags, tasks: paused, waiting, held };
}

/** The tag that decides when a task is scheduled: its deepest one with a time window, else its first. */
export function mainTagId(task, tags) {
  const byId = index(tags);
  const own = (task.tag_ids || []).map(id => byId.get(id)).filter(Boolean);
  const windowed = own.filter(t => t.time_window_mode && t.time_window_mode !== 'none');
  if (!windowed.length) return own[0]?.id || null;
  return windowed.sort((a, b) => chain(b.id, byId).length - chain(a.id, byId).length)[0].id;
}

/** Tasks that pausing a tag would stop although their main tag is not being paused. */
export function pauseImpact(tagId, tags, tasks, now) {
  const covered = subtree(tagId, tags);
  const already = pauseState(tags, tasks, [], now).tasks;
  return tasks.filter(t => t.status === 'active' && !already.has(t.id)
    && (t.tag_ids || []).some(id => covered.has(id))
    && !covered.has(mainTagId(t, tags)));
}

/**
 * Repeats that fell inside a pause and have no row yet. Written as ordinary
 * `skipped` rows, they never count as missed. Works after a pause has run out,
 * so write them before counting and before changing anything that decides them.
 */
export function pausedRepeats(tasks = [], tags = [], occurrences = [], now) {
  const byId = index(tags);
  const handled = new Set(occurrences.map(o => o.id));
  const nowMs = ms(now);
  const rows = [];

  for (const task of tasks) {
    const rule = task.recurrence;
    if (!rule || task.status !== 'active') continue;
    const spans = (task.tag_ids || [])
      .flatMap(id => chain(id, byId))
      .filter(t => t.paused_at)
      .map(t => [ms(t.paused_at), t.paused_until ? Math.min(ms(t.paused_until), nowMs + 1) : nowMs + 1])
      .filter(([from, to]) => to > from);
    if (!spans.length) continue;

    const last = Math.max(...spans.map(s => s[1]));
    // From the counting baseline: a device that had not heard of the pause may have moved past it
    let next = new Date(rule.base?.next_occurrence || rule.next_occurrence || task.created_at || now);
    for (let i = 0; i < 100000 && next.getTime() < last; i++) {
      const at = next.getTime();
      const id = occurrenceId(task.id, rule, next);
      if (!handled.has(id) && spans.some(([from, to]) => at >= from && at < to)) {
        handled.add(id);
        rows.push({ id, task_id: task.id, status: 'skipped', updated_at: new Date(nowMs).toISOString() });
      }
      next = advanceRecurrenceOccurrence(next, rule);
    }
  }
  return rows;
}

/**
 * Ends work on tasks that are on hold: a running session keeps the time worked,
 * an unanswered one is let go.
 * @returns {Array<Object>} The changed sessions
 */
export function pausedSessions(sessions = [], held = new Set(), now) {
  const nowMs = ms(now);
  return sessions
    .filter(s => !s.end && s.status !== 'skipped' && held.has(s.task_id))
    .map(s => ms(s.planned_end) > nowMs
      ? { ...s, end: new Date(Math.max(ms(s.start), nowMs)).toISOString(), status: 'confirmed' }
      : { ...s, end: s.planned_end, status: 'skipped' });
}
