import { LitElement, html, css } from 'lit';
import { live } from 'lit/directives/live.js';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState } from '../../state/app-state.js';
import { getTagDepth, getTagDescendants, validateTagHierarchy } from '../../utils/validators.js';
import { subtractTimeWindows } from '../../engine/tag-window-expander.js';
import { formatDuration } from '../../utils/date-utils.js';
import { customModes, NORMAL_MODE, NORMAL_MODE_ID, effectiveTagModes, getModeById } from '../../engine/modes.js';
import '../shared/color-picker.js';
import '../shared/date-picker.js';
import './tag-time-window-editor.js';

const DAYS_MAP = [
  { idx: 0, label: 'Mon' },
  { idx: 1, label: 'Tue' },
  { idx: 2, label: 'Wed' },
  { idx: 3, label: 'Thu' },
  { idx: 4, label: 'Fri' },
  { idx: 5, label: 'Sat' },
  { idx: 6, label: 'Sun' }
];

/**
 * <crono-tag-form> — Create and edit form for tags with hierarchy and auto-computed time budget.
 */
export class CronoTagForm extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        width: 100%;
        box-sizing: border-box;
      }
      form {
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
        width: 100%;
        box-sizing: border-box;
      }
      .form-group {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
        width: 100%;
        box-sizing: border-box;
        min-width: 0;
      }
      label {
        font-size: 12px;
        font-weight: 600;
        color: var(--text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .row {
        display: flex;
        gap: var(--space-md);
        flex-wrap: wrap;
        width: 100%;
        box-sizing: border-box;
      }
      .row > * {
        flex: 1 1 200px;
        min-width: 0;
      }
      .radio-group {
        display: flex;
        gap: var(--space-md);
        flex-wrap: wrap;
      }
      .radio-option {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: 13px;
        cursor: pointer;
      }
      .chip-group {
        display: flex;
        gap: var(--space-xs);
        flex-wrap: wrap;
      }
      .chip {
        padding: 4px 10px;
        border-radius: var(--radius-sm);
        background: var(--bg-surface);
        border: 1px solid var(--border);
        font-size: 12px;
        cursor: pointer;
        transition: background var(--transition-fast), border-color var(--transition-fast);
      }
      .chip.selected {
        background: var(--accent-muted);
        border-color: var(--accent);
        color: var(--text-primary);
        font-weight: 600;
      }
      .calculated-preview {
        font-size: 12px;
        color: var(--text-secondary);
        background: var(--bg-tertiary);
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-sm);
        border-left: 3px solid var(--accent);
      }
      .parent-info-badge {
        font-size: 12px;
        padding: var(--space-xs) var(--space-sm);
        background: var(--bg-surface);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        display: flex;
        align-items: center;
        gap: var(--space-xs);
      }
    `
  ];

  static properties = {
    tag: { type: Object },
    initialParentId: { type: String }
  };

  constructor() {
    super();
    this.tag = null;
    this.initialParentId = null;
    this._resetForm(null);
  }

  reset(tag = null, initialParentId = null) {
    this.tag = tag;
    this.initialParentId = initialParentId;
    if (tag && tag.id) {
      this._loadTag(tag);
    } else {
      this._resetForm(initialParentId);
    }
    this.requestUpdate();
  }

  _resetForm(initialParentId = null) {
    const parentTag = (initialParentId && (appState.tags || []).find(t => t.id === initialParentId)) || null;
    this.formData = {
      name: '',
      color: parentTag ? parentTag.color : '#3B82F6',
      parent_tag_id: initialParentId || null,
      subtag_allocation_mode: 'carve',
      deadline: '',
      start_date: '',
      needs_dedicated_timeslot: false,
      time_window_mode: 'none',
      time_windows: {},
      modes: null,
      auto_expand_config: {
        minimum_daily_hours: 1.0,
        assigned_days: [0, 1, 2, 3, 4]
      }
    };
  }

  _loadTag(tag) {
    this.formData = {
      name: tag.name || '',
      color: tag.color || '#3B82F6',
      parent_tag_id: tag.parent_tag_id || null,
      subtag_allocation_mode: tag.subtag_allocation_mode || 'carve',
      deadline: tag.deadline ? tag.deadline.split('T')[0] : '',
      start_date: tag.start_date ? tag.start_date.split('T')[0] : '',
      needs_dedicated_timeslot: tag.needs_dedicated_timeslot ?? false,
      time_window_mode: tag.time_window_mode || 'none',
      time_windows: tag.time_windows || {},
      modes: Array.isArray(tag.modes) && tag.modes.length > 0 ? [...tag.modes] : null,
      auto_expand_config: tag.auto_expand_config || {
        minimum_daily_hours: 1.0,
        assigned_days: [0, 1, 2, 3, 4]
      }
    };
  }

  willUpdate(changedProperties) {
    if (changedProperties.has('tag') || changedProperties.has('initialParentId')) {
      if (this.tag && this.tag.id) {
        this._loadTag(this.tag);
      } else {
        this._resetForm(this.initialParentId);
      }
    }
  }

  _toggleMode(modeId) {
    const current = Array.isArray(this.formData.modes) ? [...this.formData.modes] : [NORMAL_MODE_ID];
    const idx = current.indexOf(modeId);
    if (idx !== -1) {
      if (current.length === 1) return; // keep at least one mode when explicit
      current.splice(idx, 1);
    } else {
      current.push(modeId);
    }
    this.formData = { ...this.formData, modes: current };
    this.requestUpdate();
  }

  _renderModePicker() {
    const customs = customModes(appState.settings);
    if (customs.length === 0) return '';
    const assignable = [NORMAL_MODE, ...customs];
    const inheritedIds = this.formData.parent_tag_id
      ? effectiveTagModes(this.formData.parent_tag_id, appState.tags || [])
      : [NORMAL_MODE_ID];
    const inheritedNames = inheritedIds.map(id => getModeById(id, appState.settings).name).join(', ');
    const isInherited = !Array.isArray(this.formData.modes) || this.formData.modes.length === 0;

    return html`
      <div class="form-group">
        <label>Active in Modes</label>
        <div class="chip-group">
          <button
            type="button"
            class="chip ${isInherited ? 'selected' : ''}"
            @click=${() => { this.formData = { ...this.formData, modes: null }; this.requestUpdate(); }}
          >Inherit (${inheritedNames})</button>
          ${assignable.map(m => {
            const selected = !isInherited && this.formData.modes.includes(m.id);
            return html`
              <button
                type="button"
                class="chip ${selected ? 'selected' : ''}"
                @click=${() => this._toggleMode(m.id)}
              >${m.icon} ${m.name}</button>
            `;
          })}
        </div>
      </div>
    `;
  }

  _toggleAssignedDay(dayIdx) {
    const config = this.formData.auto_expand_config || { minimum_daily_hours: 1.0, assigned_days: [] };
    const currentDays = new Set(config.assigned_days || []);
    if (currentDays.has(dayIdx)) currentDays.delete(dayIdx);
    else currentDays.add(dayIdx);

    this.formData = {
      ...this.formData,
      auto_expand_config: {
        ...config,
        assigned_days: Array.from(currentDays)
      }
    };
    this.requestUpdate();
  }

  async _onSubmit(e) {
    e.preventDefault();

    const allTags = appState.tags || [];
    const tagTasks = appState.tasks.filter(t => Array.isArray(t.tag_ids) && t.tag_ids.includes(this.tag?.id) && t.status === 'active');
    const autoDuration = tagTasks.reduce((sum, t) => sum + (t.duration_hours || 0), 0);

    const payload = {
      ...this.formData,
      parent_tag_id: this.formData.parent_tag_id || null,
      subtag_allocation_mode: this.formData.parent_tag_id ? (this.formData.subtag_allocation_mode || 'carve') : null,
      duration_hours: autoDuration > 0 ? autoDuration : null,
      deadline: this.formData.deadline ? new Date(this.formData.deadline).toISOString() : null,
      start_date: this.formData.start_date ? new Date(this.formData.start_date).toISOString() : null
    };

    if (this.tag && this.tag.id) {
      payload.id = this.tag.id;
    }

    try {
      validateTagHierarchy(payload, allTags);
    } catch (err) {
      alert(err.message);
      return;
    }

    let savedTag = null;
    if (this.tag && this.tag.id) {
      savedTag = await appState.updateTag(this.tag.id, payload);
    } else {
      savedTag = await appState.createTag(payload);
    }

    this.dispatchEvent(new CustomEvent('crono-form-saved', { detail: { tag: savedTag }, bubbles: true, composed: true }));
    this.dispatchEvent(new CustomEvent('crono-tag-form:save', { detail: { tag: savedTag }, bubbles: true, composed: true }));
  }

  _getEligibleParentTags() {
    const allTags = appState.tags || [];
    const currentId = this.tag?.id;
    const descendantIds = currentId ? new Set(getTagDescendants(currentId, allTags).map(d => d.id)) : new Set();

    return allTags.filter(tg => {
      if (tg.archived && tg.id !== this.formData.parent_tag_id) return false;
      if (currentId && tg.id === currentId) return false;
      if (descendantIds.has(tg.id)) return false;
      // If tag depth is already 4, it cannot have children (depth would exceed 4)
      const depth = getTagDepth(tg.id, allTags);
      if (depth >= 4) return false;
      return true;
    });
  }
  _getEffectiveParentWindows(parentTag) {
    if (!parentTag || parentTag.time_window_mode !== 'manual') return null;
    const allTags = appState.tags || [];
    const currentId = this.tag?.id;
    // Sibling subtags under the same parent
    const siblings = allTags.filter(t => t.parent_tag_id === parentTag.id && t.id !== currentId && t.time_window_mode === 'manual');

    const dayNames = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    const effective = {};

    for (const day of dayNames) {
      const baseWins = parentTag.time_windows?.[day] || [];
      const siblingWins = siblings.flatMap(s => s.time_windows?.[day] || []);
      effective[day] = subtractTimeWindows(baseWins, siblingWins);
    }
    return effective;
  }

  render() {
    const allTags = appState.tags || [];
    const tagTasks = this.tag ? appState.tasks.filter(t => Array.isArray(t.tag_ids) && t.tag_ids.includes(this.tag.id) && t.status === 'active') : [];
    const autoDuration = tagTasks.reduce((sum, t) => sum + (t.duration_hours || 0), 0);

    const eligibleParents = this._getEligibleParentTags();
    const parentTag = this.formData.parent_tag_id ? allTags.find(t => t.id === this.formData.parent_tag_id) : null;
    const parentDepth = parentTag ? getTagDepth(parentTag.id, allTags) : 0;
    const effectiveParentWindows = this._getEffectiveParentWindows(parentTag);

    return html`
      <form @submit=${this._onSubmit}>
        <div class="form-group">
          <label>Tag Name *</label>
          <input
            type="text"
            class="crono-input"
            required
            .value=${live(this.formData.name)}
            @input=${(e) => (this.formData.name = e.target.value)}
            placeholder="e.g. Work, Deep Focus, Sub-Project A"
          />
        </div>

        <!-- Parent Tag Selector (Hierarchy Depth <= 4) -->
        <div class="form-group">
          <label>Parent Tag (Optional — Nested up to 4 levels)</label>
          <select
            class="crono-select"
            .value=${this.formData.parent_tag_id || ''}
            @change=${(e) => {
              const pId = e.target.value || null;
              const parent = pId ? allTags.find(t => t.id === pId) : null;
              this.formData = {
                ...this.formData,
                parent_tag_id: pId,
                color: parent && (!this.tag && (!this.formData.name || this.formData.color === '#3B82F6')) ? parent.color : this.formData.color
              };
              this.requestUpdate();
            }}
          >
            <option value="">(None — Top-Level Root Tag)</option>
            ${eligibleParents.map(p => {
              const depth = getTagDepth(p.id, allTags);
              const indent = '— '.repeat(depth - 1);
              return html`
                <option value=${p.id}>
                  ${indent}🏷 ${p.name} (Level ${depth}) ${p.time_window_mode !== 'none' ? '⏰' : ''}
                </option>
              `;
            })}
          </select>
          ${parentTag ? html`
            <div class="parent-info-badge">
              <span>🔗 Child of <strong>${parentTag.name}</strong> (Creates Level ${parentDepth + 1})</span>
              ${parentTag.time_window_mode !== 'none' ? html`
                <span> · ⏰ Parent Mode: <em>${parentTag.time_window_mode}</em></span>
              ` : ''}
            </div>
          ` : ''}
        </div>

        <div class="form-group">
          <label>Color</label>
          <crono-color-picker
            .value=${this.formData.color}
            @crono-color-change=${(e) => (this.formData.color = e.detail.value)}
          ></crono-color-picker>
        </div>

        <div class="row">
          <div class="form-group">
            <label>Start Date</label>
            <crono-date-picker
              .value=${this.formData.start_date || ''}
              @crono-date-change=${(e) => { this.formData = { ...this.formData, start_date: e.detail.value }; this.requestUpdate(); }}
            ></crono-date-picker>
          </div>

          <div class="form-group">
            <label>Deadline</label>
            <crono-date-picker
              .value=${this.formData.deadline || ''}
              @crono-date-change=${(e) => { this.formData = { ...this.formData, deadline: e.detail.value }; this.requestUpdate(); }}
            ></crono-date-picker>
          </div>
        </div>

        <!-- Automatic Tag Time Budget -->
        <div class="form-group">
          <label>Time Budget (Auto-computed from Tasks)</label>
          <div class="calculated-preview">
            📊 <strong>${formatDuration(autoDuration)}</strong> total from <strong>${tagTasks.length}</strong> active task${tagTasks.length === 1 ? '' : 's'}
          </div>
        </div>

        <div class="form-group">
          <label>Time Window Mode</label>
          <div class="radio-group">
            <label class="radio-option">
              <input
                type="radio"
                name="time_window_mode"
                value="none"
                .checked=${this.formData.time_window_mode === 'none'}
                @change=${() => {
                  this.formData = { ...this.formData, time_window_mode: 'none' };
                  this.requestUpdate();
                }}
              /> None (Label Only)
            </label>
            <label class="radio-option" style="${parentTag && parentTag.time_window_mode === 'auto' ? 'opacity: 0.5; cursor: not-allowed;' : ''}">
              <input
                type="radio"
                name="time_window_mode"
                value="manual"
                .disabled=${Boolean(parentTag && parentTag.time_window_mode === 'auto')}
                .checked=${this.formData.time_window_mode === 'manual'}
                @change=${() => {
                  this.formData = { ...this.formData, time_window_mode: 'manual' };
                  this.requestUpdate();
                }}
              /> Manual Windows
              ${parentTag && parentTag.time_window_mode === 'auto' ? html`<span style="font-size: 10px; color: var(--text-muted);">(Parent is Auto)</span>` : ''}
            </label>
            <label class="radio-option">
              <input
                type="radio"
                name="time_window_mode"
                value="auto"
                .checked=${this.formData.time_window_mode === 'auto'}
                @change=${() => {
                  this.formData = { ...this.formData, time_window_mode: 'auto' };
                  this.requestUpdate();
                }}
              /> Auto-Expanding
            </label>
          </div>
        </div>

        ${this.formData.time_window_mode === 'manual'
          ? html`
              <div class="form-group">
                <label>Manual Time Windows</label>
                ${parentTag && parentTag.time_window_mode === 'manual' ? html`
                  <div class="calculated-preview" style="margin-bottom: var(--space-xs);">
                    ℹ️ Windows are bounded inside parent (<strong>${parentTag.name}</strong>) unreserved hours.
                  </div>
                ` : ''}
                <crono-tag-time-window-editor
                  .timeWindows=${this.formData.time_windows}
                  .parentWindows=${effectiveParentWindows}
                  @crono-windows-change=${e => this.formData.time_windows = e.detail.timeWindows}
                ></crono-tag-time-window-editor>
              </div>
            `
          : ''}

        ${this.formData.time_window_mode === 'auto'
          ? (() => {
              const dayNamesList = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
              let allowedDayIndices = new Set([0, 1, 2, 3, 4, 5, 6]);
              if (parentTag) {
                if (parentTag.time_window_mode === 'auto') {
                  allowedDayIndices = new Set(parentTag.auto_expand_config?.assigned_days || []);
                } else if (parentTag.time_window_mode === 'manual') {
                  allowedDayIndices = new Set(
                    [0, 1, 2, 3, 4, 5, 6].filter(idx => (effectiveParentWindows?.[dayNamesList[idx]] || []).length > 0)
                  );
                }
              }

              return html`
                ${parentTag ? html`
                  <div class="form-group">
                    <label>Subtag Allocation Mode</label>
                    <div class="radio-group">
                      <label class="radio-option">
                        <input
                          type="radio"
                          name="subtag_allocation_mode"
                          value="carve"
                          .checked=${(this.formData.subtag_allocation_mode || 'carve') === 'carve'}
                          @change=${() => {
                            this.formData = { ...this.formData, subtag_allocation_mode: 'carve' };
                            this.requestUpdate();
                          }}
                        />
                        <span>✂️ Carve from parent tag (slices into parent window)</span>
                      </label>
                      <label class="radio-option">
                        <input
                          type="radio"
                          name="subtag_allocation_mode"
                          value="extend"
                          .checked=${this.formData.subtag_allocation_mode === 'extend'}
                          @change=${() => {
                            this.formData = { ...this.formData, subtag_allocation_mode: 'extend' };
                            this.requestUpdate();
                          }}
                        />
                        <span>➕ Extend parent tag (adds to parent window and carves inside it)</span>
                      </label>
                    </div>
                  </div>
                ` : ''}

                <div class="form-group">
                  <label>Minimum Daily Allocation (Hours)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    class="crono-input"
                    .value=${live(String(this.formData.auto_expand_config?.minimum_daily_hours ?? 1.0))}
                    @input=${e => {
                      if (e.target.value !== '') {
                        this.formData.auto_expand_config.minimum_daily_hours = Math.max(0, Number(e.target.value));
                      }
                    }}
                  />
                </div>

                <div class="form-group">
                  <label>Active Days</label>
                  ${parentTag && parentTag.time_window_mode !== 'none' ? html`
                    <div class="calculated-preview" style="margin-bottom: var(--space-xs);">
                      ℹ️ Days are restricted to parent (<strong>${parentTag.name}</strong>) active days.
                    </div>
                  ` : ''}
                  <div class="chip-group">
                    ${DAYS_MAP.map(d => {
                      const isAllowed = allowedDayIndices.has(d.idx);
                      const isSelected = (this.formData.auto_expand_config?.assigned_days || []).includes(d.idx);
                      return isAllowed ? html`
                        <button
                          type="button"
                          class="chip ${isSelected ? 'selected' : ''}"
                          @click=${() => this._toggleAssignedDay(d.idx)}
                        >${d.label}</button>
                      ` : html`
                        <button
                          type="button"
                          class="chip"
                          disabled
                          style="opacity: 0.45; cursor: not-allowed; text-decoration: line-through;"
                          title="Not allowed in parent tag"
                        >${d.label}</button>
                      `;
                    })}
                  </div>
                </div>
              `;
            })()
          : ''}

        ${this._renderModePicker()}

        <button type="submit" class="crono-btn crono-btn-primary">Save Tag</button>
      </form>
    `;
  }
}

customElements.define('crono-tag-form', CronoTagForm);

