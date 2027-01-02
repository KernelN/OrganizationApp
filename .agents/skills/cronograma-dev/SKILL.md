---
name: cronograma-dev
description: >
  Development guide for the Cronograma auto-scheduling task manager.
  Read this skill before making ANY changes to the codebase. It covers
  architecture, coding conventions, component templates, styling rules,
  engine constraints, DAL patterns, and common pitfalls.
---

# Cronograma Development Skill

> **Always read this before writing code.** For full algorithm pseudo-code, data schemas, and UI wireframes, see `IMPLEMENTATION_SPEC.md` at the repo root. Where the spec and the code disagree (e.g. sync), the code is current.

## 0. Companion Skills

Open these from `.agents/skills/<name>/SKILL.md` when the task matches. This skill wins on any conflict. Origins: `.agents/skills/SOURCES.md`.

| Skill | Use for |
|---|---|
| `frontend-design` | New screens or reshaping existing ones |
| `web-design-guidelines` | Auditing web UI for accessibility and interaction quality |
| `glance-canonical-layouts` | Android home-screen widget layouts |
| `glance-appwidget-updates-and-memory` | Android widget state, actions and refresh |
| `supabase` | Anything touching Supabase (Auth, RLS, Realtime, Edge Functions) |
| `supabase-postgres-best-practices` | Schema, migrations, indexes, RLS policies |

---

## 1. Architecture at a Glance

| Layer | Technology | Key File(s) |
|-------|-----------|-------------|
| Build | Vite 6+ | `vite.config.js` |
| UI | Lit 3+ (Web Components) | `src/components/**/*.js` |
| Routing | Hand-written `hashchange` switch (`@lit-labs/router` is installed but unused) | `src/app-shell.js` |
| State | Lit `ReactiveController` + custom event bus | `src/state/app-state.js`, `src/state/event-bus.js` |
| Live day | Pure actions that return undoable record changes; pure helpers for sessions, meals, breaks | `src/state/live-actions.js`, `src/engine/live-day.js` |
| Storage | IndexedDB via `idb` | `src/data/idb-adapter.js` |
| Sync | Whole-database JSON push/pull → Vercel function → Redis (`github-sync.js` is a deprecated alias) | `src/data/vercel-sync.js`, `api/sync.js` |
| Scheduler | Web Worker (pure functions) | `src/engine/cronograma.worker.js`, `src/engine/scheduler.js` |
| PWA | `vite-plugin-pwa` (Workbox) | `vite.config.js`, `public/manifest.json` |
| IDs | `ulid` | `src/utils/ulid.js` |
| i18n | None yet (`@lit/localize` is installed but unused; strings are inline English) | — |
| Tests | Plain Node scripts, no runner | `test/*.js` |

### Data Flow (critical path)

```
UI Component → AppState.dispatch() → DAL.method() → IndexedDB
                                    ↓
                              AppState → Worker.postMessage({type:'COMPUTE'})
                                    ↓
                              Worker → AppState (schedule result)
                                    ↓
                              UI re-renders via Lit reactivity
```

### Key Invariants

1. **DAL Abstraction is sacred.** ALL data reads/writes go through `src/data/dal.js`. Components and engine code NEVER import `idb` or `@octokit/rest` directly. The current adapter is `idb-adapter.js`. Future migration to Supabase = new adapter, zero other changes.

2. **Engine is pure.** Files in `src/engine/` are pure functions. They MUST NOT import: DOM APIs, `lit`, `idb`, `@octokit`, `window`, `document`, `localStorage`, or any browser API. They receive data as arguments and return results. This guarantees portability to serverless/backend.

3. **Sync is last-write-wins on the WHOLE database.** `AppState.debounceSync()` pushes everything 30 s after an edit; pulls happen only at startup and replace all local stores. Two devices in use can silently discard each other's edits. Do not describe it as real-time or merge-safe.

4. **In-day scheduling starts at `now`.** Today's unfinished work is scheduled only in slots at or after `now` (rounded up to the next slot boundary). Never place unfinished tasks in hours that have already passed today.

---

## 2. Coding Conventions

### Naming

| Element | Convention | Example |
|---------|-----------|---------|
| Files | `kebab-case.js` | `calendar-day-view.js` |
| Web Components | `crono-` prefix, kebab-case | `<crono-calendar-view>` |
| JS variables/functions | `camelCase` | `computeAlertLevel()` |
| JS classes | `PascalCase` | `class SlotAllocator` |
| CSS custom properties | `--` prefix, kebab-case | `--accent-hover` |
| Constants | `UPPER_SNAKE_CASE` | `const MAX_HISTORY = 100` |
| Event names | `namespace:action` | `'task:create'`, `'schedule:updated'` |
| IndexedDB stores | `snake_case` | `time_logs` |

### Language

- **All code, comments, variable names, and commit messages MUST be in English.**
- The product name "Cronograma" is the only Spanish term allowed — it's a brand name, not a code term.

### Documentation

- **JSDoc** on all exported functions, classes, and public methods.
- **Inline comments** explaining each algorithm phase in `src/engine/` files, matching the spec's Phase 0–9 naming.
- Do NOT add redundant comments restating what the code obviously does.

### Error Handling

- **Custom error classes** in `src/utils/errors.js`:
  - `CycleDetectedError` — thrown by DAL when adding a dependency that creates a cycle
  - `ValidationError` — thrown by DAL/schemas for invalid data
  - `SyncError` — thrown by GitHub sync layer
  - `SchedulerError` — thrown by engine for unrecoverable states
- **Centralized handler** in `AppState` catches errors from DAL/engine and dispatches `<crono-toast-notification>` events.
- Engine and DAL code MUST NOT display UI (no `alert()`, no DOM manipulation for errors).

---

## 3. Lit Component Boilerplate

Use this template when creating any new component:

```javascript
import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';

/**
 * <crono-example-component> — Brief description of what this component does.
 *
 * @fires crono-example-component:action - Fired when [describe trigger].
 * @slot default - [Describe slot content if applicable].
 */
export class CronoExampleComponent extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        /* Component-specific styles only. Use design tokens for colors/spacing. */
      }
    `
  ];

  static properties = {
    /** @type {string} Brief description */
    exampleProp: { type: String, attribute: 'example-prop' },
  };

  constructor() {
    super();
    this.exampleProp = '';
  }

  render() {
    return html`
      <div class="container">
        <!-- Component markup -->
      </div>
    `;
  }

  /**
   * Dispatches a custom event. Use this pattern for all component events.
   * @param {string} detail - Event payload.
   */
  _dispatchAction(detail) {
    this.dispatchEvent(new CustomEvent('crono-example-component:action', {
      detail,
      bubbles: true,
      composed: true,
    }));
  }
}

customElements.define('crono-example-component', CronoExampleComponent);
```

### Component Rules

- **One component per file.** File name matches element name without prefix: `crono-task-card` → `task-card.js`.
- **Always extend `LitElement`**, never raw `HTMLElement`.
- **Always include `sharedStyles`** as the first entry in `static styles` array.
- **Events bubble + compose** (`bubbles: true, composed: true`) so they cross Shadow DOM boundaries.
- **Event naming:** `component-name:action` (e.g., `crono-task-card:complete`).
- **Attribute reflection:** Use `attribute: 'kebab-case'` for any property exposed as an HTML attribute.
- **No direct state mutation.** Components dispatch events → `AppState` handles logic → reactive updates flow back down.

---

## 4. CSS & Styling Rules

### Design Tokens

All visual values come from CSS custom properties defined in `src/styles/tokens.css`. **NEVER hard-code colors, spacing, radii, shadows, or font values.**

```css
/* ✅ Correct */
color: var(--text-primary);
padding: var(--space-md);
border-radius: var(--radius-md);

/* ❌ Wrong */
color: #eee;
padding: 16px;
border-radius: 10px;
```

### When to Create New Tokens

- **DO** create a new token if a value is used in 3+ components.
- **DO** create semantic tokens that reference base tokens (e.g., `--card-bg: var(--bg-secondary)`).
- **DON'T** create one-off tokens for single-use values. Use the closest existing token or inline the value with a comment explaining why.

### Accent Color System

The user picks ONE accent hex color. `src/utils/color-utils.js` decomposes it to HSL and generates:
- `--accent` (base)
- `--accent-hover` (lightened)
- `--accent-muted` (desaturated + darkened)
- `--accent-glow` (with alpha for shadows)

**NEVER reference the raw accent hex.** Always use the derived CSS variables.

### Responsive Breakpoints

```css
/* Defined in src/styles/responsive.css */
--breakpoint-mobile: 640px;
--breakpoint-tablet: 1024px;

/* Usage pattern (mobile-first): */
@media (min-width: 1024px) { /* Desktop */ }
```

- **Mobile-first approach.** Base styles are mobile. Add complexity via `min-width` media queries.
- Desktop layout: sidebar (240px collapsible) + main content + right detail drawer.
- Mobile layout: full-width content + bottom nav (Calendar, Tasks) + hamburger for secondary views.

---

## 5. Scheduler Engine Rules

### Quick Reference — The 9 Phases

| Phase | Name | Purpose |
|-------|------|---------|
| 0 | Setup | Compute horizon, generate time slots from work/break windows |
| 1 | Reserve Locked | Mark manually-placed (locked) tasks as occupied |
| 2 | Tag Windows | Compute manual + auto-expanding tag time windows |
| 3 | Tag Reservation | Reserve dedicated tag timeslots (blocks non-tag tasks) |
| 4 | Recurrence | Generate recurring task instances, apply accumulation |
| 5 | Scoring | Compute alert levels and slack for all tasks |
| 6 | Dependencies | Topological sort on hard dependencies (Kahn's algorithm) |
| 7 | Priority Queue | Sort tasks: Red > Orange > None → dep order → priority → slack → duration |
| 8 | Allocation | Greedy slot-fill; respect tag windows, breaks, splittability |
| 9 | Alerts | Finalize orange/red alert list |

> For full pseudo-code of each phase, see `IMPLEMENTATION_SPEC.md` §3.2.

### Engine File Responsibilities

| File | Responsibility |
|------|---------------|
| `scheduler.js` | Orchestrates all 9 phases. Single entry point: `computeSchedule()` |
| `recurrence-engine.js` | Pure Phase 4 recurrence generator: future instances, catch-up backlog on cumulative days, max repeats |
| `dependency-resolver.js` | `buildDependencyGraph()`, `topologicalSort()`, `detectCycle()` |
| `alert-evaluator.js` | `computeAlertLevel()` — red/orange/none per task |
| `tag-window-expander.js` | `generateAutoWindows()`, `expandManualWindows()` |
| `slot-allocator.js` | `takeFirstN()`, `findFirstContiguousBlock()`, `markSlotsOccupied()` |
| `cronograma.worker.js` | Web Worker entry. Listens for `COMPUTE` messages, calls `computeSchedule()`, posts `SCHEDULE` result |

### Worker Message Protocol

```javascript
// Main → Worker
{ type: 'COMPUTE', payload: { request_id, tasks, tags, dependencies, settings, now, live } }
{ type: 'STOP' }
// The app owns the clock (30 s tick); the worker has no timer of its own.

// Worker → Main
{ type: 'SCHEDULE', payload: Schedule }
{ type: 'ERROR',    payload: { message, stack } }
{ type: 'STATUS',   payload: { state: 'computing' | 'idle', lastRun } }
```

### Hard Rules for Engine Code

1. **Zero side effects.** `computeSchedule()` is a pure function. Same input → same output, always.
2. **No browser APIs.** No `window`, `document`, `fetch`, `localStorage`, `IndexedDB`.
3. **No external state.** Don't read global variables or module-level mutable state.
4. **Time is an input.** `now` is passed as a parameter. NEVER call `new Date()` inside engine code.
5. **ULIDs are generated outside.** Pass a ULID generator function as a dependency if block IDs need generation inside the engine.
6. **Local Date Parsing.** NEVER pass `'YYYY-MM-DD'` date strings directly to `new Date('YYYY-MM-DD')` because ECMAScript parses them as UTC midnight (`00:00:00.000Z`), causing day-lag shifts in negative timezones. Always use `parseISOToLocalDate(date)`.
7. **Current Day Slot Generation.** Phase 0 `generateTimeSlots` MUST start at `nowObj` (current timestamp, rounded up to the next slot boundary), NOT `00:00:00`, so unfinished tasks are never placed in hours that have already passed today.
8. **Break Window Work Chunking.** Auto-expanding tag windows must call `getAvailableWorkChunks(workWindows, breakWindows)` to split global work windows into sub-chunks around custom breaks, filling sub-chunks sequentially and jumping over break windows.
9. **Untagged tasks get leftovers.** Tasks with a time-windowed tag are allocated first. Untagged tasks may use whatever non-dedicated windows leave over, and never touch dedicated (`needs_dedicated_timeslot`) windows.

10. **Tag Hierarchy & Subtag Windows.** Tags support hierarchical nesting up to 4 levels via `parent_tag_id`. Subtags inherit time window constraints from parent tags:
   - If parent is `auto`, subtags are locked to `auto` (or `none`) and active days are restricted to parent active days.
   - If parent is `manual`, subtags can pick `manual` or `auto`, bounded by parent unreserved windows.
   - Sibling subtags under the same parent dynamically slice and subtract their manual windows from the parent window pool using `subtractTimeWindows()`.
   - Scheduler Phase 2 sorts tags topologically by hierarchy depth (prioritizing manual before auto at the same depth) and carves subtag auto windows cleanly from the unreserved parent slices using scoped `subtagDayCursors`.

11. **Routine repeats stay in their period.** A repeat may be done on its own day or, if that day has no room, earlier, but only after the previous repeat's day. A repeat whose period has no work day is left out without an alert.
12. **Hard dependencies are per repeat.** A dependency on a routine means its next repeat; between two routines, each repeat waits for the latest prerequisite repeat up to its own day. If the prerequisite does not fully fit, the dependent is not scheduled and gets a red alert, and so on down the chain.
13. **Tag slot lists stay in time order.** Sort them after Phase 3; allocation assumes the earliest slot comes first.

### The Live Day

- `live` input to `computeSchedule()`: `{ sessions, events, mealSlots, breakPool, handled, previousBlocks }`. With `{}` the engine only plans tasks.
- **Sessions.** When a planned block starts, the app assumes it is being followed (a `provisional` session). Only `confirmed` time reduces what is left; unanswered time goes back into the plan.
- **Meals and breaks are separate pools.** An untaken meal floats later until its latest time. Break positions are fixed for the day; unused ones collect at its end.
- **Stability.** Blocks stay where they were (`previousBlocks`) unless that would cause a shortfall. Actions that free or take time pass `repack: true`.
- **Every live action** goes through `appState.perform()` with `{ label, ops, repack }`, which makes it undoable and reports what moved. Never write live records straight from a component.
- **Routine repeats** that are done, skipped or moved get an `occurrences` row (id from task + date) and are not planned or counted as missed.
- **The Now screen never scolds:** no failure counts, no walls of red (see `CRONOGRAMA_V2_PLAN.md`).

### Paused tags

- Only the paused tag stores `paused_at` / `paused_until`. Ask `engine/pause.js` what that covers; never copy it to subtags or tasks.
- Don't filter paused tasks out before calling `computeSchedule()`: it needs them to hold the tasks that depend on them.
- Repeats inside a pause get `skipped` rows (`pausedRepeats`) before missed repeats are counted and before anything changes what a pause covers: web start-up, `appState` task and tag changes, live pause actions, the phone engine and sync reconciliation.
- A new screen or widget that lists tasks must leave out, or grey out, `pauseState(...).held`.

### Modes & Paused Days

- Built-in modes are `'normal'` and `'paused'` (`Full Pause`); user custom modes live in `settings.modes`, manual active mode in `settings.active_mode`, and scheduled paused days / mode ranges as `day_events` with `type: 'mode_schedule'` (zero Supabase migration needed).
- Ask `engine/modes.js` (`modeForDate`, `effectiveTagModes`, `effectiveTaskModes`, `dayWorkWindowsForDate`) for every date/task/tag check.
- On a paused day (`mode_id === 'paused'`), flexible work gets zero slots, breaks & meals are silenced, non-locked routines are skipped without backlog (`modeSkippedRepeats`, with `reason: 'mode'` so same-day unpause can restore them), and locked fixed appointments stay active.
- Subtags inherit parent tag modes unless explicitly overridden; tasks inherit the union of their tags' modes unless explicitly overridden (untagged defaults to `['normal']`, except quick-adding an untagged task during a custom mode assigns it to that active mode).

### Cloud Sync (Supabase)

- `src/data/cloud-sync.js` compares the local database with what was last synced and queues the differences in the `sync_state` store. **Feature code writes through the DAL as usual**; call `appState.debounceSync()` after a save so the edit time is noted at once.
- Server: one `records` table (`supabase/migrations/001_sync.sql`). A new kind of record must be added to its `collection` check **and** to `COLLECTIONS`. Change the schema with a new migration file, never by editing an applied one.
- The newer edit of a record wins. Deletions are rows marked `deleted`.
- Combinations two devices can create (two running sessions, dependency or tag loops) are repaired in `sync-reconcile.js`, deterministically.
- A routine's counters follow from `recurrence.base` plus `occurrences` rows (`engine/routine-state.js`). Every finished repeat or make-up session needs an `occurrences` row.
- The old Vercel/Redis sync is off once cloud sync is connected.
- Test with `node test/cloud-sync-test.js`, which runs the migration in PGlite.

---

### Android (`android/`)

- Build notes are in `android/README.md`. Run `npm run build:android` after changing anything under `src/`.
- The phone's Room database (one `records` table) is the only copy of the data. Reused web screens reach it through `src/data/android-adapter.js`, which gives `IndexedDBAdapter`'s logic a bridged `db`; add DAL behaviour there once, not in Kotlin.
- When `appState.embedded`, the web app does not run the day, sync or a service worker.
- Sync on the phone is `cloud-sync.js` through `src/android/phone-sync.js`. Change sync rules there once; Kotlin only signs in and calls Supabase.
- `src/android/engine-entry.js` is what Kotlin runs in QuickJS. Code it imports must stay free of browser APIs.
- The native screens hold no rules: they show the entry's `view` and send action names back. Add behaviour in JavaScript, with a case in `test/phone-engine-test.js`.
- What a notification says and when the phone wakes are decided in `engine-entry.js` (`alerts`) and tested there; `Alerts.kt` only schedules and shows.
- A push only says "sync" (`supabase/functions/notify`, tested by `test/notify-test.js`); never put task data in it.
- Try screens on the copy from `installDebug -Puitest`, never on the signed-in app.
- Web screens also run inside the app (`appState.embedded`). Save files with `src/utils/save-file.js`; a download link does nothing in a WebView.

---

## 6. DAL Interaction Patterns

### Adding a New Entity Type

If you need to add a new data entity (e.g., `notes`):

1. **Define the JSON schema** in `src/data/schemas.js`.
2. **Add the object store** to the IndexedDB upgrade handler in `src/data/idb-adapter.js` (increment DB version).
3. **Add CRUD methods** to the `DataAccessLayer` abstract class in `src/data/dal.js`.
4. **Implement** those methods in `idb-adapter.js`.
5. **Add to bulk export/import** (`exportAll()` / `importAll()`) and to the payload in `vercel-sync.js`. In `importAll()`, do not clear a new store when the backup has no data for it.
6. **Never drop an existing store** in the upgrade handler; guard every change with `oldVersion`.
6. **Add the JSON file** to the GitHub sync file list in `src/data/github-sync.js`.
7. **Bump `schema_version`** in settings and add a migration in `src/data/migrations.js`.

### Schema Migrations

- `src/data/migrations.js` contains versioned migration functions: `migrate_v1_to_v2()`, etc.
- On app startup, check `settings.schema_version` vs. current code version.
- Run migrations sequentially. Each migration transforms the data in IndexedDB in-place.
- **NEVER delete fields** in a migration without a deprecation period. Add new fields with defaults first, migrate data, then remove old fields in a subsequent version.

### DAL Method Conventions

- All methods are `async` and return Promises.
- `create*()` auto-generates `id` (ULID), `created_at`, and `updated_at`.
- `update*()` auto-sets `updated_at`.
- `completeTask()` enforces the history limit (prunes oldest completed tasks beyond the cap).
- `createDependency()` runs cycle detection before writing. Throws `CycleDetectedError` if invalid.

### Scheduler Trigger Rules

After any DAL write operation, `AppState` checks if it should trigger a scheduler recompute:

- **Triggers recompute:** `createTask`, `updateTask`, `deleteTask`, `completeTask`, `updateTag`, `deleteTag`, `createDependency`, `deleteDependency`, `updateSettings`
- **Does NOT trigger:** `createTag` (no tasks linked yet), `createTimeLog`, `deleteTimeLog` (informational only)

---

## 7. Common Pitfalls & Gotchas

### ❌ Don't Do This → ✅ Do This Instead

| Pitfall | Why It's Wrong | Correct Approach |
|---------|---------------|-----------------|
| Import `idb` in a component | Violates DAL abstraction | Import from `dal.js` only |
| Use `new Date()` in engine code | Breaks purity; non-deterministic | Accept `now` as parameter |
| Parse `'YYYY-MM-DD'` with `new Date('YYYY-MM-DD')` | Parses as UTC midnight, shifting day by -1 in negative timezones | Use `parseISOToLocalDate(date)` |
| Pass `00:00:00` to `generateTimeSlots` | Places unfinished tasks in hours already past today | Pass `nowObj` as start so today's slots start at `now` |
| Generate auto tag windows without break chunking | Overlaps break windows or truncates tag hours | Call `getAvailableWorkChunks(workWindows, breakWindows)` |
| Let untagged tasks into dedicated tag windows | Breaks exclusivity | Skip slots with `tagReserved`; other windows are shared leftovers |
| Use native browser `<input type="date">`, `<input type="time">`, or `<input type="datetime-local">` | Inconsistent locale rendering, uncontrolled dialogs, off-screen clipping | Always use `<crono-date-picker>`, `<crono-time-picker-24h>`, or `<crono-datetime-picker>` |
| Position popovers with static `left: 0` | Renders off-screen when opened near right viewport/drawer boundaries | Implement viewport boundary collision detection (auto-flip to `right: 0` and `bottom: calc(100% + 4px)`) |
| Rely on browser default nested list bullets (`◦`, `▪`) | Causes double-bullet rendering and misaligned indentation | Use `list-style: none` and `<span class="md-bullet-col">•</span>` |
| Overwrite dirty Lit DOM `.value` with property binding alone | Browser keeps dirty input value if component property didn't change | Explicitly sync `inputEl.value = val` on clamp/commit |
| Render subtag calendar labels at identical top offsets | Causes text collision with parent tag headers | Add depth vertical padding offset (`padding-top: ${(depth - 1) * 20 + 4}px`) |
| Hard-code colors in component CSS | Breaks theming | Use `var(--token-name)` |
| Fire events without `composed: true` | Events won't cross Shadow DOM | Always set `bubbles: true, composed: true` |
| Put scheduling logic in a component | Violates engine isolation | All scheduling logic lives in `src/engine/` |
| Call `dal.createDependency()` without handling `CycleDetectedError` | Silent failure | Catch and show user-facing error via toast |
| Mutate task objects in the engine | Side effects; breaks re-entrancy | Clone/create new objects; return fresh schedule |
| Store computed schedule in IndexedDB | Wasteful; it's recomputed every run | Keep in memory via `schedule-state.js`. The one exception: today's plan is cached in `localStorage` so a reopened app knows what should have started |
| Use `alert()` or `console.log()` for user errors | Bad UX, not accessible | Dispatch `<crono-toast-notification>` events |
| Use `px` for spacing | Inconsistent spacing | Use `var(--space-*)` tokens |
| Create a component without `sharedStyles` | Missing design tokens/reset | Always include `sharedStyles` as first in `static styles` |
| Allow multiple tags with time windows on one task | Conflicting scheduling constraints | Validate at creation: max 1 time-windowed tag per task |
| Let `time_logs` affect the scheduler | They are a manual notes feature | Only `work_sessions` with `status: 'confirmed'` count against remaining time |
| Forget to add new entities to `exportAll()`/`importAll()` | GitHub sync will miss the data | Always update both methods when adding stores |

### Edge Cases to Remember

- **Strict 24-Hour Two-Column Time Picker**: `<crono-time-picker-24h>` provides two-column selection (`Hour 00–23` and `Min 00–55` + `:59` end-of-day), grays out unavailable interval slices, auto-scrolls to center on open, and clamps invalid manual inputs with an animated warning tooltip bubble.
- **Custom Month Calendar Date Picker**: `<crono-date-picker>` renders a 100% custom month grid (Mon-Sun headers, prev/next month navigation, today outline, selected highlight, and quick "Today"/"Clear" buttons) with zero native browser calendar popups.
- **Unified Side-by-Side DateTime Popover**: `<crono-datetime-picker>` pairs custom date calendar and 24h time selection side-by-side inside a single popover triggered by a unified `YYYY-MM-DD HH:MM` text input, with smart defaults (09:00 for start, 23:59 for deadline).
- **Smart Viewport & Drawer Collision Detection**: All picker popovers dynamically measure trigger position relative to window bounds on open, auto-flipping alignment to `right: 0` when in right-side drawer panels or near the right edge of the screen, and flipping upward if near the bottom.
- **Hierarchical Tag Model**: Subtags support up to 4 levels of depth with cycle validation. Sibling subtags under the same parent dynamically slice and reserve parent windows using `subtractTimeWindows()`.
- **Calendar Layering & Depth Offsets**: Calendar Day and Week views render subtag windows layered with horizontal insets and depth-based vertical padding offsets (`padding-top: ${(depth - 1) * 20 + 4}px`) to prevent label collisions.
- **Markdown Column Bullet Tracks**: Concatenated sublists (`* *`, `* * *`, `- -`) render with fixed 16px column widths (`.md-bullet-col`) and `list-style: none`, vertically aligning each bullet level.
- **Task Form Preview Default**: Existing tasks open directly in the **Preview** tab, and new tasks open in **Edit** mode.
- **Manual Start-Time Only**: Manual locked tasks (one-off and recurring) take only the start time; end time is computed from duration.
- **Automatic Tag Time Budget**: Tag duration is dynamically derived from assigned active tasks, not manually edited.
- **Recurring task accumulation** uses a counter on the parent, NOT separate task objects. The cap is configurable per-task (`accumulation_cap`).
- **Allowed Cumulative Days**: Catch-up instances for accumulated tasks are scheduled across `cumulative_days` (configured separately from primary recurrence days).
- **Max Repeats / Iterations**: Repeating tasks can optionally specify `max_repeats`. Capped instance generation in engine; completes the task when `iterations_completed >= max_repeats`.
- **Readonly Next Occurrence**: Managed by recurrence engine and task completion; not user-editable.
- **Anti-Overflow Drawer Layout**: Drawer panel is 500px on desktop with `overflow-x: hidden`, alert window placed below deadline.
- **Non-splittable tasks** that can't fit contiguously should be **force-split as a fallback** with an alert, not silently dropped.
- **Auto-expanding tag windows** always respect global work windows and break windows. They stack dynamically across available work chunks in list order using a stateful `dayCursors` map (`dateStr -> HH:MM`).
- **Tags with `time_window_mode: 'none'`** are pure labels — they don't affect scheduling.
- **Dependency cycle detection** checks the combined hard+soft graph, not just one type.
- **History pruning** runs inside `completeTask()`, not as a separate cron/timer.


