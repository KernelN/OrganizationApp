import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState, AppStateController } from '../../state/app-state.js';
import { describeNow, suggestMeal } from '../../engine/live-day.js';
import * as actions from '../../state/live-actions.js';
import { formatDateISO, formatHHMM, formatDuration, parseHHMMToMins, getDayName, getDayOfWeekIndex } from '../../utils/date-utils.js';

const LENGTHS = [15, 30, 60, 120];

/**
 * <crono-now-view> — The first screen: what to do now, what is next, and the
 * one-tap ways to tell Cronograma that the day changed.
 */
export class CronoNowView extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        height: 100%;
        overflow-y: auto;
      }
      .column {
        max-width: 560px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: var(--space-lg);
        padding-bottom: var(--space-xl);
      }
      h2, h3, p { margin: 0; }
      h2 { font-size: 26px; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
      h3 { font-size: 13px; font-weight: 600; color: var(--text-secondary); margin-bottom: var(--space-sm); }
      .muted { color: var(--text-secondary); font-size: 14px; }
      .panel {
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
      }
      .current { border-color: var(--accent); }
      .time-left { font-size: 18px; color: var(--accent); font-variant-numeric: tabular-nums; }
      .actions { display: flex; flex-wrap: wrap; gap: var(--space-sm); }
      .actions .crono-btn { flex: 1 1 auto; min-height: 44px; }
      .fresh { align-self: center; color: var(--text-secondary); text-decoration: underline; background: none; border: none; cursor: pointer; font: inherit; font-size: 14px; padding: var(--space-sm); }
      .fresh:hover { color: var(--text-primary); }
      ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-xs); }
      li { display: flex; align-items: center; gap: var(--space-md); padding: var(--space-sm) var(--space-md); background: var(--bg-secondary); border-radius: var(--radius-md); }
      li .when { font-variant-numeric: tabular-nums; color: var(--text-secondary); font-size: 13px; min-width: 44px; }
      li .what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      .change { border-left: 3px solid var(--accent); padding: var(--space-md); gap: var(--space-sm); }
      .change p { font-size: 14px; }
      .row { display: flex; gap: var(--space-sm); align-items: center; flex-wrap: wrap; }
      .row .crono-input { flex: 1 1 200px; width: auto; }
      .chip { min-height: 36px; }
      .chip[aria-pressed='true'] { background: var(--accent-muted); border-color: var(--accent); }
      a.link { color: var(--accent); font-size: 14px; align-self: flex-start; }
    `
  ];

  static properties = {
    chooser: { state: true }, // '' | 'eat' | 'busy'
    justOne: { state: true },
    quickTitle: { state: true },
    quickMinutes: { state: true },
    busyTitle: { state: true }
  };

  constructor() {
    super();
    this.appStateCtrl = new AppStateController(this);
    this.chooser = '';
    this.justOne = false;
    this.quickTitle = '';
    this.quickMinutes = 0;
    this.busyTitle = '';
  }

  _act(action, ...args) {
    this.chooser = '';
    this.busyTitle = '';
    return appState.perform(action(appState.liveState(), ...args, new Date().toISOString()));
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
          <button class="crono-btn crono-btn-secondary chip" @click=${() => appState.undoLastChange()}>Undo</button>
          <button class="crono-btn crono-btn-icon chip" @click=${() => appState.dismissChange()}>Dismiss</button>
        </div>
      </div>
    `;
  }

  _renderQuestion(session) {
    const task = this._task(session.task_id);
    if (!task) return '';
    return html`
      <div class="panel current">
        <p class="muted">Until ${formatHHMM(session.planned_end)} you had</p>
        <h2>${task.title}</h2>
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
        <div class="panel">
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
    return html`
      <div class="panel current">
        <h2>${this._name(block)}</h2>
        <p class="time-left">${formatDuration(this._minutesLeft(block.end) / 60)} left, until ${formatHHMM(block.end)}</p>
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

  _renderNext(view) {
    const next = view.upNext.slice(0, 2);
    if (next.length === 0) return '';
    return html`
      <section>
        <h3>Next</h3>
        <ul>
          ${next.map(b => html`
            <li>
              <span class="when">${formatHHMM(b.start)}</span>
              <span class="what">${this._name(b)}</span>
              ${b.kind || b.is_locked ? '' : html`
                <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._act(actions.startTask, b)}>Start</button>`}
            </li>
          `)}
        </ul>
      </section>
    `;
  }

  _renderDayButtons(view) {
    const now = Date.now();
    const typical = appState.settings.break_pool?.typical_minutes || 15;
    return html`
      <section>
        <div class="actions">
          <button class="crono-btn crono-btn-secondary" aria-expanded=${this.chooser === 'eat'} @click=${() => (this.chooser = this.chooser === 'eat' ? '' : 'eat')}>Eat</button>
          <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.startBreak, typical)}>Break</button>
          <button class="crono-btn crono-btn-secondary" aria-expanded=${this.chooser === 'busy'} @click=${() => (this.chooser = this.chooser === 'busy' ? '' : 'busy')}>Something came up</button>
        </div>
      </section>
      ${this.chooser === 'eat' ? this._renderMeals(now) : ''}
      ${this.chooser === 'busy' ? html`
        <div class="panel">
          <p>About how long?</p>
          <div class="actions">
            ${LENGTHS.map(m => html`
              <button class="crono-btn crono-btn-secondary" @click=${() => this._act(actions.somethingCameUp, { minutes: m, title: this.busyTitle.trim() })}>${formatDuration(m / 60)}</button>
            `)}
          </div>
          <input class="crono-input" aria-label="What is it? (optional)" placeholder="What is it? (optional)" .value=${this.busyTitle} @input=${e => (this.busyTitle = e.target.value)} />
        </div>
      ` : ''}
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
      <div class="panel current">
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
    const inbox = appState.tasks.filter(t => t.status === 'active' && !t.duration_hours);
    return html`
      <section>
        <h3>Add something</h3>
        <form class="panel" @submit=${this._quickAdd}>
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
            <span class="muted">${this.quickMinutes ? '' : 'Not sure? It waits in the Inbox.'}</span>
          </div>
        </form>
      </section>
      ${inbox.length ? html`
        <section>
          <h3>Inbox (${inbox.length})</h3>
          <ul>
            ${inbox.slice(0, 5).map(t => html`
              <li>
                <span class="what">${t.title}</span>
                ${[15, 30, 60].map(m => html`
                  <button class="crono-btn crono-btn-secondary crono-btn-sm" aria-label="Plan ${t.title} for ${m} minutes"
                    @click=${() => appState.updateTask(t.id, { duration_hours: m / 60 })}>${formatDuration(m / 60)}</button>
                `)}
              </li>
            `)}
          </ul>
        </section>
      ` : ''}
    `;
  }

  render() {
    const view = describeNow(appState.schedule, { sessions: appState.sessions, events: appState.events }, new Date().toISOString());
    const question = view.question && this._task(view.question.task_id) ? view.question : null;
    const focus = this.justOne && view.light && !view.light.closed;

    if (focus) {
      return html`
        <div class="column">
          ${this._renderChange()}
          ${question ? this._renderQuestion(question) : this._renderCurrent(view)}
          <button class="fresh" @click=${() => (this.justOne = false)}>Show the whole day again</button>
        </div>
      `;
    }

    return html`
      <div class="column">
        ${this._renderChange()}
        ${question ? this._renderQuestion(question) : ''}
        ${view.morning ? this._renderMorning(view) : html`${this._renderCurrent(view)}${this._renderNext(view)}`}
        ${this._renderShortfalls()}
        ${this._renderLight(view)}
        ${this._renderDayButtons(view)}
        <button class="fresh" @click=${() => this._act(actions.startFresh)}>Start fresh from now</button>
        ${this._renderQuickAdd()}
        <a class="link" href="#/calendar">See the whole day</a>
      </div>
    `;
  }
}

customElements.define('crono-now-view', CronoNowView);
