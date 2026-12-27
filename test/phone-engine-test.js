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

function act(name, args) {
  clock += 60000;
  const output = JSON.parse(globalThis.cronograma.run(JSON.stringify({
    records, settings, previous, action: name ? { name, args } : null, now: new Date(clock).toISOString()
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

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
