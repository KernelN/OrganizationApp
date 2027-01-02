import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState, AppStateController } from '../../state/app-state.js';
import { describeNow, suggestMeal, breakMinutesTaken } from '../../engine/live-day.js';
import * as actions from '../../state/live-actions.js';
import { formatDateISO, formatHHMM, formatDuration, parseHHMMToMins, getDayName, getDayOfWeekIndex } from '../../utils/date-utils.js';
import { pauseState } from '../../engine/pause.js';
import { inactiveTodayTaskIds, NORMAL_MODE_ID, PAUSED_MODE_ID } from '../../engine/modes.js';
import { planRoom } from '../../engine/make-room.js';

const LENGTHS = [15, 30, 60, 120];
const ROOM_LENGTHS = [30, 60, 120, 180];

/**
 * <crono-now-view> — The first screen: what to do now, what is next, and the
 * one-tap ways to tell Cronograma that the day changed.
 */
export class CronoNowView extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        gap: var(--space-md);
        overflow-y: auto;
      }
      h2, h3, p { margin: 0; }
      h2 { font-size: 22px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
      h3 { font-size: 14px; font-weight: 600; }

      /* Same bar as the calendar toolbar */
      .toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: var(--space-sm) var(--space-md);
        background: var(--bg-surface);
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-md);
        border: 1px solid var(--border);
      }
      .date { display: flex; align-items: baseline; gap: var(--space-md); font-weight: 600; font-size: 15px; }
      .clock { font-family: var(--font-mono); font-size: 13px; color: var(--text-secondary); }

      .layout { display: flex; flex-direction: column; gap: var(--space-md); }
      .main, .side { display: flex; flex-direction: column; gap: var(--space-md); min-width: 0; }
      .focus { width: 100%; max-width: 560px; margin: 0 auto; }

      .panel {
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        padding: var(--space-md);
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
      }
      .hero { padding: var(--space-lg); gap: var(--space-md); border-color: var(--accent); box-shadow: var(--glow); }
      .hero.idle { border-color: var(--border); box-shadow: none; }
      .head { display: flex; gap: var(--space-md); align-items: stretch; }
      .strip { width: 4px; flex-shrink: 0; border-radius: var(--radius-sm); background: var(--border-hover); }
      .head-text { display: flex; flex-direction: column; gap: var(--space-xs); min-width: 0; }
      .muted { color: var(--text-secondary); font-size: 13px; }
      .time-left { color: var(--accent); font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
      .progress { height: 4px; border-radius: var(--radius-sm); background: var(--bg-surface); overflow: hidden; }
      .progress span { display: block; height: 100%; background: var(--accent); }

      .actions { display: flex; flex-wrap: wrap; gap: var(--space-sm); }
      .actions .crono-btn { flex: 1 1 auto; min-height: 40px; }
      .hero .actions .crono-btn { flex: 0 1 auto; min-width: 120px; }

      /* The three ways to say the day changed */
      .day-buttons { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-sm); }
      .day-buttons .crono-btn { flex-direction: column; min-height: 64px; line-height: 1.2; text-align: center; }
      .day-buttons .icon { font-size: 18px; }
      .day-buttons [aria-expanded='true'], .chip[aria-pressed='true'] { background: var(--accent-muted); border-color: var(--accent); }

      .section-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-md); }
      a.link { color: var(--accent); font-size: 13px; }
      ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-sm); }
      .item {
        display: flex;
        align-items: center;
        gap: var(--space-md);
        min-height: 52px;
        padding: var(--space-sm) var(--space-md);
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
      }
      .item .strip { align-self: stretch; }
      .item.reserve { border-style: dashed; }
      .item .what { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 14px; font-weight: 600; }
      .when { font-family: var(--font-mono); font-size: 12px; color: var(--text-secondary); white-space: nowrap; }
      .inbox .what { flex-basis: 100%; }
      .inbox { flex-wrap: wrap; gap: var(--space-sm); }

      .change { border-left: 3px solid var(--accent); }
      .row { display: flex; gap: var(--space-sm); align-items: center; flex-wrap: wrap; }
      .row .crono-input { flex: 1 1 160px; width: auto; }
      .room-option {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
        padding: var(--space-sm) var(--space-md);
        background: var(--bg-surface);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        text-align: left;
        cursor: pointer;
        color: var(--text-primary);
      }
      .room-option:hover { border-color: var(--border-hover); }
      .room-option.recommended { border-color: var(--accent); background: var(--accent-muted); }
      .room-option strong { font-size: 14px; }
      .custom-item {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-xs) var(--space-sm);
        background: var(--bg-surface);
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-size: 13px;
      }
      .custom-item span { flex: 1; min-width: 0; }
      .pool { display: flex; justify-content: space-between; gap: var(--space-md); font-size: 13px; }
      .crono-btn:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

      /* Phones keep it short: the next two things, without the day's meal list */
      @media (max-width: 1023px) {
        .upcoming li:nth-child(n + 3):not(.booked) { display: none; }
        .desktop-only { display: none; }
        .hero { padding: var(--space-md); }
        .hero .actions .crono-btn { flex: 1 1 auto; }
      }

      @media (min-width: 1024px) {
        .mobile-only { display: none; }
        :host { overflow: hidden; }
        .layout {
          flex: 1;
          min-height: 0;
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(280px, 380px);
          grid-template-rows: minmax(0, 1fr);
        }
        .main, .side { overflow-y: auto; padding: 2px var(--space-sm) 2px 2px; }
        .focus { display: flex; max-width: 640px; }
      }
    `
  ];

  static properties = {
    chooser: { state: true }, // '' | 'eat' | 'busy'
    justOne: { state: true },
    quickTitle: { state: true },
    quickMinutes: { state: true },
    busyTitle: { state: true },
    busyMode: { state: true }, // 'now' | 'room'
    roomPlan: { state: true },
    customizing: { state: true },
    customKeys: { state: true }
  };

  constructor() {
    super();
    this.appStateCtrl = new AppStateController(this);
    this.chooser = '';
    this.justOne = false;
    this.quickTitle = '';
    this.quickMinutes = 0;
    this.busyTitle = '';
    this.busyMode = 'now';
    this.roomPlan = null;
    this.customizing = false;
    this.customKeys = [];
  }

  _act(action, ...args) {
    this.chooser = '';
    this.busyTitle = '';
    this.busyMode = 'now';
    this.roomPlan = null;
    this.customizing = false;
    this.customKeys = [];
    return appState.perform(action(appState.liveState(), ...args, new Date().toISOString()));
  }

  _checkRoom(minutes) {
    const plan = planRoom({
      tasks: appState.tasks,
      tags: appState.tags,
      dependencies: appState.dependencies,
      settings: appState.settings,
      live: {
        sessions: appState.sessions,
        events: appState.events,
        mealSlots: appState.mealSlots,
        breakPool: appState.settings.break_pool,
        handled: appState.occurrences.map(o => o.id)
      },
      now: new Date().toISOString(),
      minutes,
      title: this.busyTitle.trim()
    });
    if (plan.fits) {
      return this._act(actions.applyMakeRoom, { kind: 'direct', minutes: plan.minutes, title: plan.title, slot: plan.slot });
    }
    this.roomPlan = plan;
    this.customizing = false;
    this.customKeys = [];
  }

  _toggleCustomKey(key) {
    this.customKeys = this.customKeys.includes(key)
      ? this.customKeys.filter(k => k !== key)
      : [...this.customKeys, key];
  }

  /** The title as typed now, even if it was written after the suggestions came up. */
  _applyRoom(choice) {
    return this._act(actions.applyMakeRoom, { ...choice, title: this.busyTitle.trim() || choice.title });
  }

  _applyCustomRoom() {
    if (!this.roomPlan) return;
    const chosen = this.roomPlan.customizable.filter(it => this.customKeys.includes(it.key));
    const task_ids = chosen.filter(it => it.kind === 'move').map(it => it.task_id);
    const catchup_task_ids = chosen.filter(it => it.kind === 'catchup').map(it => it.task_id);
    const occurrences = chosen.filter(it => it.kind === 'skip' && it.occurrence_id).map(it => ({ id: it.occurrence_id, task_id: it.task_id }));
    return this._applyRoom({
      kind: 'custom',
      minutes: this.roomPlan.minutes,
      title: this.roomPlan.title,
      slot: this.roomPlan.slot,
      task_ids,
      catchup_task_ids,
      occurrences
    });
  }

  _task(id) {
    return appState.tasks.find(t => t.id === id);
  }

  _name(block) {
    if (block.kind) return `${block.icon ? `${block.icon} ` : ''}${block.title}`;
    return this._task(block.task_id)?.title || 'Task';
  }

  _minutesLeft(end) {
    return Math.max(0, Math.ceil((new Date(end) - Date.now()) / 60000));
  }

  /** Task colour for a block; meals, breaks and interruptions stay neutral. */
  _strip(block) {
    const color = block?.kind ? null : this._task(block?.task_id)?.color;
    return html`<span class="strip" style=${color ? `background:${color}` : ''}></span>`;
  }

  _renderChange() {
    const change = appState.lastChange;
    if (!change) return '';
    const day = iso => formatDateISO(iso) === formatDateISO(new Date())
      ? formatHHMM(iso)
      : `${new Date(iso).toLocaleDateString('en-US', { weekday: 'short' })} ${formatHHMM(iso)}`;
    const moved = change.moved.slice(0, 4);
    return html`
      <div class="panel change" role="status">
        <p><strong>${change.label}</strong></p>
        ${moved.map(m => html`<p class="muted">${this._task(m.task_id)?.title || 'Task'} ${m.to ? `moves to ${day(m.to)}` : 'leaves the plan'}</p>`)}
        ${change.moved.length > moved.length ? html`<p class="muted">and ${change.moved.length - moved.length} more</p>` : ''}
        <div class="row">
          <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => appState.undoLastChange()}>Undo</button>
          <button class="crono-btn crono-btn-icon crono-btn-sm" @click=${() => appState.dismissChange()}>Dismiss</button>
        </div>
      </div>
    `;
  }

  _renderQuestion(session) {
    const task = this._task(session.task_id);
    if (!task) return '';
    return html`
      <div class="panel hero">
        <div class="head">
          ${this._strip(session)}
          <div class="head-text">
            <p class="muted">Until ${formatHHMM(session.planned_end)} you had</p>
            <h2>${task.title}</h2>
          </div>
        </div>
        <div class="actions">
          <button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.finishItem, { session })}>Done</button>
          <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.moreTime, session, 15)}>15 more minutes</button>
          <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.didNotStart, session)}>Didn't start</button>
        </div>
      </div>
    `;
  }

  _renderCurrent(view) {
    const block = view.current;
    if (!block) {
      const next = view.upNext[0];
      return html`
        <div class="panel hero idle">
          <h2>${next ? `Free until ${formatHHMM(next.start)}` : 'Nothing else planned today'}</h2>
          ${next && !next.kind ? html`
            <div class="actions">
              <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.startTask, next)}>Start ${this._name(next)} now</button>
            </div>` : ''}
        </div>
      `;
    }

    const session = block.session_id ? appState.sessions.find(s => s.id === block.session_id) : null;
    const event = block.event_id ? view.event : null;
    const nextTask = view.upNext.find(b => !b.kind && !b.is_locked);
    const length = new Date(block.end) - new Date(block.start);
    const elapsed = Math.min(100, Math.max(0, ((Date.now() - new Date(block.start)) / length) * 100));
    return html`
      <div class="panel hero">
        <div class="head">
          ${this._strip(block)}
          <div class="head-text">
            <h2>${this._name(block)}</h2>
            <p class="time-left">${formatDuration(this._minutesLeft(block.end) / 60)} left, until ${formatHHMM(block.end)}</p>
          </div>
        </div>
        <div class="progress" aria-hidden="true"><span style="width:${elapsed}%"></span></div>
        <div class="actions">
          ${event ? html`
            <button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.adjustEvent, event, 0)}>Finish early</button>
            <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.adjustEvent, event, -15)}>15 minutes less</button>
            <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.adjustEvent, event, 15)}>15 minutes more</button>
          ` : block.kind ? html`
            ${nextTask ? html`<button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.startTask, nextTask)}>Start ${this._name(nextTask)} now</button>` : ''}
            <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.skipRest)}>Skip rest</button>
          ` : html`
            <button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.finishItem, session ? { session } : { block })}>Done</button>
            ${session ? html`
              <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.moreTime, session, 15)}>More time</button>
              <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.notToday, { session })}>Not doing this</button>
            ` : ''}
          `}
        </div>
      </div>
    `;
  }

  _renderUpcoming(view) {
    const rest = view.blocks.filter(b => b !== view.current);
    return html`
      <div class="section-head">
        <h3><span class="desktop-only">Rest of today</span><span class="mobile-only">Next</span></h3>
        <a class="link" href="#/calendar">See the whole day</a>
      </div>
      <ul class="upcoming">
        ${rest.map(b => {
          const booked = b.kind === 'exception' && new Date(b.start) > Date.now();
          return html`
          <li class="item ${b.kind ? 'reserve' : ''} ${booked ? 'booked' : ''}">
            ${this._strip(b)}
            <span class="when">${formatHHMM(b.start)}</span>
            <span class="what">${this._name(b)}</span>
            ${b.kind || b.is_locked ? '' : html`
              <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.startTask, b)}>Start</button>`}
            ${booked ? html`
              <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.cancelEvent, b.event_id)}>Cancel</button>` : ''}
          </li>
        `;
        })}
      </ul>
    `;
  }

  _renderDayButtons() {
    const now = Date.now();
    const typical = appState.settings.break_pool?.typical_minutes || 15;
    // Suggestions are for the moment they were made, so reopening starts over
    const toggle = name => {
      this.chooser = this.chooser === name ? '' : name;
      this.roomPlan = null;
      this.customizing = false;
      this.customKeys = [];
    };
    return html`
      <div class="day-buttons">
        <button class="crono-btn crono-btn-secondary" aria-expanded=${this.chooser === 'eat'} @click=${() => toggle('eat')}>
          <span class="icon" aria-hidden="true">🍽️</span>Eat
        </button>
        <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.startBreak, typical)}>
          <span class="icon" aria-hidden="true">☕</span>Break
        </button>
        <button class="crono-btn crono-btn-secondary" aria-expanded=${this.chooser === 'busy'} @click=${() => toggle('busy')}>
          <span class="icon" aria-hidden="true">📌</span>Something came up
        </button>
      </div>
      ${this.chooser === 'eat' ? this._renderMeals(now) : ''}
      ${this.chooser === 'busy' ? this._renderBusy() : ''}
    `;
  }

  _renderBusy() {
    const plan = this.roomPlan;
    const freed = plan
      ? plan.customizable.filter(it => this.customKeys.includes(it.key)).reduce((s, it) => s + it.minutes, 0)
      : 0;
    return html`
      <div class="panel">
        <div class="actions">
          <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm chip"
            aria-pressed=${this.busyMode === 'now'}
            @click=${() => { this.busyMode = 'now'; this.roomPlan = null; }}>It's happening now</button>
          <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm chip"
            aria-pressed=${this.busyMode === 'room'}
            @click=${() => { this.busyMode = 'room'; this.roomPlan = null; }}>Help me make room</button>
        </div>

        <input class="crono-input" aria-label="What is it? (optional)" placeholder="What is it? (optional)" .value=${this.busyTitle} @input=${e => (this.busyTitle = e.target.value)} />

        ${this.busyMode === 'now' ? html`
          <p>About how long?</p>
          <div class="actions">
            ${LENGTHS.map(m => html`
              <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.somethingCameUp, { minutes: m, title: this.busyTitle.trim() })}>${formatDuration(m / 60)}</button>
            `)}
          </div>
        ` : html`
          <p>How much time do you want today?</p>
          <div class="actions">
            ${ROOM_LENGTHS.map(m => html`
              <button class="crono-btn crono-btn-secondary chip" aria-pressed=${plan?.minutes === m}
                @click=${() => this._checkRoom(m)}>${formatDuration(m / 60)}</button>
            `)}
          </div>

          ${plan ? html`
            <p class="muted">${plan.summary}${plan.options.length > 1 ? ' Best option first:' : ''}</p>
            ${plan.options.map(opt => html`
              <button type="button" class="room-option ${opt.recommended ? 'recommended' : ''}"
                @click=${() => this._applyRoom(opt.action)}>
                <strong>${opt.title}</strong>
                <span class="muted">${opt.cost}</span>
              </button>
            `)}
            ${plan.customizable.length ? html`
              <div class="row">
                <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm"
                  @click=${() => (this.customizing = !this.customizing)}>
                  ${this.customizing ? 'Hide Customize' : 'Customize'}
                </button>
              </div>
              ${this.customizing ? html`
                ${plan.customizable.map(it => html`
                  <label class="custom-item">
                    <input type="checkbox" .checked=${this.customKeys.includes(it.key)} @change=${() => this._toggleCustomKey(it.key)} />
                    <span><strong>${it.title}</strong> (${formatDuration(it.minutes / 60)}) — ${it.cost}</span>
                  </label>
                `)}
                <div class="row">
                  <span class="muted">Freed ${formatDuration(freed / 60)} of ${formatDuration(plan.needed_minutes / 60)}</span>
                  <button type="button" class="crono-btn crono-btn-primary crono-btn-sm"
                    ?disabled=${this.customKeys.length === 0}
                    @click=${() => this._applyCustomRoom()}>Apply</button>
                </div>
              ` : ''}
            ` : ''}
          ` : ''}
        `}
      </div>
    `;
  }

  /** Meals and the break allowance: two separate pools, side by side with the plan. */
  _renderPools() {
    const now = new Date();
    const today = formatDateISO(now);
    const day = getDayOfWeekIndex(now);
    const planned = appState.schedule.blocks || [];
    const meals = appState.mealSlots
      .filter(m => (m.days || []).includes(day))
      .sort((a, b) => a.preferred_time.localeCompare(b.preferred_time));
    const pool = appState.settings.break_pool;
    const breaksOn = pool && (pool.days || []).includes(day);
    const status = meal => {
      const had = appState.events.find(e => e.type === 'meal' && e.meal_slot_id === meal.id && e.date === today);
      if (had) return `Had at ${formatHHMM(had.start)}`;
      const block = planned.find(b => b.meal_slot_id === meal.id && formatDateISO(b.start) === today);
      return block ? `Around ${formatHHMM(block.start)}` : 'Time passed';
    };
    return html`
      <div class="panel desktop-only">
        <h3>Meals and breaks</h3>
        ${meals.map(m => html`<div class="pool"><span>${m.icon} ${m.name}</span><span class="when">${status(m)}</span></div>`)}
        ${breaksOn ? html`
          <div class="pool">
            <span>Break time used</span>
            <span class="when">${Math.round(breakMinutesTaken(appState.events, today))} of ${pool.minutes_per_day} min</span>
          </div>` : ''}
        <a class="link" href="#/settings">Change meals and breaks</a>
      </div>
    `;
  }

  _renderMeals(now) {
    const suggested = suggestMeal(appState.mealSlots, appState.events, now);
    const today = getDayOfWeekIndex(new Date(now));
    const others = appState.mealSlots.filter(m => m.id !== suggested?.id && (m.days || []).includes(today));
    return html`
      <div class="panel">
        <div class="actions">
          ${suggested ? html`<button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.startMeal, suggested)}>${suggested.icon} ${suggested.name}, ${suggested.duration_minutes} min</button>` : ''}
          ${others.map(m => html`<button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.startMeal, m)}>${m.icon} ${m.name}</button>`)}
          <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.startMeal, null)}>Just something</button>
        </div>
      </div>
    `;
  }

  /** Work due today that no longer fits: said once, plainly, with options. */
  _renderShortfalls() {
    const today = formatDateISO(new Date());
    const late = (appState.schedule.alerts || [])
      .filter(a => a.level === 'red')
      .map(a => this._task(a.task_id))
      .filter((t, i, list) => t && t.deadline && formatDateISO(t.deadline) <= today && list.indexOf(t) === i)
      .slice(0, 2);
    return late.map(task => {
      const now = new Date();
      const part = { task_id: task.id, item_key: task.id, start: now.toISOString(), end: new Date(now.getTime() + 30 * 60000).toISOString() };
      return html`
        <div class="panel">
          <p>“${task.title}” is due and doesn't fit in the time left.</p>
          <div class="actions">
            ${task.recurrence ? '' : html`<button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.startTask, part)}>Do 30 minutes of it</button>`}
            <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.moveDeadline, task.id)}>Move the deadline a day</button>
          </div>
        </div>
      `;
    });
  }

  _renderMorning(view) {
    const tasks = view.blocks.filter(b => !b.kind && !b.is_locked);
    const fixed = view.blocks.filter(b => b.is_locked);
    const meals = view.blocks.filter(b => b.kind === 'meal');
    const windows = appState.settings.work_windows?.[getDayName(new Date())] || [];
    const workMinutes = windows.reduce((sum, w) => sum + Math.max(0, parseHHMMToMins(w.end) - parseHHMMToMins(w.start)), 0);
    const planned = [...tasks, ...fixed].reduce((sum, b) => sum + (new Date(b.end) - new Date(b.start)) / 60000, 0);
    const share = workMinutes ? Math.round((planned / workMinutes) * 100) : 0;
    const fullness = share >= 85 ? 'A full day' : share >= 50 ? 'A steady day' : 'A light day';
    const list = items => items.map(b => `${this._name(b)} at ${formatHHMM(b.start)}`).join(', ');

    const first = view.blocks.find(b => !b.kind) || view.blocks[0];
    return html`
      <div class="panel hero">
        <p class="muted">Today starts with</p>
        <h2>${this._name(first)}</h2>
        <p class="time-left">at ${formatHHMM(first.start)}</p>
        <p class="muted">${fullness}: ${formatDuration(planned / 60)} planned.</p>
        ${fixed.length ? html`<p class="muted">Fixed: ${list(fixed)}</p>` : ''}
        ${meals.length ? html`<p class="muted">Meals: ${list(meals)}</p>` : ''}
        <div class="actions">
          <button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.acknowledgeMorning)}>Looks good</button>
          <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.makeLighter)}>Make it lighter</button>
          <a class="crono-btn crono-btn-secondary" href="#/tasks">Change something</a>
        </div>
      </div>
    `;
  }

  _renderLight(view) {
    if (!view.light) return '';
    if (view.light.closed) {
      return html`
        <div class="panel">
          <p>That's it for today. The rest is planned for later.</p>
          <div class="actions">
            <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.changeFullness, 1)}>Actually, a bit more</button>
          </div>
        </div>
      `;
    }
    return html`
      <div class="actions">
        <button class="crono-btn crono-btn-secondary chip" aria-pressed=${this.justOne} @click=${() => (this.justOne = !this.justOne)}>Just one thing</button>
        <button class="crono-btn crono-btn-secondary chip" @click=${() => this._act(actions.changeFullness, -1)}>A bit less</button>
        <button class="crono-btn crono-btn-secondary chip" @click=${() => this._act(actions.changeFullness, 1)}>A bit more</button>
        <button class="crono-btn crono-btn-secondary chip" @click=${() => this._act(actions.closeDay)}>That's it for today</button>
      </div>
    `;
  }

  async _quickAdd(e) {
    e.preventDefault();
    const title = this.quickTitle.trim();
    if (!title) return;
    const minutes = this.quickMinutes;
    this.quickTitle = '';
    this.quickMinutes = 0;
    await appState.createTask({ title, priority: 0, duration_hours: minutes ? minutes / 60 : null });
  }

  _renderQuickAdd() {
    const nowIso = new Date().toISOString();
    const { held } = pauseState(appState.tags, appState.tasks, appState.dependencies, nowIso);
    const modeInactive = inactiveTodayTaskIds(appState.tasks, appState.tags, appState.settings, appState.events, nowIso);
    const inbox = appState.tasks.filter(t => t.status === 'active' && !t.duration_hours && !held.has(t.id) && !modeInactive.has(t.id));
    return html`
      <form class="panel" @submit=${this._quickAdd}>
        <h3>Add something</h3>
        <div class="row">
          <input class="crono-input" aria-label="New task" placeholder="What needs doing?" .value=${this.quickTitle} @input=${e => (this.quickTitle = e.target.value)} />
          <button class="crono-btn crono-btn-primary" type="submit">Add</button>
        </div>
        <div class="row">
          <span class="muted">How long?</span>
          ${[15, 30, 60].map(m => html`
            <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm chip" aria-pressed=${this.quickMinutes === m}
              @click=${() => (this.quickMinutes = this.quickMinutes === m ? 0 : m)}>${formatDuration(m / 60)}</button>
          `)}
        </div>
        ${this.quickMinutes ? '' : html`<p class="muted">Not sure? It waits in the Inbox.</p>`}
      </form>
      ${inbox.length ? html`
        <h3>Inbox (${inbox.length})</h3>
        <ul>
          ${inbox.slice(0, 5).map(t => html`
            <li class="item inbox">
              <span class="what">${t.title}</span>
              ${[15, 30, 60].map(m => html`
                <button class="crono-btn crono-btn-secondary crono-btn-sm" aria-label="Plan ${t.title} for ${m} minutes"
                  @click=${() => appState.updateTask(t.id, { duration_hours: m / 60 })}>${formatDuration(m / 60)}</button>
              `)}
            </li>
          `)}
        </ul>
        ${inbox.length > 5 ? html`<a class="link" href="#/tasks">See all in Tasks</a>` : ''}
      ` : ''}
    `;
  }

  _renderToolbar(view) {
    const now = new Date();
    const today = formatDateISO(now);
    const mode = view.mode?.mode;
    const isPaused = view.isPausedDay;
    const isCustom = mode && mode.id !== NORMAL_MODE_ID && mode.id !== PAUSED_MODE_ID;
    return html`
      <div class="toolbar">
        <div class="date">
          <span>${now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
          <span class="clock">${formatHHMM(now)}</span>
          ${isPaused || isCustom ? html`
            <span class="chip" style="padding: 2px 8px; border-radius: var(--radius-sm); background: var(--bg-secondary); border: 1px solid ${mode.color}; font-size: 12px;">
              ${mode.icon} ${view.mode.label}
            </span>
          ` : ''}
        </div>
        <div class="row">
          ${isPaused ? html`
            <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.unpauseDay, today)}>Resume today</button>
          ` : html`
            ${isCustom ? html`
              <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.activateMode, { mode_id: NORMAL_MODE_ID })}>Back to Normal</button>
            ` : ''}
            <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.pauseDay, today, '')}>Pause today</button>
            <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.startFresh)}>Start fresh from now</button>
          `}
        </div>
      </div>
    `;
  }

  _renderPausedHero(view) {
    const today = formatDateISO(new Date());
    const fixed = view.blocks.filter(b => b.is_locked);
    return html`
      <div class="panel hero idle">
        <p class="muted">⏸️ ${view.mode?.label || 'Paused day'}</p>
        <h2>Today is paused</h2>
        <p class="muted">Flexible tasks moved around today and routines are skipped without backlog.${fixed.length ? ' Your fixed appointments stay below.' : ''}</p>
        <div class="actions">
          <button class="crono-btn crono-btn-primary" @click=${() => this._act(actions.unpauseDay, today)}>Resume today</button>
        </div>
      </div>
    `;
  }

  render() {
    const view = describeNow(appState.schedule, { sessions: appState.sessions, events: appState.events }, new Date().toISOString(), appState.settings);
    const question = view.question && this._task(view.question.task_id) ? view.question : null;
    const focus = this.justOne && view.light && !view.light.closed;

    if (focus) {
      return html`
        <div class="main focus">
          ${this._renderChange()}
          ${question ? this._renderQuestion(question) : this._renderCurrent(view)}
          <button class="crono-btn crono-btn-secondary" @click=${() => (this.justOne = false)}>Show the whole day again</button>
        </div>
      `;
    }

    return html`
      ${this._renderToolbar(view)}
      <div class="layout">
        <div class="main">
          ${this._renderChange()}
          ${question ? this._renderQuestion(question) : ''}
          ${view.isPausedDay
            ? this._renderPausedHero(view)
            : (view.morning ? this._renderMorning(view) : this._renderCurrent(view))}
          ${view.isPausedDay ? '' : this._renderShortfalls()}
          ${view.isPausedDay ? '' : this._renderLight(view)}
          ${view.isPausedDay ? '' : this._renderDayButtons()}
          ${this._renderUpcoming(view)}
        </div>
        <aside class="side">
          ${this._renderQuickAdd()}
          ${view.isPausedDay ? '' : this._renderPools()}
        </aside>
      </div>
    `;
  }
}

customElements.define('crono-now-view', CronoNowView);
