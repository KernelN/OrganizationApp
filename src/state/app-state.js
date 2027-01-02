import { IndexedDBAdapter } from '../data/idb-adapter.js';
import { VercelSync } from '../data/vercel-sync.js';
import { scheduleState } from './schedule-state.js';
import { eventBus } from './event-bus.js';
import { applyAccentColor } from '../utils/color-utils.js';
import { checkMissedOccurrences, formatDateISO } from '../utils/date-utils.js';
import { activeEvent, diffPlans } from '../engine/live-day.js';
import { adoptPlannedBlock } from './live-actions.js';
import { pauseState, pausedRepeats, pausedSessions } from '../engine/pause.js';
import { modeSkippedRepeats, inactiveTodayTaskIds, defaultMonthHorizonDate, todayModeInfo, NORMAL_MODE_ID, PAUSED_MODE_ID } from '../engine/modes.js';
import { playChime } from '../utils/chime.js';
import { cloud } from './cloud.js';
import { AndroidAdapter, insideAndroid } from '../data/android-adapter.js';

const TICK_MS = 30000;
/** Today's plan, kept so a reopened app still knows what should have started. */
const PLAN_KEY = 'crono_plan';

class AppState {
  constructor() {
    // Inside the Android app the phone's database is used, and the native side runs the day and sync
    this.embedded = insideAndroid();
    this.dal = this.embedded ? new AndroidAdapter() : new IndexedDBAdapter();
    this.sync = new VercelSync();
    this.worker = null;
    this.listeners = new Set();

    this.tasks = [];
    this.tags = [];
    this.dependencies = [];
    this.settings = {};
    this.timeLogs = [];
    this.sessions = [];
    this.events = [];
    this.mealSlots = [];
    this.occurrences = [];
    this.schedule = scheduleState.schedule;
    /** The latest undoable action: { label, ops, moved } */
    this.lastChange = null;
    this._requestId = 0;
    this._diffAfter = null;
    this._activeEventId = null;
    this.requestedHorizonDate = null;

    this.syncDebounceTimer = null;
    this.isInitialized = false;
  }

  async init() {
    if (this.isInitialized) return;

    try {
      // 1. Load initial data from DAL
      this.settings = await this.dal.getSettings();
      applyAccentColor(this.settings.accent_color);

      this.tasks = await this.dal.getTasks();
      this.tags = await this.dal.getTags();
      this.dependencies = await this.dal.getDependencies();
      this.timeLogs = await this.dal.getTimeLogs();
      await this._loadLiveRecords();
      this._restorePlan();
      // Returns as soon as it knows whether this device uses cloud sync; connecting carries on behind
      if (!this.embedded) await cloud.init({ dal: this.dal, reload: () => this.reload() });

      // 1b. Check missed occurrences for recurring tasks
      if (!this.embedded) {
        await this._settlePauses();
        await this._catchUpRoutines();
      }

      // 2. Initialize Vercel sync config
      if (this.settings.vercel_sync) {
        this.sync.updateConfig(this.settings.vercel_sync);
      }

      // 2b. Cross-device automatic startup sync
      if (this.sync.isConfigured() && !cloud.linked && !this.embedded) {
        try {
          const remoteMeta = await this.sync.getRemoteMetadata();
          const localLastSync = this.settings.vercel_sync?.last_synced_at;

          const isLocalFreshOrEmpty = this.tasks.length === 0 && (remoteMeta?.taskCount || 0) > 0;
          const isRemoteNewer = remoteMeta?.synced_at && (!localLastSync || new Date(remoteMeta.synced_at) > new Date(localLastSync));

          if (remoteMeta?.exists && (isLocalFreshOrEmpty || isRemoteNewer)) {
            const pullRes = await this.sync.pull(this.dal);
            if (pullRes?.success) {
              this.settings = await this.dal.getSettings();
              this.tasks = await this.dal.getTasks();
              this.tags = await this.dal.getTags();
              this.dependencies = await this.dal.getDependencies();
              this.timeLogs = await this.dal.getTimeLogs();
              await this._loadLiveRecords();
              applyAccentColor(this.settings.accent_color);

              const updatedSync = { ...(this.settings.vercel_sync || {}), last_synced_at: remoteMeta.synced_at };
              await this.dal.updateSettings({ vercel_sync: updatedSync });
              this.settings = { ...this.settings, vercel_sync: updatedSync };

              eventBus.emit('toast:show', { message: 'Cloud sync: latest data restored.', type: 'info' });
            }
          }
        } catch (syncErr) {
          console.warn('Startup sync check skipped:', syncErr.message);
        }
      }

      // 3. Initialize Worker
      this.initWorker();

      // 4. Trigger initial schedule computation
      this.triggerRecompute();
      if (!this.embedded) this._startClock();

      this.isInitialized = true;
      this.notify();
    } catch (err) {
      console.error('AppState initialization failed:', err);
      eventBus.emit('toast:show', { message: `App init failed: ${err.message}`, type: 'error' });
    }
  }

  /** Reads everything again after sync changed the database. */
  async reload() {
    this.settings = await this.dal.getSettings();
    this.sync.updateConfig(this.settings.vercel_sync);
    applyAccentColor(this.settings.accent_color);
    this.tasks = await this.dal.getTasks();
    this.tags = await this.dal.getTags();
    this.dependencies = await this.dal.getDependencies();
    this.timeLogs = await this.dal.getTimeLogs();
    await this._loadLiveRecords();
    await this._settlePauses();
    await this._catchUpRoutines();
    this._activeEventId = activeEvent(this.events, Date.now())?.id || null;
    await this.triggerRecompute();
    this.notify();
    eventBus.emit('app:reloaded');
  }

  initWorker() {
    if (this.worker) this.worker.terminate();

    this.worker = new Worker(new URL('../engine/cronograma.worker.js', import.meta.url), { type: 'module' });

    this.worker.onmessage = (e) => {
      const { type, payload } = e.data || {};
      if (type === 'SCHEDULE') {
        if (this._diffAfter && payload.request_id >= this._diffAfter.requestId) {
          if (this.lastChange) {
            this.lastChange.moved = diffPlans(this._diffAfter.blocks, payload.blocks, payload.computed_at);
          }
          this._diffAfter = null;
        }
        scheduleState.setSchedule(payload);
        this.schedule = payload;
        this._savePlan();
        this.notify();
      } else if (type === 'STATUS') {
        scheduleState.setStatus(payload.state);
        this.notify();
      } else if (type === 'ERROR') {
        eventBus.emit('toast:show', { message: `Scheduler error: ${payload.message}`, type: 'error' });
      }
    };
  }

  /** Extends the computed schedule horizon on demand (e.g. when browsing future months). */
  ensureHorizon(dateStr) {
    if (!dateStr) return;
    if (this.requestedHorizonDate && this.requestedHorizonDate >= dateStr) return;
    this.requestedHorizonDate = dateStr;
    this.triggerRecompute({ adopt: false });
  }

  /**
   * @param {Object} [options]
   * @param {boolean} [options.repack] - Lay the plan out again instead of keeping blocks in place
   * @param {boolean} [options.adopt] - First assume a block that has started is being followed
   */
  async triggerRecompute({ repack = false, adopt = true } = {}) {
    if (!this.worker) return;
    if (adopt && !this.embedded) await this._adopt();
    const nowIso = new Date().toISOString();
    this.worker.postMessage({
      type: 'COMPUTE',
      payload: {
        request_id: ++this._requestId,
        tasks: this.tasks,
        tags: this.tags,
        dependencies: this.dependencies,
        settings: this.settings,
        now: nowIso,
        live: {
          sessions: this.sessions,
          events: this.events,
          mealSlots: this.mealSlots,
          breakPool: this.settings.break_pool,
          handled: this.occurrences.map(o => o.id),
          previousBlocks: repack ? [] : this.schedule.blocks,
          minHorizonDate: defaultMonthHorizonDate(nowIso, this.requestedHorizonDate)
        }
      }
    });
  }

  /* ── Live day ── */

  /** The state that live actions read. */
  liveState() {
    return {
      tasks: this.tasks,
      tags: this.tags,
      dependencies: this.dependencies,
      sessions: this.sessions,
      events: this.events,
      occurrences: this.occurrences,
      mealSlots: this.mealSlots,
      settings: this.settings,
      plan: this.schedule.blocks || []
    };
  }

  /**
   * Applies the result of a live action and remembers it for undo.
   * @param {Object|null} result - { label, ops, repack }
   */
  async perform(result) {
    if (!result) return;
    try {
      const before = this.schedule.blocks || [];
      const ops = await this._write(result.ops);
      this.lastChange = { label: result.label, ops, moved: [] };
      if (ops.some(op => op.collection === 'tasks' && op.after?.status === 'completed')) {
        await this.dal.pruneHistory();
        this.tasks = await this.dal.getTasks();
      }
      this._activeEventId = activeEvent(this.events, Date.now())?.id || null;
      this._diffAfter = { blocks: before, requestId: this._requestId + 1 };
      await this.triggerRecompute({ repack: result.repack, adopt: false });
      this.debounceSync();
      this.notify();
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async undoLastChange() {
    const change = this.lastChange;
    if (!change) return;
    this.lastChange = null;
    for (const op of [...change.ops].reverse()) {
      if (op.before) await this.dal.saveRecord(op.store, op.before);
      else await this.dal.removeRecord(op.store, op.id);
    }
    this.tasks = await this.dal.getTasks();
    this.tags = await this.dal.getTags();
    this.dependencies = await this.dal.getDependencies();
    this.settings = await this.dal.getSettings();
    await this._loadLiveRecords();
    this._activeEventId = activeEvent(this.events, Date.now())?.id || null;
    await this.triggerRecompute({ repack: true, adopt: false });
    this.debounceSync();
    this.notify();
  }

  dismissChange() {
    this.lastChange = null;
    this.notify();
  }

  async saveMealSlot(meal) {
    await this.dal.saveRecord('meal_slots', meal);
    await this._afterMealChange();
  }

  async deleteMealSlot(id) {
    await this.dal.removeRecord('meal_slots', id);
    await this._afterMealChange();
  }

  async _afterMealChange() {
    this.mealSlots = await this.dal.listRecords('meal_slots');
    await this.triggerRecompute({ repack: true });
    this.debounceSync();
    this.notify();
  }

  async _write(ops) {
    const lists = {
      tasks: 'tasks',
      tags: 'tags',
      dependencies: 'dependencies',
      work_sessions: 'sessions',
      day_events: 'events',
      occurrences: 'occurrences'
    };
    const applied = [];
    for (const op of ops) {
      if (op.collection === 'settings') {
        const before = { ...this.settings };
        if (op.after) {
          await this.dal.saveRecord('settings', { ...op.after, key: 'user_settings' });
          this.settings = await this.dal.getSettings();
        }
        applied.push({ ...op, store: 'settings', before });
        continue;
      }
      const list = this[lists[op.collection]];
      const index = list.findIndex(r => r.id === op.id);
      const before = index === -1 ? null : list[index];
      if (!op.after) {
        await this.dal.removeRecord(op.collection, op.id);
        if (index !== -1) list.splice(index, 1);
      } else {
        await this.dal.saveRecord(op.collection, op.after);
        if (index === -1) list.push(op.after);
        else list[index] = op.after;
      }
      applied.push({ ...op, store: op.collection, before });
    }
    return applied;
  }

  async _adopt() {
    // Two ticks arriving together must not start the same block twice
    if (this._adopting) return;
    const result = adoptPlannedBlock(this.liveState(), new Date().toISOString());
    if (!result) return;
    this._adopting = true;
    try {
      await this._write(result.ops);
      this.debounceSync();
    } finally {
      this._adopting = false;
    }
  }

  /** Ends work in progress or unanswered prompts on a task completed or removed elsewhere. */
  async _closeSessions(taskId, status) {
    const now = new Date().toISOString();
    const ops = this.sessions
      .filter(s => s.task_id === taskId && !s.end && s.status !== 'skipped')
      .map(s => ({
        collection: 'work_sessions',
        id: s.id,
        after: { ...s, end: s.planned_end < now ? s.planned_end : now, status }
      }));
    await this._write(ops);
  }

  /**
   * Records what pauses owe: skipped repeats, and an end to work on held tasks.
   * Runs before missed repeats are counted and before anything that changes what a pause covers.
   */
  async _settlePauses() {
    const now = new Date().toISOString();
    const { held } = pauseState(this.tags, this.tasks, this.dependencies, now);
    const modeInactive = inactiveTodayTaskIds(this.tasks, this.tags, this.settings, this.events, now);
    const allHeld = new Set([...held, ...modeInactive]);
    const tagSkipped = pausedRepeats(this.tasks, this.tags, this.occurrences, now);
    const modeSkipped = modeSkippedRepeats(this.tasks, this.tags, this.settings, this.events, [...this.occurrences, ...tagSkipped], now);
    await this._write([
      ...tagSkipped.map(r => ({ collection: 'occurrences', id: r.id, after: r })),
      ...modeSkipped.map(r => ({ collection: 'occurrences', id: r.id, after: r })),
      ...pausedSessions(this.sessions, allHeld, now).map(s => ({ collection: 'work_sessions', id: s.id, after: s }))
    ]);
  }

  async _loadLiveRecords() {
    this.sessions = await this.dal.listRecords('work_sessions');
    this.events = await this.dal.listRecords('day_events');
    this.mealSlots = await this.dal.listRecords('meal_slots');
    this.occurrences = await this.dal.listRecords('occurrences');
  }

  async _catchUpRoutines() {
    const now = new Date().toISOString();
    const handled = new Set(this.occurrences.map(o => o.id));
    for (const t of this.tasks) {
      if (!t.recurrence || t.status !== 'active') continue;
      const { missedCount, advanced, newNextOccurrence, newAccumulatedCount } = checkMissedOccurrences(t, now, handled);
      if (missedCount === 0 && !advanced) continue;
      const updated = await this.dal.updateTask(t.id, {
        accumulated_count: newAccumulatedCount,
        recurrence: { ...t.recurrence, next_occurrence: newNextOccurrence }
      });
      const idx = this.tasks.findIndex(item => item.id === t.id);
      if (idx !== -1) this.tasks[idx] = updated;
    }
  }

  _savePlan() {
    try {
      const today = formatDateISO(new Date());
      const blocks = (this.schedule.blocks || []).filter(b => formatDateISO(b.start) === today);
      localStorage.setItem(PLAN_KEY, JSON.stringify({ date: today, blocks }));
    } catch {
      // Storage full or blocked: the plan is recomputed anyway
    }
  }

  _restorePlan() {
    try {
      const saved = JSON.parse(localStorage.getItem(PLAN_KEY));
      if (saved?.date === formatDateISO(new Date())) {
        this.schedule = { ...this.schedule, blocks: saved.blocks };
      }
    } catch {
      // Nothing saved yet
    }
  }

  _startClock() {
    this._activeEventId = activeEvent(this.events, Date.now())?.id || null;
    setInterval(() => this._tick(), TICK_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this._tick();
    });
  }

  async _tick() {
    const active = activeEvent(this.events, Date.now());
    if (this._activeEventId && !active) {
      const ended = this.events.find(e => e.id === this._activeEventId);
      if (ended) {
        playChime();
        eventBus.emit('toast:show', { message: `${ended.title} time is up.`, type: 'info', duration: 0 });
      }
    }
    this._activeEventId = active?.id || null;
    await this.triggerRecompute();
    this.notify();
  }

  debounceSync() {
    if (this.embedded) return;
    cloud.changed();
    if (this.syncDebounceTimer) clearTimeout(this.syncDebounceTimer);
    this.syncDebounceTimer = setTimeout(async () => {
      // Once cloud sync is in use, the old copy is left as it was
      if (this.sync.isConfigured() && !cloud.linked) {
        try {
          const res = await this.sync.push(this.dal);
          if (res?.synced_at) {
            const updatedSync = { ...(this.settings.vercel_sync || {}), last_synced_at: res.synced_at };
            await this.dal.updateSettings({ vercel_sync: updatedSync });
            this.settings = { ...this.settings, vercel_sync: updatedSync };
          }
          eventBus.emit('sync:updated', { lastSync: new Date().toISOString() });
        } catch (err) {
          eventBus.emit('toast:show', { message: err.message, type: 'warning' });
        }
      }
    }, 30000);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify() {
    for (const listener of this.listeners) {
      if (typeof listener.requestUpdate === 'function') {
        listener.requestUpdate();
      } else if (typeof listener === 'function') {
        listener(this);
      }
    }
  }

  /* ── Task Operations ── */
  async createTask(taskData) {
    try {
      const payload = { ...taskData };
      // Quick-adding an untagged task while in a custom mode assigns it to that active mode
      if (payload.modes === undefined && (!Array.isArray(payload.tag_ids) || payload.tag_ids.length === 0)) {
        const { mode } = todayModeInfo(this.settings, this.events, new Date().toISOString());
        if (mode.id !== NORMAL_MODE_ID && mode.id !== PAUSED_MODE_ID) {
          payload.modes = [mode.id];
        }
      }
      const task = await this.dal.createTask(payload);
      this.tasks.push(task);
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: `Task "${task.title}" created.`, type: 'success' });
      return task;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async updateTask(id, updates) {
    try {
      await this._settlePauses();
      const updated = await this.dal.updateTask(id, updates);
      const idx = this.tasks.findIndex(t => t.id === id);
      if (idx !== -1) this.tasks[idx] = updated;
      await this._settlePauses();
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: `Task updated.`, type: 'success' });
      return updated;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async deleteTask(id) {
    try {
      await this.dal.deleteTask(id);
      await this._closeSessions(id, 'skipped');
      this.tasks = this.tasks.filter(t => t.id !== id);
      this.dependencies = this.dependencies.filter(d => d.task_id !== id && d.depends_on_id !== id);
      this.timeLogs = this.timeLogs.filter(l => l.task_id !== id);
      this.triggerRecompute({ repack: true });
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Task deleted.', type: 'info' });
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async completeTask(id) {
    try {
      await this._settlePauses();
      const completed = await this.dal.completeTask(id);
      await this._closeSessions(id, 'confirmed');
      const idx = this.tasks.findIndex(t => t.id === id);
      if (idx !== -1) this.tasks[idx] = completed;
      if (completed.recurrence) {
        this.occurrences = await this.dal.listRecords('occurrences');
      }
      this.triggerRecompute({ repack: true });
      this.debounceSync();
      this.notify();

      if (completed.accumulated_count > 0) {
        eventBus.emit('toast:show', { message: `Completed 1 instance (${completed.accumulated_count} accumulated remaining) ⚡`, type: 'success' });
      } else if (completed.recurrence) {
        const nextDate = completed.recurrence.next_occurrence ? new Date(completed.recurrence.next_occurrence).toLocaleDateString() : '';
        eventBus.emit('toast:show', { message: `Repeating task completed! Next: ${nextDate} 🔄`, type: 'success' });
      } else {
        eventBus.emit('toast:show', { message: 'Task completed! 🎉', type: 'success' });
      }
      return completed;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  /* ── Tag Operations ── */
  async createTag(tagData) {
    try {
      const tag = await this.dal.createTag(tagData);
      this.tags.push(tag);
      // createTag does not trigger recompute (no tasks linked yet)
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: `Tag "${tag.name}" created.`, type: 'success' });
      return tag;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async updateTag(id, updates) {
    try {
      await this._settlePauses();
      const updated = await this.dal.updateTag(id, updates);
      const idx = this.tags.findIndex(t => t.id === id);
      if (idx !== -1) this.tags[idx] = updated;
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Tag updated.', type: 'success' });
      return updated;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async deleteTag(id, options = {}) {
    try {
      await this._settlePauses();
      await this.dal.deleteTag(id, options);
      this.tags = await this.dal.getTags();
      this.tasks = await this.dal.getTasks();
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Tag deleted.', type: 'info' });
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async archiveTag(id, options = {}) {
    try {
      await this._settlePauses();
      await this.dal.archiveTag(id, options);
      this.tags = await this.dal.getTags();
      this.tasks = await this.dal.getTasks();
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Tag archived.', type: 'info' });
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async unarchiveTag(id, options = {}) {
    try {
      await this._settlePauses();
      await this.dal.unarchiveTag(id, options);
      this.tags = await this.dal.getTags();
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Tag unarchived.', type: 'success' });
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  /* ── Dependency Operations ── */
  async createDependency(depData) {
    try {
      const dep = await this.dal.createDependency(depData);
      if (!this.dependencies.some(d => d.id === dep.id)) {
        this.dependencies.push(dep);
      }
      await this._settlePauses();
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Dependency added.', type: 'success' });
      return dep;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async deleteDependency(id) {
    try {
      await this.dal.deleteDependency(id);
      this.dependencies = this.dependencies.filter(d => d.id !== id);
      this.triggerRecompute();
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Dependency removed.', type: 'info' });
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  /* ── Time Log Operations ── */
  async createTimeLog(logData) {
    try {
      const log = await this.dal.createTimeLog(logData);
      this.timeLogs.push(log);
      // Time logs are informational only — no recompute trigger
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Time log added.', type: 'success' });
      return log;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  async deleteTimeLog(id) {
    try {
      await this.dal.deleteTimeLog(id);
      this.timeLogs = this.timeLogs.filter(l => l.id !== id);
      this.debounceSync();
      this.notify();
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  /* ── Settings Operations ── */
  async updateSettings(updates) {
    try {
      this.settings = await this.dal.updateSettings(updates);
      if (updates.accent_color) {
        applyAccentColor(updates.accent_color);
      }
      if (updates.vercel_sync) {
        this.sync.updateConfig(updates.vercel_sync);
      }
      this.triggerRecompute({ repack: true });
      this.debounceSync();
      this.notify();
      eventBus.emit('toast:show', { message: 'Settings saved.', type: 'success' });
      return this.settings;
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }
  }

  /* ── Bulk Import / Export Operations ── */
  async exportAllData() {
    try {
      const data = await this.dal.exportAll();
      return data;
    } catch (err) {
      eventBus.emit('toast:show', { message: `Export failed: ${err.message}`, type: 'error' });
      throw err;
    }
  }

  async importAllData(data) {
    if (!data || typeof data !== 'object') {
      const err = new Error('Invalid backup data format.');
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
      throw err;
    }

    try {
      // Clear any pending debounced sync timer so previous actions don't push
      if (this.syncDebounceTimer) {
        clearTimeout(this.syncDebounceTimer);
        this.syncDebounceTimer = null;
      }

      // Persist all imported data to IndexedDB (also clears sync_state)
      await this.dal.importAll(data);
      cloud.disconnected();
      // Signed in, the phone would link again by itself and merge the account back in
      if (this.embedded) window.CronoAndroid.signOut();

      // Refresh in-memory reactive state from DAL
      this.settings = await this.dal.getSettings();
      this.tasks = await this.dal.getTasks();
      this.tags = await this.dal.getTags();
      this.dependencies = await this.dal.getDependencies();
      this.timeLogs = await this.dal.getTimeLogs();

      // Apply theme & sync configs from restored settings
      if (this.settings.accent_color) {
        applyAccentColor(this.settings.accent_color);
      }
      if (this.settings.vercel_sync) {
        this.sync.updateConfig(this.settings.vercel_sync);
      }

      await this._loadLiveRecords();
      this.lastChange = null;

      // Check missed occurrences for any active recurring tasks in imported dataset
      await this._catchUpRoutines();

      // Recompute schedule and notify UI components
      this.triggerRecompute({ repack: true, adopt: false });
      this.notify();

      // NOTE: We deliberately do NOT call this.debounceSync() here, ensuring no auto-push
      eventBus.emit('toast:show', {
        message: this.embedded ? 'Backup restored. Sign in again under More to sync.' : 'Backup imported successfully. Cloud sync was not triggered.',
        type: 'success'
      });

      return { success: true };
    } catch (err) {
      console.error('Import failed:', err);
      eventBus.emit('toast:show', { message: `Import failed: ${err.message}`, type: 'error' });
      throw err;
    }
  }
}

export const appState = new AppState();

/**
 * Lit ReactiveController helper for Web Components.
 */
export class AppStateController {
  constructor(host) {
    this.host = host;
    this.host.addController(this);
    this.unsubscribe = null;
  }

  hostConnected() {
    this.unsubscribe = appState.subscribe(this.host);
  }

  hostDisconnected() {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }
}
