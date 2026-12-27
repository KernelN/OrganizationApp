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

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
