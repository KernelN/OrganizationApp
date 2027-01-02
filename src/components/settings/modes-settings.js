import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState, AppStateController } from '../../state/app-state.js';
import {
  allModes,
  customModes,
  todayModeInfo,
  scheduleRangeOf,
  getModeById,
  NORMAL_MODE_ID,
  PAUSED_MODE_ID
} from '../../engine/modes.js';
import * as actions from '../../state/live-actions.js';
import { formatDateISO } from '../../utils/date-utils.js';
import { generateULID } from '../../utils/ulid.js';
import '../shared/date-picker.js';
import '../shared/color-picker.js';
import '../shared/time-range-input.js';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/**
 * <crono-modes-settings> — Manage active mode, custom modes (e.g. Vacation),
 * and scheduled Paused Days / Mode date ranges.
 */
export class CronoModesSettings extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host { display: flex; flex-direction: column; gap: var(--space-lg); }
      h4, p { margin: 0; }
      h4 { font-size: 14px; font-weight: 600; color: var(--text-primary); }
      .muted { font-size: 12px; color: var(--text-secondary); }
      .block {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        padding: var(--space-md);
        background: var(--bg-surface);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
      }
      .row { display: flex; gap: var(--space-sm); align-items: flex-end; flex-wrap: wrap; }
      .chips { display: flex; gap: var(--space-xs); flex-wrap: wrap; }
      .chip {
        padding: 6px 12px;
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        color: var(--text-primary);
        font-size: 13px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .chip[aria-pressed='true'] {
        background: var(--accent-muted);
        border-color: var(--accent);
        font-weight: 600;
      }
      label.field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 11px;
        font-weight: 600;
        color: var(--text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .field-grow { flex: 1 1 150px; min-width: 0; }
      .field-icon { width: 68px; }
      .toggle-row { display: flex; align-items: center; gap: var(--space-md); flex-wrap: wrap; font-size: 13px; }
      .toggle-row label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
      .item-list { display: flex; flex-direction: column; gap: var(--space-xs); }
      .item-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-sm);
        padding: var(--space-xs) var(--space-sm);
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        flex-wrap: wrap;
      }
      .item-main { display: flex; align-items: center; gap: var(--space-sm); flex-wrap: wrap; font-size: 13px; }
      .dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
      .day-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-sm);
        padding: 4px 0;
        border-bottom: 1px dashed var(--border);
        flex-wrap: wrap;
      }
      .day-name { text-transform: capitalize; font-size: 12px; width: 90px; }
    `
  ];

  static properties = {
    switchUntil: { state: true },
    schedModeId: { state: true },
    schedStart: { state: true },
    schedEnd: { state: true },
    schedLabel: { state: true },
    editingMode: { state: true }
  };

  constructor() {
    super();
    this.appStateCtrl = new AppStateController(this);
    const today = formatDateISO(new Date());
    this.switchUntil = '';
    this.schedModeId = PAUSED_MODE_ID;
    this.schedStart = today;
    this.schedEnd = today;
    this.schedLabel = '';
    this.editingMode = null;
  }

  _activateMode(modeId) {
    const until = modeId === NORMAL_MODE_ID ? null : (this.switchUntil || null);
    appState.perform(actions.activateMode(appState.liveState(), { mode_id: modeId, until_date: until }, new Date().toISOString()));
  }

  _addSchedule() {
    if (!this.schedStart) return;
    const end = this.schedEnd && this.schedEnd >= this.schedStart ? this.schedEnd : this.schedStart;
    appState.perform(actions.scheduleModeRange(appState.liveState(), {
      mode_id: this.schedModeId || PAUSED_MODE_ID,
      start_date: this.schedStart,
      end_date: end,
      title: this.schedLabel
    }, new Date().toISOString()));
    this.schedLabel = '';
  }

  _deleteSchedule(eventId) {
    appState.perform(actions.deleteModeSchedule(appState.liveState(), eventId, new Date().toISOString()));
  }

  _startNewMode() {
    this.editingMode = {
      id: '',
      name: '',
      icon: '🌴',
      color: '#F59E0B',
      silence_meals: false,
      silence_breaks: false,
      use_custom_hours: false,
      work_windows: structuredClone(appState.settings.work_windows || {})
    };
  }

  _startEditMode(mode) {
    this.editingMode = {
      id: mode.id,
      name: mode.name || '',
      icon: mode.icon || '✨',
      color: mode.color || '#F59E0B',
      silence_meals: Boolean(mode.silence_meals),
      silence_breaks: Boolean(mode.silence_breaks),
      use_custom_hours: Boolean(mode.work_windows),
      work_windows: structuredClone(mode.work_windows || appState.settings.work_windows || {})
    };
  }

  async _saveMode() {
    const m = this.editingMode;
    if (!m || !m.name.trim()) return;
    const record = {
      id: m.id || generateULID(),
      name: m.name.trim(),
      icon: (m.icon || '').trim() || '✨',
      color: m.color || '#F59E0B',
      silence_meals: Boolean(m.silence_meals),
      silence_breaks: Boolean(m.silence_breaks),
      work_windows: m.use_custom_hours ? m.work_windows : null
    };
    const existing = customModes(appState.settings);
    const next = m.id
      ? existing.map(item => (item.id === m.id ? record : item))
      : [...existing, record];
    await appState.updateSettings({ modes: next });
    this.editingMode = null;
  }

  async _deleteMode(modeId) {
    const next = customModes(appState.settings).filter(m => m.id !== modeId);
    const updates = { modes: next };
    if (appState.settings.active_mode?.mode_id === modeId) {
      updates.active_mode = null;
    }
    await appState.updateSettings(updates);
    if (this.schedModeId === modeId) this.schedModeId = PAUSED_MODE_ID;
    if (this.editingMode?.id === modeId) this.editingMode = null;
  }

  _toggleModeDay(day, enabled) {
    if (!this.editingMode) return;
    const ww = { ...this.editingMode.work_windows };
    ww[day] = enabled ? [{ start: '09:00', end: '17:00' }] : [];
    this.editingMode = { ...this.editingMode, work_windows: ww };
  }

  _updateModeDayRange(day, range) {
    if (!this.editingMode) return;
    const ww = { ...this.editingMode.work_windows };
    ww[day] = [range];
    this.editingMode = { ...this.editingMode, work_windows: ww };
  }

  render() {
    const nowIso = new Date().toISOString();
    const today = formatDateISO(nowIso);
    const modes = allModes(appState.settings);
    const customs = customModes(appState.settings);
    const current = todayModeInfo(appState.settings, appState.events, nowIso);
    const manual = appState.settings.active_mode;

    const scheduled = (appState.events || [])
      .filter(e => e.type === 'mode_schedule')
      .map(e => ({ event: e, range: scheduleRangeOf(e), mode: getModeById(e.mode_id, appState.settings) }))
      .filter(x => x.range && x.range.end >= today)
      .sort((a, b) => a.range.start.localeCompare(b.range.start));

    return html`
      <!-- 1. Active Mode right now -->
      <div class="block">
        <h4>Active Mode Right Now</h4>
        <p class="muted">
          Currently: <strong>${current.mode.icon} ${current.label}</strong>
          ${current.source === 'manual' && manual?.until_date ? html` (returns to Normal on ${manual.until_date})` : ''}
          ${current.source === 'schedule' ? html` (scheduled through ${current.until_date})` : ''}
        </p>
        <div class="chips">
          ${modes.map(m => html`
            <button type="button" class="chip" aria-pressed=${current.mode.id === m.id}
              @click=${() => this._activateMode(m.id)}>
              <span>${m.icon}</span>
              <span>${m.name}</span>
            </button>
          `)}
        </div>
        <div class="row">
          <label class="field">Return to Normal on (optional)
            <crono-date-picker
              .value=${this.switchUntil || manual?.until_date || ''}
              @crono-date-change=${e => { this.switchUntil = e.detail.value; }}
            ></crono-date-picker>
          </label>
          ${manual ? html`
            <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm"
              @click=${() => this._activateMode(NORMAL_MODE_ID)}>Back to Normal</button>
          ` : ''}
        </div>
      </div>

      <!-- 2. Paused Days & Scheduled Mode Ranges -->
      <div class="block">
        <h4>Paused Days &amp; Scheduled Modes</h4>
        <p class="muted">Plan holidays, birthdays, or upcoming mode ranges in advance so deadlines adjust automatically.</p>
        <div class="row">
          <label class="field">Mode
            <select class="crono-select" .value=${this.schedModeId} @change=${e => (this.schedModeId = e.target.value)}>
              ${modes.filter(m => m.id !== NORMAL_MODE_ID).map(m => html`
                <option value=${m.id}>${m.icon} ${m.name}</option>
              `)}
            </select>
          </label>
          <label class="field">From
            <crono-date-picker
              .value=${this.schedStart}
              @crono-date-change=${e => {
                this.schedStart = e.detail.value;
                if (!this.schedEnd || this.schedEnd < this.schedStart) this.schedEnd = this.schedStart;
              }}
            ></crono-date-picker>
          </label>
          <label class="field">To
            <crono-date-picker
              .value=${this.schedEnd}
              @crono-date-change=${e => { this.schedEnd = e.detail.value; }}
            ></crono-date-picker>
          </label>
          <label class="field field-grow">Label (optional)
            <input class="crono-input" placeholder="e.g. Christmas, Vacation..." .value=${this.schedLabel}
              @input=${e => (this.schedLabel = e.target.value)} />
          </label>
          <button type="button" class="crono-btn crono-btn-primary crono-btn-sm" @click=${this._addSchedule}>Schedule</button>
        </div>

        ${scheduled.length > 0 ? html`
          <div class="item-list">
            ${scheduled.map(({ event, range, mode }) => html`
              <div class="item-row">
                <div class="item-main">
                  <span class="dot" style="background:${mode.color}"></span>
                  <span><strong>${mode.icon} ${event.title || mode.name}</strong></span>
                  <span class="muted">${range.start === range.end ? range.start : `${range.start} → ${range.end}`}</span>
                </div>
                <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm"
                  @click=${() => this._deleteSchedule(event.id)}>Remove</button>
              </div>
            `)}
          </div>
        ` : html`<p class="muted">No upcoming paused days or scheduled modes.</p>`}
      </div>

      <!-- 3. Custom Modes (e.g. Vacation) -->
      <div class="block">
        <div class="row" style="justify-content: space-between; align-items: center;">
          <div>
            <h4>Custom Modes</h4>
            <p class="muted">Create groups like Vacation, then assign tags or individual tasks to them.</p>
          </div>
          ${!this.editingMode ? html`
            <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm" @click=${this._startNewMode}>+ New Mode</button>
          ` : ''}
        </div>

        ${customs.length > 0 ? html`
          <div class="item-list">
            ${customs.map(m => html`
              <div class="item-row">
                <div class="item-main">
                  <span class="dot" style="background:${m.color}"></span>
                  <span><strong>${m.icon} ${m.name}</strong></span>
                  <span class="muted">
                    ${m.work_windows ? 'Custom hours' : 'Normal hours'}
                    ${m.silence_meals ? ' · No meals' : ''}
                    ${m.silence_breaks ? ' · No breaks' : ''}
                  </span>
                </div>
                <div class="row">
                  <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => this._startEditMode(m)}>Edit</button>
                  <button type="button" class="crono-btn crono-btn-danger crono-btn-sm" @click=${() => this._deleteMode(m.id)}>Delete</button>
                </div>
              </div>
            `)}
          </div>
        ` : html`<p class="muted">Only Normal and Full Pause exist so far. Create a mode like "Vacation" to group tasks for it.</p>`}

        ${this.editingMode ? html`
          <div class="block" style="background: var(--bg-secondary);">
            <h4>${this.editingMode.id ? 'Edit Mode' : 'New Custom Mode'}</h4>
            <div class="row">
              <label class="field field-icon">Icon
                <input class="crono-input" maxlength="4" .value=${this.editingMode.icon}
                  @input=${e => (this.editingMode = { ...this.editingMode, icon: e.target.value })} />
              </label>
              <label class="field field-grow">Name
                <input class="crono-input" placeholder="e.g. Vacation" .value=${this.editingMode.name}
                  @input=${e => (this.editingMode = { ...this.editingMode, name: e.target.value })} />
              </label>
            </div>
            <label class="field">Color
              <crono-color-picker .value=${this.editingMode.color}
                @crono-color-change=${e => (this.editingMode = { ...this.editingMode, color: e.detail.value })}></crono-color-picker>
            </label>
            <div class="toggle-row">
              <label>
                <input type="checkbox" .checked=${this.editingMode.silence_meals}
                  @change=${e => (this.editingMode = { ...this.editingMode, silence_meals: e.target.checked })} />
                Silence meals
              </label>
              <label>
                <input type="checkbox" .checked=${this.editingMode.silence_breaks}
                  @change=${e => (this.editingMode = { ...this.editingMode, silence_breaks: e.target.checked })} />
                Silence breaks
              </label>
              <label>
                <input type="checkbox" .checked=${this.editingMode.use_custom_hours}
                  @change=${e => (this.editingMode = { ...this.editingMode, use_custom_hours: e.target.checked })} />
                Override work hours
              </label>
            </div>
            ${this.editingMode.use_custom_hours ? html`
              <div>
                ${DAYS.map(day => {
                  const wins = this.editingMode.work_windows?.[day] || [];
                  const enabled = wins.length > 0;
                  const first = wins[0] || { start: '09:00', end: '17:00' };
                  return html`
                    <div class="day-row">
                      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                        <input type="checkbox" .checked=${enabled} @change=${e => this._toggleModeDay(day, e.target.checked)} />
                        <span class="day-name">${day}</span>
                      </label>
                      ${enabled ? html`
                        <crono-time-range-input .start=${first.start} .end=${first.end}
                          @crono-time-range-change=${e => this._updateModeDayRange(day, e.detail)}></crono-time-range-input>
                      ` : html`<span class="muted">Off</span>`}
                    </div>
                  `;
                })}
              </div>
            ` : ''}
            <div class="row" style="justify-content: flex-end;">
              <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => (this.editingMode = null)}>Cancel</button>
              <button type="button" class="crono-btn crono-btn-primary crono-btn-sm" ?disabled=${!this.editingMode.name.trim()} @click=${this._saveMode}>Save Mode</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }
}

customElements.define('crono-modes-settings', CronoModesSettings);
