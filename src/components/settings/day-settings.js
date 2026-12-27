import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState, AppStateController } from '../../state/app-state.js';
import { generateULID } from '../../utils/ulid.js';
import '../shared/time-picker-24h.js';

const DAY_LETTERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * <crono-day-settings> — Meals and the daily break allowance. The two are
 * separate pools: using one never consumes the other.
 */
export class CronoDaySettings extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host { display: flex; flex-direction: column; gap: var(--space-md); }
      h3 { margin: 0; font-size: 15px; }
      .meal { display: flex; flex-direction: column; gap: var(--space-sm); padding: var(--space-md); border: 1px solid var(--border); border-radius: var(--radius-md); }
      .row { display: flex; gap: var(--space-sm); align-items: flex-end; flex-wrap: wrap; }
      label { display: flex; flex-direction: column; gap: var(--space-xs); font-size: 12px; color: var(--text-secondary); }
      .name { flex: 1 1 140px; }
      .icon { width: 64px; }
      .num { width: 90px; }
      .day[aria-pressed='true'] { background: var(--accent-muted); border-color: var(--accent); }
    `
  ];

  constructor() {
    super();
    this.appStateCtrl = new AppStateController(this);
  }

  _save(meal, changes) {
    const next = { ...meal, ...changes };
    if (changes.preferred_time && next.latest_time && next.preferred_time > next.latest_time) {
      next.latest_time = next.preferred_time;
    } else if (changes.latest_time && next.preferred_time && next.latest_time < next.preferred_time) {
      next.latest_time = next.preferred_time;
    }
    return appState.saveMealSlot(next);
  }

  _addMeal() {
    return appState.saveMealSlot({
      id: generateULID(), name: 'Meal', icon: '🍽️', duration_minutes: 30,
      preferred_time: '12:00', latest_time: '14:00', days: [0, 1, 2, 3, 4, 5, 6]
    });
  }

  _savePool(changes) {
    return appState.updateSettings({ break_pool: { ...appState.settings.break_pool, ...changes } });
  }

  _renderDays(days, onChange) {
    return html`
      <div class="row" role="group" aria-label="Days">
        ${DAY_LETTERS.map((label, i) => html`
          <button class="crono-btn crono-btn-secondary crono-btn-sm day" aria-pressed=${days.includes(i)}
            @click=${() => onChange(days.includes(i) ? days.filter(d => d !== i) : [...days, i].sort())}>${label}</button>
        `)}
      </div>
    `;
  }

  _renderNumber(label, value, min, onChange) {
    return html`
      <label class="num">${label}
        <input type="number" class="crono-input" min=${min} step="5" .value=${String(value)}
          @change=${e => onChange(Math.max(min, Number(e.target.value) || 0))} />
      </label>
    `;
  }

  render() {
    const meals = [...appState.mealSlots].sort((a, b) => a.preferred_time.localeCompare(b.preferred_time));
    const pool = appState.settings.break_pool || { minutes_per_day: 0, typical_minutes: 15, days: [] };
    return html`
      <h3>Meals</h3>
      ${meals.map(meal => html`
        <div class="meal">
          <div class="row">
            <label class="icon">Icon
              <input class="crono-input" maxlength="4" .value=${meal.icon || ''} @change=${e => this._save(meal, { icon: e.target.value })} />
            </label>
            <label class="name">Name
              <input class="crono-input" .value=${meal.name} @change=${e => this._save(meal, { name: e.target.value.trim() || meal.name })} />
            </label>
            ${this._renderNumber('Minutes', meal.duration_minutes, 5, v => this._save(meal, { duration_minutes: v }))}
          </div>
          <div class="row">
            <label>Usually at
              <crono-time-picker-24h .value=${meal.preferred_time}
                @crono-time-change=${e => e.detail.value !== meal.preferred_time && this._save(meal, { preferred_time: e.detail.value })}></crono-time-picker-24h>
            </label>
            <label>No later than
              <crono-time-picker-24h .value=${meal.latest_time}
                @crono-time-change=${e => e.detail.value !== meal.latest_time && this._save(meal, { latest_time: e.detail.value })}></crono-time-picker-24h>
            </label>
            <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => appState.deleteMealSlot(meal.id)}>Remove</button>
          </div>
          ${this._renderDays(meal.days || [], days => this._save(meal, { days }))}
        </div>
      `)}
      <button class="crono-btn crono-btn-secondary" @click=${this._addMeal}>Add a meal</button>

      <h3>Breaks</h3>
      <div class="row">
        ${this._renderNumber('Minutes per day', pool.minutes_per_day, 0, v => this._savePool({ minutes_per_day: v }))}
        ${this._renderNumber('Each break', pool.typical_minutes, 5, v => this._savePool({ typical_minutes: v }))}
      </div>
      ${this._renderDays(pool.days || [], days => this._savePool({ days }))}
    `;
  }
}

customElements.define('crono-day-settings', CronoDaySettings);
