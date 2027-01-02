/**
 * The phone's entry to the shared engine, called the way Kotlin calls it.
 * Run with `node test/phone-engine-test.js`.
 */
import '../src/android/engine-entry.js';
import { DEFAULT_SETTINGS, DEFAULT_MEAL_SLOTS } from '../src/data/idb-adapter.js';

let passed = 0, failed = 0;
const assert = (condition, name) => {
  if (condition) { passed++; console.log(`  ok: ${name}`); } else { failed++; console.error(`  FAIL: ${name}`); }
};

const allDay = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  .map(d => [d, [{ start: '00:00', end: '23:45' }]]));
const settings = { ...DEFAULT_SETTINGS, work_windows: allDay, break_windows: {} };
const records = { meal_slots: DEFAULT_MEAL_SLOTS.map(m => ({ ...m })) };
let previous = [];
let clock = new Date(2026, 0, 14, 10, 0).getTime();

function act(name, args, fired = null, step = 60000) {
  clock += step;
  const output = JSON.parse(globalThis.cronograma.run(JSON.stringify({
    records, settings, previous, action: name ? { name, args } : null, fired, now: new Date(clock).toISOString()
  })));
  for (const op of output.ops) {
    const list = (records[op.collection] ||= []);
    const index = list.findIndex(r => r.id === op.id);
    if (!op.after) list.splice(index, 1);
    else if (index === -1) list.push(op.after);
    else list[index] = op.after;
  }
  previous = output.plan;
  return output;
}

let out = act('addTask', { title: 'Write', minutes: 60 });
const id = out.view.tasks[0].id;
assert(out.view.tasks.length === 1 && out.view.tasks[0].minutes === 60, 'A task is added');
assert(out.change.undo[0].data === null, 'Undoing an added task removes it');
assert(out.view.days[0].items.some(i => i.task_id === id), 'It appears in today\'s timeline');

out = act('addTask', { title: 'Someday' });
assert(out.view.tasks.find(t => t.title === 'Someday').minutes === 0, 'A title alone goes to the Inbox');

out = act('saveTask', { id, title: 'Write more', minutes: 30, priority: 50, deadline: new Date(clock + 86400000).toISOString() });
assert(out.view.tasks.find(t => t.id === id).title === 'Write more', 'The short editor saves');

out = act();
out = act();
const block = out.view.days[0].items.find(i => i.task_id === id);
if (!out.view.now.current || out.view.now.current.task_id !== id) out = act('startTask', block);
assert(out.view.now.current?.task_id === id && out.view.now.current.session_id, 'Start makes it the current task');

out = act('startBreak');
assert(out.view.now.current.kind === 'break' && out.view.now.current.event_id, 'A break takes over');
out = act('adjustEvent', { event_id: out.view.now.current.event_id, minutes: 0 });
assert(out.view.now.current?.kind !== 'break', 'Finish early ends it');

out = act('completeTask', { id });
assert(!out.view.tasks.some(t => t.id === id), 'Completing removes it from the list');
assert(out.change.undo.some(u => u.collection === 'tasks' && u.data.status === 'active'), 'and can be undone');

const inbox = out.view.tasks[0].id;
out = act('deleteTask', { id: inbox });
assert(out.view.tasks.length === 0 && out.change.undo.some(u => u.data?.title === 'Someday'), 'Delete removes, and undo has the task');

out = act('startMeal', { meal_id: out.view.meals.find(m => m.suggested).id });
assert(out.view.now.current.kind === 'meal', 'Eat starts the suggested meal');

out = act('startFresh');
assert(out.view.now.light && !out.view.now.light.closed, 'Start fresh plans a light day');
out = act('closeDay');
assert(out.view.now.light.closed, 'That\'s it for today closes it');

// A new morning, then a block that ends without an answer
for (const name of Object.keys(records)) if (name !== 'meal_slots') delete records[name];
previous = [];
clock = new Date(2026, 0, 15, 6, 0).getTime();
settings.work_windows = Object.fromEntries(Object.keys(allDay).map(d => [d, [{ start: '09:00', end: '18:00' }]]));
out = act('addTask', { title: 'Early', minutes: 30 });
assert(out.view.now.morning?.first.title && out.view.now.morning.meals.length > 0, 'Before the day starts, Now shows the morning');
// Without meals, which would otherwise float ahead of the task while not taken
delete records.meal_slots;
clock = new Date(2026, 0, 15, 8, 0).getTime();
previous = [];
act();
clock = new Date(2026, 0, 15, 9, 5).getTime();
out = act();
assert(out.view.now.current?.title === 'Early', 'A planned block is assumed to be followed');
clock = new Date(2026, 0, 15, 9, 45).getTime();
out = act();
assert(out.view.now.question?.title === 'Early', 'When it ends, the phone asks what happened');
out = act('done', { session_id: out.view.now.question.session_id });
assert(!out.view.now.question && out.view.tasks.length === 0, 'Done answers it');

// Alerts: what the phone wakes for, and what it says
for (const name of Object.keys(records)) delete records[name];
previous = [];
const at = (h, m) => new Date(2026, 0, 16, h, m).getTime();
const iso = t => new Date(t).toISOString();
const wakeAt = (time, extra) => { clock = time; return act(extra?.name, extra?.args, extra?.fired, 0); };
clock = at(8, 0);
act('addTask', { title: 'First', minutes: 30 });
out = act('addTask', { title: 'Second', minutes: 30 });
assert(out.alerts.wake === iso(at(9, 0)), 'It wakes when the first block starts');
out = wakeAt(at(9, 0), { fired: iso(at(9, 0)) });
assert(out.alerts.notice?.type === 'started' && out.alerts.notice.session_id, 'A starting block is announced');
const firstEnd = out.alerts.notice.end;
assert(out.alerts.wake === firstEnd, 'Then it wakes when that block ends');
out = wakeAt(new Date(firstEnd).getTime(), { fired: firstEnd });
assert(out.alerts.notice?.type === 'ended', 'An ended block asks what happened');
const asked = out.alerts.notice.session_id;
out = act('done', { session_id: asked });
assert(!out.alerts.open.includes(asked), 'Answering it takes the question down');
assert(wakeAt(clock + 1000, { fired: firstEnd }).alerts.notice?.type !== 'ended', 'An answered block is not asked about again');

out = act('startBreak');
assert(out.alerts.timer?.title === 'Break', 'A running break has a countdown');
const breakEnd = out.alerts.timer.end;
out = wakeAt(new Date(breakEnd).getTime(), { fired: breakEnd });
assert(out.alerts.notice?.type === 'timer' && !out.alerts.timer, 'The end of a break is announced');
out = act('extendEvent', { event_id: out.alerts.notice.event_id, minutes: 15 });
assert(out.alerts.timer && out.view.now.current?.kind === 'break', '15 more minutes goes back to the break');

// Extending a break that ended more than 15 minutes ago still gives 15 minutes from now
const lateBreakEnd = new Date(out.alerts.timer.end).getTime();
const lateBreakId = out.alerts.timer.event_id;
out = wakeAt(lateBreakEnd + 20 * 60000, { name: 'extendEvent', args: { event_id: lateBreakId, minutes: 15 } });
assert(out.alerts.timer && new Date(out.alerts.timer.end).getTime() > clock, 'Late 15 more minutes still runs from now');

// After today's work ends, the phone wakes just after midnight so offline widgets roll over
clock = at(20, 0);
out = act();
const nextMidnight = new Date(2026, 0, 17, 0, 1).toISOString();
assert(out.alerts.wake === nextMidnight, 'It wakes just after midnight when today is done');

out = act('addTask', { title: 'Tagged', tag_id: 'work' });
assert(out.view.tasks.find(t => t.title === 'Tagged').tag_ids[0] === 'work', 'A task added from a tag list gets that tag');

// A tag paused on the Tags screen, or on another device
records.tags = [{ id: 'work', name: 'Work', color: '#000000', paused_at: new Date(clock).toISOString(), paused_until: null }];
const tagged = records.tasks.find(t => t.title === 'Tagged');
records.tasks.push({ ...tagged, id: 'after', title: 'After', tag_ids: [] });
(records.dependencies ||= []).push({ id: 'link', task_id: 'after', depends_on_id: tagged.id, type: 'hard' });
out = act();
const view = title => out.view.tasks.find(t => t.title === title);
assert(view('Tagged').paused && view('After').waiting_for === 'Tagged', 'The list says what is paused and what waits for it');
assert(!out.view.days.some(d => d.items.some(i => i.task_id === tagged.id || i.task_id === 'after')), 'Neither is in the plan');
out = act('unlink', { task_id: 'after', depends_on_id: tagged.id });
assert(!view('After').waiting_id && out.change.undo.some(u => u.id === 'link' && u.data), 'Unlink frees it and can be undone');

// Help me make room on the phone
clock = at(9, 0);
records.tasks = [];
records.tags = [];
records.dependencies = [];
records.day_events = [];
records.work_sessions = [];
act('addTask', { title: 'Deep work', minutes: 480 });
const roomPlan = JSON.parse(globalThis.cronograma.room(JSON.stringify({ records, settings, minutes: 60, title: 'Call', now: new Date(clock).toISOString() })));
assert(roomPlan.fits === false && roomPlan.options.length >= 2, 'Phone room planner returns suggestions when day is full');
const extendOpt = roomPlan.options.find(o => o.id === 'extend');
out = act('makeRoom', extendOpt.action);
assert(out.view.days[0].items.some(i => i.kind === 'exception' && i.title === 'Call'), 'Applying makeRoom books the time on today');
assert(out.change.undo.length >= 2, 'makeRoom can be undone');

act('makeRoom', { kind: 'direct', title: 'Later', slot: { start: new Date(at(20, 0)).toISOString(), end: new Date(at(21, 0)).toISOString() } });
const later = records.day_events.find(e => e.title === 'Later');
out = act('cancelEvent', { event_id: later.id });
assert(!records.day_events.some(e => e.id === later.id), 'A booking for later can be cancelled');

// Pause Day, Modes, Quick-Add mode auto-assign, and Month payload
clock = at(9, 0);
records.tasks = [];
records.tags = [];
records.dependencies = [];
records.day_events = [];
records.work_sessions = [];
settings.modes = [{ id: 'vac', name: 'Vacation', icon: '🌴', color: '#F59E0B', silence_meals: false, silence_breaks: true, work_windows: null }];
settings.active_mode = null;

act('addTask', { title: 'Normal work', minutes: 60 });
out = act('pauseDay', { date: '2026-01-16', label: 'Holiday' });
assert(out.view.today_mode.is_paused && out.view.today_mode.label === 'Holiday', 'pauseDay marks today as paused with label');
assert(out.view.days[0].items.length === 0, 'Paused day has no flexible tasks');
assert(out.view.month.some(d => d.date === '2026-01-16' && d.is_paused), 'Month view reflects paused day');
out = act('unpauseDay', { date: '2026-01-16' });
assert(!out.view.today_mode.is_paused && out.view.days[0].items.some(i => i.title === 'Normal work'), 'unpauseDay brings flexible tasks back');

// Switching to a custom mode and quick-adding an untagged task assigns it to the active mode
out = act('activateMode', { mode_id: 'vac' });
const savedSettings = out.ops.find(o => o.collection === 'settings')?.after;
if (savedSettings) Object.assign(settings, savedSettings);
assert(out.view.today_mode.mode_id === 'vac', 'activateMode switches to Vacation');
assert(out.view.tasks.find(t => t.title === 'Normal work').paused === true, 'Normal task is muted while in Vacation mode');
out = act('addTask', { title: 'Buy sunscreen', minutes: 30 });
const sunscreen = records.tasks.find(t => t.title === 'Buy sunscreen');
assert(Array.isArray(sunscreen?.modes) && sunscreen.modes.includes('vac'), 'Quick-added untagged task in custom mode auto-assigns to active mode');
assert(out.view.days[0].items.some(i => i.title === 'Buy sunscreen'), 'Vacation quick-add task schedules today');

// On-demand future month computation via cronograma.month
const futureMonth = JSON.parse(globalThis.cronograma.month(JSON.stringify({
  records, settings, year: 2026, month: 3, now: new Date(clock).toISOString()
})));
assert(futureMonth.year === 2026 && futureMonth.month === 3 && futureMonth.days.length >= 28, 'cronograma.month computes future calendar month grids on demand');

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
