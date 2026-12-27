import { computeSchedule } from '../src/engine/scheduler.js';

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`❌ FAIL: ${message}`);
    failed++;
  }
}

/**
 * Helper to create a local ISO-like timestamp string for a given YYYY-MM-DD and HH:MM
 * so tests are completely independent of the runner's timezone.
 */
function localISO(dateStr, hhmm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  return new Date(y, m - 1, d, h, min, 0, 0).toISOString();
}

const STANDARD_WORK_WINDOWS = {
  monday: [{ start: '09:00', end: '17:00' }],
  tuesday: [{ start: '09:00', end: '17:00' }],
  wednesday: [{ start: '09:00', end: '17:00' }],
  thursday: [{ start: '09:00', end: '17:00' }],
  friday: [{ start: '09:00', end: '17:00' }],
  saturday: [],
  sunday: []
};

const BASE_SETTINGS = {
  scheduling_horizon_days: 7,
  slot_granularity_minutes: 15,
  work_windows: STANDARD_WORK_WINDOWS,
  break_windows: {
    monday: [],
    tuesday: [],
    wednesday: [],
    thursday: [],
    friday: [],
    saturday: [],
    sunday: []
  }
};

console.log('--- Testing Phase 1 Engine Fixes ---');

// ── 1. Scheduling from `now` only (never in past hours today) ──────────────
{
  const now = localISO('2026-08-10', '13:00'); // Monday 13:00
  const task = {
    id: 'TASK_NOW',
    title: 'Afternoon Task',
    duration_hours: 2,
    priority: 5,
    status: 'active',
    splittable: true
  };

  const schedule = computeSchedule([task], [], [], BASE_SETTINGS, now);
  const taskBlocks = schedule.blocks.filter(b => b.task_id === 'TASK_NOW');
  assert(taskBlocks.length > 0, '1a. Task is scheduled');
  const earliestStart = Math.min(...taskBlocks.map(b => new Date(b.start).getTime()));
  assert(
    earliestStart >= new Date(now).getTime(),
    `1b. Unfinished work starts at or after now (${new Date(earliestStart).toISOString()} >= ${now})`
  );
}

// ── 2. Hard dependencies: dependent never starts before prerequisite ends ──
{
  const now = localISO('2026-08-10', '09:00'); // Monday 09:00

  // 2a. Urgent (red/high-priority) Task A depends on low-priority Task B
  const taskA = {
    id: 'DEP_A',
    title: 'Urgent Dependent Task',
    duration_hours: 1,
    priority: 100,
    deadline: localISO('2026-08-10', '12:00'),
    alert_window_hours: 24,
    status: 'active',
    splittable: false
  };
  const taskB = {
    id: 'DEP_B',
    title: 'Prerequisite Task',
    duration_hours: 1,
    priority: 1,
    status: 'active',
    splittable: false
  };
  const deps = [{ id: 'D1', task_id: 'DEP_A', depends_on_id: 'DEP_B', type: 'hard' }];

  const schedule = computeSchedule([taskA, taskB], [], deps, BASE_SETTINGS, now);
  const blocksA = schedule.blocks.filter(b => b.task_id === 'DEP_A');
  const blocksB = schedule.blocks.filter(b => b.task_id === 'DEP_B');
  assert(blocksA.length > 0 && blocksB.length > 0, '2a. Both dependent and prerequisite tasks are scheduled');
  const endB = Math.max(...blocksB.map(b => new Date(b.end).getTime()));
  const startA = Math.min(...blocksA.map(b => new Date(b.start).getTime()));
  assert(
    startA >= endB,
    `2b. Urgent dependent task A starts at or after prerequisite B ends (A start=${new Date(startA).toISOString()}, B end=${new Date(endB).toISOString()})`
  );

  // 2c. Dependent task A (untagged) depends on locked Task C at 14:00-15:00
  const taskC = {
    id: 'DEP_LOCKED',
    title: 'Locked Prerequisite',
    duration_hours: 1,
    priority: 1,
    status: 'active',
    manual_schedule: {
      start: localISO('2026-08-10', '14:00'),
      end: localISO('2026-08-10', '15:00')
    }
  };
  const taskD = {
    id: 'DEP_AFTER_LOCKED',
    title: 'After Locked Task',
    duration_hours: 1,
    priority: 50,
    status: 'active',
    splittable: false
  };
  const deps2 = [{ id: 'D2', task_id: 'DEP_AFTER_LOCKED', depends_on_id: 'DEP_LOCKED', type: 'hard' }];
  const schedule2 = computeSchedule([taskC, taskD], [], deps2, BASE_SETTINGS, now);
  const blocksD = schedule2.blocks.filter(b => b.task_id === 'DEP_AFTER_LOCKED');
  const startD = Math.min(...blocksD.map(b => new Date(b.start).getTime()));
  const endC = new Date(localISO('2026-08-10', '15:00')).getTime();
  assert(
    startD >= endC,
    `2c. Dependent task starts after locked prerequisite ends (D start=${new Date(startD).toISOString()}, C end=${new Date(endC).toISOString()})`
  );
}

// ── 3. Deadline enforcement & shortfall alert ──────────────────────────────
{
  const now = localISO('2026-08-10', '15:00'); // Monday 15:00 (2h left until 17:00)
  const deadline = localISO('2026-08-10', '17:00');
  const task = {
    id: 'DEADLINE_SHORTFALL',
    title: 'Too Long For Deadline',
    duration_hours: 4,
    priority: 10,
    deadline,
    status: 'active',
    splittable: true
  };

  const schedule = computeSchedule([task], [], [], BASE_SETTINGS, now);
  const taskBlocks = schedule.blocks.filter(b => b.task_id === 'DEADLINE_SHORTFALL');
  const anyAfterDeadline = taskBlocks.some(b => new Date(b.end).getTime() > new Date(deadline).getTime());
  assert(!anyAfterDeadline, '3a. No block of deadline-constrained task lands after its deadline');

  const shortfallAlert = schedule.alerts.find(
    a => a.task_id === 'DEADLINE_SHORTFALL' && a.level === 'red' && typeof a.deficit_hours === 'number'
  );
  assert(
    Boolean(shortfallAlert) && Math.abs(shortfallAlert.deficit_hours - 2) < 0.01,
    `3b. Red shortfall alert reports 2h deficit before deadline (got ${shortfallAlert ? shortfallAlert.deficit_hours : 'none'})`
  );
}

// ── 4. Off-grid locked tasks block every touched slot ──────────────────────
{
  const now = localISO('2026-08-10', '09:00');
  const lockedTask = {
    id: 'LOCKED_OFFGRID',
    title: 'Doctor Appointment',
    duration_hours: 0.75,
    priority: 5,
    status: 'active',
    manual_schedule: {
      start: localISO('2026-08-10', '09:05'),
      end: localISO('2026-08-10', '09:50')
    }
  };
  const autoTask = {
    id: 'AUTO_AROUND_LOCKED',
    title: 'Flexible Work',
    duration_hours: 1,
    priority: 5,
    status: 'active',
    splittable: true
  };

  const schedule = computeSchedule([lockedTask, autoTask], [], [], BASE_SETTINGS, now);
  const lockedStart = new Date(localISO('2026-08-10', '09:05')).getTime();
  const lockedEnd = new Date(localISO('2026-08-10', '09:50')).getTime();
  const autoBlocks = schedule.blocks.filter(b => b.task_id === 'AUTO_AROUND_LOCKED');

  const overlapsLocked = autoBlocks.some(b => {
    const bStart = new Date(b.start).getTime();
    const bEnd = new Date(b.end).getTime();
    return bStart < lockedEnd && bEnd > lockedStart;
  });
  assert(!overlapsLocked, '4a. Auto task does not overlap off-grid locked block (09:05-09:50)');
  const firstAutoStart = Math.min(...autoBlocks.map(b => new Date(b.start).getTime()));
  assert(
    firstAutoStart >= new Date(localISO('2026-08-10', '10:00')).getTime(),
    `4b. Auto task starts at or after 10:00 (all touched slots 09:00-10:00 reserved), got ${new Date(firstAutoStart).toISOString()}`
  );
}

// ── 5. Stable block IDs across runs ────────────────────────────────────────
{
  const now = localISO('2026-08-10', '09:00');
  const tasks = [
    { id: 'STABLE_1', title: 'One-off Task', duration_hours: 1, priority: 5, status: 'active', splittable: true },
    {
      id: 'STABLE_LOCKED',
      title: 'Locked Meeting',
      duration_hours: 1,
      priority: 5,
      status: 'active',
      manual_schedule: { start: localISO('2026-08-10', '11:00'), end: localISO('2026-08-10', '12:00') }
    },
    {
      id: 'STABLE_REC',
      title: 'Daily Standup',
      duration_hours: 0.5,
      priority: 5,
      status: 'active',
      splittable: false,
      recurrence: { type: 'daily', interval: 1, next_occurrence: localISO('2026-08-10', '10:00') }
    }
  ];

  const run1 = computeSchedule(tasks, [], [], BASE_SETTINGS, now);
  const run2 = computeSchedule(tasks, [], [], BASE_SETTINGS, now);

  assert(run1.blocks.length === run2.blocks.length && run1.blocks.length > 0, '5a. Same number of blocks across runs');
  const idsMatch = run1.blocks.every((b, idx) => b.id === run2.blocks[idx].id);
  assert(idsMatch, '5b. All block IDs are deterministic and identical across runs');
  const uniqueIds = new Set(run1.blocks.map(b => b.id));
  assert(uniqueIds.size === run1.blocks.length, '5c. All block IDs within a schedule are unique');
}

// ── 6. Engine returns merged contiguous blocks ─────────────────────────────
{
  const now = localISO('2026-08-10', '09:00');
  const settingsWithBreak = {
    ...BASE_SETTINGS,
    break_windows: {
      ...BASE_SETTINGS.break_windows,
      monday: [{ start: '11:00', end: '12:00' }]
    }
  };
  const contiguousTask = {
    id: 'MERGED_1',
    title: '2h Contiguous Task',
    duration_hours: 2,
    priority: 10,
    status: 'active',
    splittable: true
  };
  const splitTask = {
    id: 'MERGED_SPLIT',
    title: '2h Split Task',
    duration_hours: 2,
    priority: 5,
    status: 'active',
    splittable: true
  };

  // Place a 1h task first so splitTask (2h) starts at 10:00, hits 11:00-12:00 break, resumes 12:00-13:00
  const filler = {
    id: 'FILLER',
    title: '1h Filler',
    duration_hours: 1,
    priority: 20,
    status: 'active',
    splittable: true
  };

  const s1 = computeSchedule([contiguousTask], [], [], BASE_SETTINGS, now);
  const b1 = s1.blocks.filter(b => b.task_id === 'MERGED_1');
  assert(b1.length === 1, `6a. 2h contiguous task is returned as 1 merged block (got ${b1.length})`);
  assert(
    b1.length === 1 && (new Date(b1[0].end) - new Date(b1[0].start)) === 2 * 3600 * 1000,
    '6b. Merged block spans full 2 hours'
  );

  const s2 = computeSchedule([filler, splitTask], [], [], settingsWithBreak, now);
  const bSplit = s2.blocks.filter(b => b.task_id === 'MERGED_SPLIT');
  assert(bSplit.length === 2, `6c. 2h task split around a break is returned as 2 merged blocks (got ${bSplit.length})`);
  assert(
    bSplit.length === 2 && bSplit[0].is_split_part === true && bSplit[0].split_index === 0 && bSplit[1].split_index === 1,
    '6d. Split merged blocks have correct is_split_part and split_index'
  );
}

// ── 7. Performance: 60 tasks, 8 tags, 1-year horizon < 50 ms ──────────────
{
  const now = localISO('2026-08-10', '09:00');
  const tags = [];
  for (let i = 0; i < 8; i++) {
    tags.push({
      id: `TAG_${i}`,
      name: `Tag ${i}`,
      color: '#6366F1',
      time_window_mode: i % 2 === 0 ? 'manual' : 'auto',
      needs_dedicated_timeslot: i % 2 === 0,
      time_windows: i % 2 === 0 ? {
        monday: [{ start: `${String(9 + i).padStart(2, '0')}:00`, end: `${String(10 + i).padStart(2, '0')}:00` }],
        wednesday: [{ start: `${String(9 + i).padStart(2, '0')}:00`, end: `${String(10 + i).padStart(2, '0')}:00` }],
        friday: [{ start: `${String(9 + i).padStart(2, '0')}:00`, end: `${String(10 + i).padStart(2, '0')}:00` }]
      } : {},
      auto_expand_config: i % 2 === 1 ? {
        assigned_days: [1, 3],
        minimum_daily_hours: 1
      } : null
    });
  }

  const tasks = [];
  for (let i = 0; i < 60; i++) {
    tasks.push({
      id: `PERF_TASK_${i}`,
      title: `Task ${i}`,
      duration_hours: 1 + (i % 3) * 0.5,
      priority: i % 10,
      status: 'active',
      splittable: true,
      tag_ids: i < 40 ? [`TAG_${i % 8}`] : [],
      deadline: i === 0 ? localISO('2027-08-10', '17:00') : null
    });
  }

  const t0 = performance.now();
  const schedule = computeSchedule(tasks, tags, [], BASE_SETTINGS, now);
  const elapsedMs = performance.now() - t0;

  assert(schedule.blocks.length > 0, `7a. 1-year schedule produced ${schedule.blocks.length} blocks`);
  assert(
    elapsedMs < 50,
    `7b. 60 tasks, 8 tags, 1-year horizon completed in ${elapsedMs.toFixed(1)} ms (target < 50 ms)`
  );
}

/** Small builders shared by the dependency, routine and tag-order tests below. */
const simpleTask = (id, extra = {}) => ({
  id, title: id, status: 'active', duration_hours: 1, splittable: true, tag_ids: [], ...extra
});
const routine = (id, type, firstOccurrence, extra = {}) =>
  simpleTask(id, { recurrence: { type, interval: 1, next_occurrence: firstOccurrence }, ...extra });
const hardDep = (taskId, prereqId) => ({ task_id: taskId, depends_on_id: prereqId, type: 'hard' });
const blocksOf = (schedule, id) => schedule.blocks.filter(b => b.task_id === id);
const localDay = iso => new Date(iso).getDate();
const startsAt = (block, hhmm, dateStr) => Boolean(block) && block.start === localISO(dateStr, hhmm);
const MONDAY_8AM = localISO('2026-08-10', '08:00');

// ── 8. A routine repeat never piles onto another repeat's day ──────────────
{
  const daily = routine('DAILY', 'daily', localISO('2026-08-10', '17:00'));
  const s = computeSchedule([daily], [], [], BASE_SETTINGS, MONDAY_8AM);
  const days = blocksOf(s, 'DAILY').map(b => localDay(b.start));
  assert(days.join() === '10,11,12,13,14', `8a. Daily routine runs once per working day, weekend repeats are not moved (got days ${days.join()})`);
  assert(s.alerts.length === 0, `8b. Days without work hours raise no alert (got ${s.alerts.length})`);

  // A weekly Sunday routine has its whole week to fit in
  const weekly = routine('WEEKLY', 'weekly', localISO('2026-08-16', '17:00'));
  const w = blocksOf(computeSchedule([weekly], [], [], BASE_SETTINGS, MONDAY_8AM), 'WEEKLY');
  assert(w.length === 1, `8c. Weekly routine falling on a day off is still scheduled earlier that week (got ${w.length})`);

  // A full working day is a real shortfall, not a reason to move the repeat onto today
  const busy = simpleTask('BUSY', { manual_schedule: { start: localISO('2026-08-11', '09:00'), end: localISO('2026-08-11', '17:00') } });
  const f = computeSchedule([daily, busy], [], [], BASE_SETTINGS, MONDAY_8AM);
  assert(blocksOf(f, 'DAILY').filter(b => localDay(b.start) === 10).length === 1, '8d. Repeat of a full day is not stacked onto the day before');
  assert(f.alerts.some(a => a.task_id === 'DAILY' && a.level === 'red'), '8e. Repeat of a full working day raises a shortfall alert');
}

// ── 9. Hard dependencies on and between routines ───────────────────────────
{
  const a = routine('A', 'daily', localISO('2026-08-10', '17:00'));
  const b = simpleTask('B', { priority: 5 });
  const s = computeSchedule([a, b], [], [hardDep('B', 'A')], BASE_SETTINGS, MONDAY_8AM);
  const [blockA] = blocksOf(s, 'A');
  const [blockB] = blocksOf(s, 'B');
  assert(blockA && blockB && blockB.start >= blockA.end, '9a. Task starts after the next repeat of the routine it depends on');

  // A Saturday routine as first repeat cannot happen, so the constraint moves to the next one
  const sat = routine('SAT', 'daily', localISO('2026-08-15', '17:00'));
  const o = computeSchedule([sat, b], [], [hardDep('B', 'SAT')], BASE_SETTINGS, localISO('2026-08-14', '18:00'));
  const [satFirst] = blocksOf(o, 'SAT');
  const [afterSat] = blocksOf(o, 'B');
  assert(satFirst && afterSat && afterSat.start >= satFirst.end, '9b. Dependent waits for the first repeat that can actually happen');

  // Routine depending on routine: paired day by day
  const second = routine('SECOND', 'daily', localISO('2026-08-10', '17:00'), { priority: 5 });
  const p = computeSchedule([a, second], [], [hardDep('SECOND', 'A')], BASE_SETTINGS, MONDAY_8AM);
  const firsts = blocksOf(p, 'A');
  const seconds = blocksOf(p, 'SECOND');
  assert(
    seconds.length === 5 && seconds.every((bl, i) => bl.start >= firsts[i].end),
    '9c. Each repeat starts after the same day repeat of its prerequisite routine'
  );

  // Locked routine: only the next repeat matters, not the last one in the horizon
  const locked = routine('LOCKED', 'daily', localISO('2026-08-10', '10:00'), {
    manual_schedule: { start: localISO('2026-08-10', '10:00'), end: localISO('2026-08-10', '11:00') }
  });
  const l = computeSchedule([locked, b], [], [hardDep('B', 'LOCKED')], BASE_SETTINGS, MONDAY_8AM);
  assert(startsAt(blocksOf(l, 'B')[0], '11:00', '2026-08-10'), '9d. Task starts right after the next repeat of a locked routine');
}

// ── 10. A prerequisite that does not fit holds back its dependents ─────────
{
  const a = simpleTask('A', { duration_hours: 10, deadline: localISO('2026-08-10', '17:00') });
  const s = computeSchedule(
    [a, simpleTask('B'), simpleTask('C')], [], [hardDep('B', 'A'), hardDep('C', 'B')], BASE_SETTINGS, MONDAY_8AM
  );
  assert(blocksOf(s, 'B').length === 0, '10a. Dependent is not scheduled while its prerequisite does not fit');
  assert(blocksOf(s, 'C').length === 0, '10b. The hold carries down the chain');
  assert(s.alerts.some(x => x.task_id === 'B' && x.level === 'red' && x.message.includes('"A"')), '10c. Alert names what the task is waiting for');
}

// ── 11. Tag windows are filled in time order ───────────────────────────────
{
  const manualTag = (id, windows, extra = {}) => ({
    id, name: id, time_window_mode: 'manual', time_windows: { monday: windows }, ...extra
  });
  const task = simpleTask('T', { duration_hours: 2, tag_ids: ['G'] });
  const s = computeSchedule(
    [task], [manualTag('G', [{ start: '14:00', end: '16:00' }, { start: '09:00', end: '11:00' }])], [], BASE_SETTINGS, MONDAY_8AM
  );
  assert(startsAt(blocksOf(s, 'T')[0], '09:00', '2026-08-10'), '11a. Windows entered out of order are used earliest first');

  const onParent = simpleTask('T', { duration_hours: 2, tag_ids: ['P'], deadline: localISO('2026-08-10', '13:00') });
  const tags = [
    manualTag('CH', [{ start: '14:00', end: '16:00' }], { parent_tag_id: 'P' }),
    manualTag('P', [{ start: '09:00', end: '17:00' }])
  ];
  const n = computeSchedule([onParent], tags, [], BASE_SETTINGS, MONDAY_8AM);
  assert(startsAt(blocksOf(n, 'T')[0], '09:00', '2026-08-10'), '11b. Subtag listed before its parent does not reorder the parent time');
  assert(n.alerts.length === 0, `11c. No false shortfall before the deadline (got ${n.alerts.length})`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
