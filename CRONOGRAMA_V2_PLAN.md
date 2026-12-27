# Cronograma v2 Plan

Replaces the earlier Gemini draft. Last revised 2026-12-27.

**Goal:** an app that is easy to use on a bad day, not only on a good one. When something changes, telling Cronograma should take one or two taps, and the rest of the day should adjust immediately on every device.

**Rules for every feature**

1. The common action takes two taps or fewer and never requires typing.
2. The app never scolds. No failure counts, no wall of red.
3. Every automatic change says what moved and can be undone.
4. Everything works offline. Sync happens behind the scenes.

---

## 1. Decisions

| Topic | Decision |
|---|---|
| Android | One complete app: daily screens native in Kotlin, setup screens reused from the web app inside it (section 5) |
| Web | Keep the current Lit app for planning and setup |
| Cloud | Supabase, with Google and email sign-in |
| Meals and breaks | Two separate pools. Using one never consumes the other |
| Notifications | Two on by default, plus an optional morning kickoff (section 6) |
| Widgets | Now, Day and To-do at launch. Month later (section 5.3) |
| Distribution | Google Play internal testing, using the existing developer account |
| Chrome extension | Not planned. Reconsider only if desktop alarms prove unreliable (section 7) |

**Not in v2:** Discord and Apple login, energy matching, estimate-accuracy dashboard.
**Later, if wanted:** Google Calendar import, month widget, deadline alerts, evening wrap-up.

---

## 2. How the day works

### 2.1 The "Now" screen

The first screen on phone and web. It shows:

- **Current task**, time left, and `Done` / `More time` / `Not doing this`.
- **What's next**, one or two items.
- Three buttons: **`Eat`**, **`Break`**, **`Something came up`**.
- A quieter fourth: **`Start fresh from now`** (section 2.5).
- A quick-add field. A title alone is enough; without a duration the task goes to the Inbox.

The full-day timeline is one swipe or tap away and opens at the current time, not at 00:00.

**Morning view.** Before the day's first block starts, Now shows today at a glance instead: the first task, fixed appointments, meals, how full the day is, and any deadline at risk. It offers `Looks good`, `Make it lighter` and `Change something`. Ignoring it is fine; it becomes the normal Now screen when the first block begins.

### 2.2 Knowing what you're doing

Without this, replanning from `now` pushes an unfinished task later forever: a 2h task at 10:00 would still need 2h at 10:30.

- When a planned block starts, the app **assumes you are following the plan**. The block stays in place and is marked provisional. No tap needed.
- `Start` on any other task switches to it and ends the previous session.
- When a block ends, the app asks: `Done` / `More time` / `Didn't start`.
- Unanswered time is **not credited**. The task's remaining time goes back into the plan, so nothing is silently lost or marked complete.
- Remaining time = estimate minus confirmed sessions.

### 2.3 Meals and breaks: two pools

| | **Meals** | **Breaks** |
|---|---|---|
| What it is | Named, expected moments | A rest allowance |
| Examples | Breakfast, lunch, merienda, dinner, or any the user adds | Coffee, a walk, lying down, nothing in particular |
| Reserved as | One reserve each, near a preferred time | Minutes per day, spread between blocks |
| Fully editable | Name, icon, duration, preferred time, days, latest time | Total minutes, typical length, days |
| If unused | Floats later, then expires at its latest time | Remaining minutes are released at the end of the day |

- "Lunch" is only a default name. `Eat` suggests the unused meal closest to the current time, and any other can be picked. Eating at 16:30 can count as lunch, merienda or neither.
- An unplanned meal or break is allowed even when its pool is empty. It is added and the day adjusts.
- Taking a meal never uses break minutes, and a break never uses up a meal.
- Both work the same way once started: `now` to `now + duration`, adjustable by 15 minutes, with an alarm at the end.
- Finishing early gives the time back. If the end alarm is ignored, the plan resumes by itself.

### 2.4 Something came up

1. **It's happening now** (default): pick a rough length. A title and an end alarm are optional. The day adjusts at once.
2. **Help me make room**: say how much time you want. If the day already has enough free time, it is simply booked. Otherwise the app shows its **best suggestion first**, with up to two alternatives:
   - move flexible work to another day,
   - skip today's routine, with no backlog,
   - extend today.

Each option states its real cost, for example "Report moves to Monday, still 2 days before its deadline". Choosing individual tasks is available under `Customize`.

### 2.5 "Start fresh from now" (the "my day fell apart" button)

For when the plan has collapsed and looking at it makes things worse. This is a core feature, not a shortcut for replanning.

**One tap, no questions first.** The app immediately:

1. Puts the old plan away. Missed blocks disappear from view.
2. Keeps only what is truly fixed: locked appointments and work due today.
3. Moves everything else to later days, without adding to any routine's backlog.
4. Keeps the meals still ahead, plus a short break before any work.
5. Plans a **deliberately light** rest of the day, about half of the time that remains.
6. Shows **one thing to do next**, preferably small. Not the list.

Then, optionally:

- `Just one thing`: hide everything except that task.
- `A bit more` / `A bit less`: change how full the day is.
- `That's it for today`: move the rest and close the day. This is a normal ending, not a failure.
- `Undo`.

**Tone:** "Okay. Here's the rest of today." No counts of missed work, no red, no streaks, no praise that sounds like pity. If something due today no longer fits, say it once, plainly, with options: do part of it, move the deadline, or see what could make room.

The button is always on the Now screen and the Now widget. When the day has drifted far from the plan the app may make it slightly more visible, but it never sends a notification about it.

### 2.6 Pausing a tag

For putting part of life on hold ("University until February") without deleting anything.

**What it does.** Every tag has a pause / resume button on the Tags screen. Pausing covers all its subtags and tasks, including ones added later. Their tasks leave the plan, calendar, widgets, alerts and notifications, fixed-time tasks included, and the tags' reserved hours are freed. A running session on one of them ends and keeps the time worked.

**How long.** Until resumed by hand (default), or until an optional `Resume on` date, when it comes back by itself. A subtag that was paused separately stays paused when its parent resumes.

**How it looks.** In the task list, paused tasks are grey and faded with a small `Paused` label, at the bottom. They can still be opened, edited, completed and deleted. Paused tags look the same on the Tags screen and show the resume date, if there is one.

**Tasks with another tag.** Any paused tag pauses the task. A task's **main tag** is the one that decides when it is scheduled: its deepest tag with a time window or, if it has none, its first tag. If pausing would also stop tasks whose main tag is *not* being paused, the app asks first, in **one** window that lists them all:

- `Pause it too` (preselected) or `Remove the tag` for each task, plus a way to choose the same for all. `Remove the tag` removes only the tags being paused.
- `Cancel` leaves everything as it was. Nothing is saved until the user confirms.
- There is no "ignore". A task that stays active under a paused tag would need its own stored exception, and pausing would stop being predictable.

Adding a paused tag to a task, or creating a task under one, shows a short note that the task will be paused.

**Tasks waiting for a paused one.** An active task with a hard dependency on a paused task waits too, and so does anything waiting for it. It shows a quiet `Waiting for X (paused)` with an `Unlink` button that removes only that dependency. No red alert, and it stays out of the count of work that doesn't fit.

**Coming back.** Repeats that fell inside the pause never count as missed; the backlog returns as it was. Deadlines keep their real dates, silent while paused. Anything overdue on return is shown once, calmly, with `Move the deadline`.

Pausing, resuming, `Remove the tag` and `Unlink` can all be undone.

---

## 3. Scheduling engine

Stays in plain JavaScript with no browser or storage dependencies, shared by web and Android.

### Fix first

Each item gets a failing test before the fix.

| Problem today | Required behaviour |
|---|---|
| Unfinished work is placed in hours already past | Today's work is scheduled from `now` only |
| An urgent task can be placed before the one it depends on | A task never starts before its hard dependencies end |
| Work can land after its deadline with no "won't fit" alert | Report the shortfall before the deadline |
| Locked times off the 15-minute grid get overlapped | Any slot a locked block touches is unavailable |
| Block ids change on every run | Stable ids (task + occurrence + part), so alarms and widgets can refer to them |
| Each 15-minute slot is returned as its own block | The engine returns merged blocks |
| Tag windows make it very slow | See below |

**Speed.** In a synthetic test on the development PC (60 tasks, 8 tags) one run took 31 ms with a 7-day horizon, 2.1 s with a deadline 90 days away, and 34 s at one year (single run). Without tags, 90 days took 25 ms. The cost is the loop comparing every tag window with every slot. Index slots by day.
Target: under 50 ms for the one-year case on the same PC, then measure on a real phone before relying on it inside widgets.

### New behaviour

- Current session, remaining time, meal and break pools, exceptions, and `Start fresh from now`.
- **Stability:** keep blocks where they were unless something forces a move. A plan that reshuffles constantly is hard to trust.
- **What moved:** every run can be compared with the previous one, for the summary and undo.
- **Tag windows:** windows not marked as dedicated give leftover time to untagged tasks. Dedicated windows stay exclusive.
- **Optional gap between blocks**, 5 or 10 minutes.
- **Paused tags (section 2.6):** one shared helper decides which tags and tasks are paused at `now`, and everything uses it: the engine, web, phone and widgets. Paused tasks are not scheduled and their deadlines don't lengthen the horizon. Paused tags get no windows.
- **Don't simply filter paused tasks out of the engine's input.** Tested on 2026-12-27: a task that depends on a missing one is scheduled as if that one were done. The engine must know the prerequisite is paused and hold the dependent task.

Scheduling from `now` and the new tag window behaviour contradict engine rules 7 and 9 in the `cronograma-dev` skill, and using sessions to calculate remaining time contradicts its "time logs never affect the scheduler" rule. Update the skill in the same change as the code.

---

## 4. Data and sync

### 4.1 Store events, not counters

"Last edit wins" is only safe when two devices don't both update the same running total. So sessions, skips and completions are separate rows, and totals are calculated from them.

| Table | Contents |
|---|---|
| `tasks` | All current fields: title, description, colour, priority, tags, deadline, alert window, duration (optional for Inbox), splittable, ignore breaks, recurrence rule, locked time, parent task, status, completed at, created at |
| `tags` | All current fields: name, colour, parent, duration, dates, dedicated flag, window mode, windows, auto-expand settings, archived state, `paused_at` and `paused_until` (section 2.6) |
| `dependencies` | Task, depends on, hard or soft. **Missing from the earlier draft** |
| `occurrences` | One row per repeat of a routine: done, skipped or moved. The id is built from task + date, so two devices marking the same one agree |
| `work_sessions` | Task, start, end, notes, confirmed or provisional. Replaces `time_logs` |
| `day_events` | Meals taken, breaks taken, exceptions, day extensions, fresh starts |
| `meal_slots` | The user's meals: name, icon, duration, preferred and latest time, days |
| `settings` | One row per setting group, including the break allowance |

`accumulated_count`, `iterations_completed` and `next_occurrence` are no longer edited directly. They are calculated from `occurrences`, starting from the values at import.

**Pauses and routines.** Only the tag the user paused stores `paused_at` and the optional `paused_until`. What that covers is worked out, never copied to subtags or tasks. Both are part of the tag's row, so Supabase needs no change.

Repeats that pass during a pause get ordinary `skipped` rows in `occurrences`. Without them a daily routine with catch-up came back from four weeks away with 5 missed sessions, its cap (tested 2026-12-27). Rules:

- Write these rows before counting missed repeats, wherever that happens: web start-up, the phone engine and sync reconciliation.
- If the app was closed through the whole pause, write them on the next opening, using `paused_at` and `paused_until`.
- Write any that are due before resuming, before pausing again, and before a paused tag or task is moved, untagged, archived or deleted.
- They use the existing ids (task + date), so two devices agree.

If two devices each have a session running, the later start wins and the earlier one ends at that moment.

### 4.2 Sync rules

- Save locally, update the screen, then send immediately. Changes made offline wait in a queue that survives closing the app.
- Conflicts are settled per row, using the edit time limited to the server's clock, so a device with a wrong clock can't win forever.
- Deletions are kept as markers so other devices don't bring items back.
- Each saved change gets a per-user sequence number. Devices ask for "everything after number N", on opening, on reconnecting, and when notified live.
- Row Level Security on every table, for reads and writes.

Free Supabase projects [pause after about a week without activity](https://supabase.com/docs/guides/platform/free-project-pausing). The app must keep working locally and say clearly that sync is paused.

### 4.3 Moving existing data

1. Export a backup from the device with the most up-to-date data.
2. Import into Supabase and compare counts per table, plus dependencies and locked times.
3. Keep the old Redis copy untouched until the new sync has been used for two weeks.

---

## 5. Android app

### 5.1 Native where it matters, reused where it doesn't

The phone app has **every** feature. What differs is how each screen is built.

| Native Kotlin (used many times a day) | Existing web screens, inside the app (used occasionally) |
|---|---|
| Now and morning view | Tag setup, time windows, pausing, archive and deletion |
| Day timeline | Task export ("Print") |
| Task list and Inbox | History and statistics |
| Quick add and a short task editor | Full task editor: recurrence, dependencies, alert windows |
| Eat, Break, Something came up, Start fresh | Work hours, appearance and other settings |
| Sign-in and notification settings | Backup import and export |
| Widgets and alarms | |

**Why not fully hybrid:** widgets, alarms, storage and background sync need Kotlin anyway, and the daily screens benefit most from native scrolling, keyboard and gestures.

**Why not fully native:** tags, history, settings and export are about 3,900 lines of working code. Rebuilding them adds a lot of work for screens opened now and then.

**Rules for the reused screens**

- They ship inside the app and work offline. They never load the website.
- They open as normal app pages: same colours, native title bar, the back gesture works, and the web app's own navigation is hidden.
- They use the phone's database through **one** new data adapter that implements `src/data/dal.js` and calls Kotlin. They never keep their own copy of the data, and web sync is switched off inside them.
- File actions go through Android: export opens the share sheet, import opens the file picker. The web versions rely on browser downloads, which won't work as they are inside an app.
- If one of them feels clumsy in daily use, rebuild that one natively. Nothing else has to change.

### 5.2 Building blocks

Jetpack Compose for native screens, a WebView for reused ones, Room for storage, Jetpack Glance for widgets, AlarmManager for alarms, Supabase for sync, and QuickJS to run the shared engine.

**Prove first, before building screens,** on a real phone:

1. **Widget:** with the app closed, a tap saves, runs the engine and refreshes the widget. If the embedded engine is too slow or unreliable, port it to Kotlin and check both versions against the same test cases.
2. **Reused screen:** the tag screen opens offline inside the app, saves a change to the phone's database, and a native screen shows it immediately.

### 5.3 Widgets

1. **Now** (small): the current task and when it ends, what's next, and `Done`, `Eat`, `Break`, `Something came up`, `Start fresh`. It replaces the permanent lock-screen bar. In the morning it shows the morning view: first task, how full the day is, and `Looks good`.
2. **Day** (larger, scrollable): the day's timeline from the current time onward, with tasks, meals and appointments. Complete or remove in place, tap to edit, add.
3. **To-do:** today, Inbox or one tag, chosen per widget. Complete, delete with undo, tap to edit, add.
4. **Month calendar (later):** the most work for the least daily help.

If the widget is made too small for every button, `Done` and `Start fresh` stay and the rest move behind one `More` button. Widgets show end times ("until 11:30") rather than a ticking countdown, because Android limits how often they refresh.

Android doesn't allow typing inside a widget, so adding and editing opens a small sheet over the home screen.

### 5.4 Distribution

- Use Google Play's **internal testing** track: private, installed and updated through the Play Store. Confirm its current terms in Play Console.
- A public release is optional. Personal accounts created after 13 November 2023 must first run a [closed test with 12 testers for 14 days](https://support.google.com/googleplay/android-developer/answer/14151465).
- A verified developer account also helps with Android's [2027 rules for apps from outside the Play Store](https://support.google.com/android-developer-console/answer/16561738).
- Exact alarms: Android has a permission [granted at install for certain app categories](https://developer.android.com/about/versions/14/changes/schedule-exact-alarms), such as calendar and alarm apps. Check that Cronograma qualifies under Play policy. Otherwise ask for the user-granted one and explain why.

---

## 6. Notifications

| Type | Default | Notes |
|---|---|---|
| **Timer ended** (meal, break, exception) | On | `Start next` / `15 more minutes`. While it runs, a quiet countdown shows the end time and `Finish early` |
| **Next block** (one ends or another begins) | On | `Done` / `More time` / `Didn't start` |
| **Morning kickoff** | Off, switch in Settings | At a time the user picks. Opens the morning view, which the Now widget shows anyway |
| Permanent lock-screen bar | Removed | Replaced by the Now widget |
| Deadline danger alerts | Deferred | Likely to cause dread. Deadlines at risk appear calmly on the Now screen |
| Evening wrap-up | Deferred | `That's it for today` covers closing the day |

- Each type can be turned off separately.
- Alarms are set on the phone itself, so they work offline.
- A timer started on desktop sends the phone a **visible** notification ("Lunch until 14:15"). Google may [slow down high-priority messages that show nothing](https://firebase.google.com/docs/cloud-messaging/android-message-priority.md).
- After `Start fresh from now`, notifications for the old plan are cancelled at once.

---

## 7. Desktop

The web app, installed from the browser, is enough for v2. The phone is the reliable alarm.

A Chrome extension could add a "Now" panel beside any page, one-click capture of the current page as a task, and alarms while Chrome is open without a Cronograma tab. It is appealing but not necessary, and it is another product to maintain. Reconsider after Phase 4.

---

## 8. Phases

Each phase ends with something used in real life before the next begins.

**Changed 2026-12-27:** the week of real use now happens after all phases are built. Each phase is still tested before the next starts, and what the week turns up goes into a lighter v3 polish plan.

### Phase 1: Repair
- Add the missing 192 and 512 px icons and remove the duplicate manifest.
- Stop shipping `crono_main_sync` as the default key. **Back up first**, then move existing devices to one generated key.
- Fix the engine problems in section 3 and the sync test that hangs in its fake Redis section.
- Open the calendar at the current time.

**Done when:** the app installs on the phone, all tests finish and pass, and nothing unfinished is placed in the past.

### Phase 2: The live day, on the web
- Now screen with morning view, current session, quick add and Inbox.
- Meal and break pools, "It's happening now" exceptions, `Start fresh from now`, undo and "what moved".

**Done when:** it has survived a week of real days, including at least one that fell apart.

### Phase 3: New sync, on the web
- Supabase tables, sign-in, offline queue, live updates, data import.

**Done when:** two browsers edited offline and reconnected keep every edit to different items, settle same-item edits the same way, and don't bring back deletions.

### Phase 4: Android
Build in this order:

1. Both proofs in section 5.2.
2. Storage, sign-in and sync.
3. Native daily screens and the short task editor.
4. Reused screens: tags, export, history, full task editor, settings, backup.
5. Alarms and notifications, including the morning kickoff switch.
6. Widgets: Now, then Day, then To-do.

**Done when:** a meal started on desktop rings on the phone with its screen off, a widget tap appears on desktop within seconds, and tags can be edited and tasks exported on the phone with no connection.

### Phase 4b: Pausing tags
Section 2.6, on web and phone, before Phase 5, because "Help me make room" must know what is paused. Commit the Phase 4 work first. Build in this order:

1. The shared helper and the engine rules, tests first.
2. `skipped` rows for paused repeats, on web, on the phone and in sync.
3. Tags screen: pause, resume, `Resume on`, and the window for tasks with another main tag.
4. Paused look in both task lists (web and native), and `Waiting for X (paused)` with `Unlink`.
5. Undo for all of it, including tag and dependency changes, which undo doesn't cover yet.

**Tests must cover:** a pause inherited through several levels; a separately paused subtag; a fixed-time task; freed dedicated hours; a chain of waiting tasks; `Resume on` passing while the app is closed; a routine's backlog being the same before and after; and one device pausing while another is offline.

**Done when:** a tag with subtags, a daily routine and a fixed appointment is paused on one device and disappears from the plan, calendar and widgets on both, then resumes on its date with nothing lost and no added backlog.

### Phase 5: Making room
- "Help me make room" on web and phone.
- Then choose from: month widget, calendar import, deferred notifications, Chrome extension.

---

## 9. For the implementing agent

- Read `.agents/skills/cronograma-dev/SKILL.md` before changing code. Its section 0 says when to open the other skills.
- Where this plan contradicts that skill or `IMPLEMENTATION_SPEC.md`, this plan wins. Update the skill in the same change.
- Work on one phase at a time, in small commits, and stop for the user's review at each "Done when". Don't start the next phase early.
- Ask before anything that touches real user data: changing the sync key, importing into Supabase, or deleting the Redis copy.
- Never put passwords, service keys or signing keys in the repository.
- Node is bundled in `tools/node` (ignored by git). `run-dev.cmd` starts the app.
- Tests are plain scripts, run one at a time: `tools/node/node.exe test/recurrence-test.js`. `test/sync-test.js` currently passes 12 checks and then hangs at the fake Redis section, so run it with a time limit until it is fixed.

**Start here:** Phase 1. First write failing tests for the engine table in section 3, then fix them one by one. The icons and calendar opening time are independent and can be done at any point. The sync key change needs the user, because every device must be backed up and moved together.
