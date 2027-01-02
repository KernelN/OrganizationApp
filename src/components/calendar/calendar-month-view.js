import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { formatDateISO, parseISOToLocalDate } from '../../utils/date-utils.js';
import { hexToRgba } from '../../utils/color-utils.js';
import { mergeContiguousBlocks } from '../../utils/block-utils.js';
import { modeForDate, NORMAL_MODE_ID, PAUSED_MODE_ID } from '../../engine/modes.js';

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * <crono-calendar-month-view> — Month view with nested tag window containers and merged task blocks.
 */
export class CronoCalendarMonthView extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        height: 100%;
        overflow-y: auto;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        box-sizing: border-box;
      }
      .month-grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(85px, 1fr));
        grid-auto-rows: minmax(55px, 1fr);
        min-height: 100%;
        min-width: calc(7 * 85px);
        gap: 1px;
        background: var(--border);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        overflow: hidden;
        box-sizing: border-box;
      }
      .header-cell {
        background: var(--bg-tertiary);
        padding: var(--space-xs);
        text-align: center;
        font-weight: 600;
        font-size: 12px;
      }
      .day-cell {
        background: var(--bg-secondary);
        min-height: 55px;
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        cursor: pointer;
        overflow: hidden;
      }
      .day-cell:hover {
        background: var(--bg-tertiary);
      }
      .day-cell.other-month {
        opacity: 0.4;
      }
      .day-cell.is-today {
        background: hsla(var(--accent-h), var(--accent-s), var(--accent-l), 0.06);
        box-shadow: inset 0 0 0 2px var(--accent);
      }
      .day-cell.is-paused {
        background-image: repeating-linear-gradient(
          -45deg,
          rgba(148, 163, 184, 0.08),
          rgba(148, 163, 184, 0.08) 4px,
          transparent 4px,
          transparent 8px
        );
      }
      .day-num-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 2px;
      }
      .day-header-actions {
        display: flex;
        align-items: center;
        gap: 3px;
      }
      .pause-day-btn {
        border: none;
        background: transparent;
        color: var(--text-secondary);
        font-size: 10px;
        line-height: 1;
        padding: 1px 3px;
        border-radius: 3px;
        cursor: pointer;
        opacity: 0.45;
      }
      .day-cell:hover .pause-day-btn,
      .day-cell.is-paused .pause-day-btn {
        opacity: 1;
      }
      .pause-day-btn:hover {
        background: var(--bg-surface);
        color: var(--text-primary);
      }
      .mode-chip {
        font-size: 9px;
        font-weight: 600;
        padding: 1px 4px;
        border-radius: 3px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .day-num {
        font-size: 11px;
        font-weight: 600;
        color: var(--text-secondary);
      }
      .today-chip {
        font-size: 8px;
        font-weight: 700;
        background: var(--accent);
        color: #ffffff;
        padding: 1px 3px;
        border-radius: 3px;
        text-transform: uppercase;
      }
      .month-tag-box {
        border-radius: var(--radius-sm);
        border: 1px dashed var(--border);
        padding: 2px 3px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        box-sizing: border-box;
      }
      .month-tag-title {
        font-size: 9px;
        font-weight: 700;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .month-nested-task {
        font-size: 9px;
        font-weight: 500;
        padding: 1px 3px;
        border-radius: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        display: flex;
        align-items: center;
        gap: 3px;
      }
      .task-color-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .month-untagged-box {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin-top: 2px;
      }
    `
  ];

  static properties = {
    selectedDate: { type: String },
    blocks: { type: Array },
    tasks: { type: Array },
    tags: { type: Array },
    tagWindowsComputed: { type: Array },
    settings: { type: Object },
    events: { type: Array }
  };

  constructor() {
    super();
    this.selectedDate = formatDateISO(new Date());
    this.blocks = [];
    this.tasks = [];
    this.tags = [];
    this.tagWindowsComputed = [];
    this.settings = {};
    this.events = [];
  }

  firstUpdated() {
    this._scrollToCurrentDay(false);
  }

  updated(changedProperties) {
    if (changedProperties.has('selectedDate')) {
      this._scrollToCurrentDay(true);
    }
  }

  _scrollToCurrentDay(smooth = true) {
    requestAnimationFrame(() => {
      const todayStr = formatDateISO(new Date());
      const isCurrentMonthViewing = this.selectedDate.substring(0, 7) === todayStr.substring(0, 7);

      const targetCell = isCurrentMonthViewing
        ? (this.renderRoot.querySelector('.day-cell.is-today') || this.renderRoot.querySelector(`.day-cell[data-date="${this.selectedDate}"]`))
        : this.renderRoot.querySelector(`.day-cell[data-date="${this.selectedDate}"]`);

      if (targetCell && this.scrollWidth > this.clientWidth) {
        const targetLeft = targetCell.offsetLeft;
        const targetWidth = targetCell.offsetWidth;
        const containerWidth = this.clientWidth;
        const scrollPos = targetLeft - (containerWidth / 2) + (targetWidth / 2);
        this.scrollTo({
          left: Math.max(0, scrollPos),
          behavior: smooth ? 'smooth' : 'auto'
        });
      }
    });
  }

  getMonthDays() {
    const curr = parseISOToLocalDate(this.selectedDate);
    const year = curr.getFullYear();
    const month = curr.getMonth();

    const firstDayOfMonth = new Date(year, month, 1);
    const jsDay = firstDayOfMonth.getDay();
    const startOffset = (jsDay + 6) % 7; // Mon = 0 ... Sun = 6

    const lastDayOfMonth = new Date(year, month + 1, 0);
    const totalDaysInMonth = lastDayOfMonth.getDate();
    const numWeeks = Math.ceil((startOffset + totalDaysInMonth) / 7);
    const totalDays = numWeeks * 7;

    const startDate = new Date(firstDayOfMonth);
    startDate.setDate(startDate.getDate() - startOffset);

    const days = [];
    for (let i = 0; i < totalDays; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      days.push({
        dateStr: formatDateISO(d),
        dayNum: d.getDate(),
        isCurrentMonth: d.getMonth() === month
      });
    }
    return days;
  }

  render() {
    const monthDays = this.getMonthDays();
    const nowIso = new Date().toISOString();
    const todayStr = formatDateISO(nowIso);

    return html`
      <div class="month-grid">
        ${DAY_LABELS.map(l => html`<div class="header-cell">${l}</div>`)}
        ${monthDays.map(d => {
          const isToday = d.dateStr === todayStr;
          const modeInfo = modeForDate(d.dateStr, this.settings || {}, this.events || [], nowIso);
          const isPaused = modeInfo.mode.id === PAUSED_MODE_ID;
          const isCustomMode = modeInfo.mode.id !== NORMAL_MODE_ID && !isPaused;
          const customBg = isCustomMode ? `background: ${hexToRgba(modeInfo.mode.color || '#F59E0B', 0.10)};` : '';
          const rawDayBlocks = this.blocks.filter(b => {
            if (!b.start) return false;
            return formatDateISO(new Date(b.start)) === d.dateStr;
          });
          const dayBlocks = mergeContiguousBlocks(rawDayBlocks);
          const dayTagWindows = (this.tagWindowsComputed || []).filter(tw => tw.date === d.dateStr);

          const renderedBlockIds = new Set();

          return html`
            <div
              class="day-cell ${d.isCurrentMonth ? '' : 'other-month'} ${isToday ? 'is-today' : ''} ${isPaused ? 'is-paused' : ''}"
              style="${customBg}"
              data-date="${d.dateStr}"
              @click=${() => this.dispatchEvent(new CustomEvent('crono-date-select', { detail: { date: d.dateStr }, bubbles: true, composed: true }))}
            >
              <div class="day-num-header">
                <span class="day-num">${d.dayNum}</span>
                <div class="day-header-actions">
                  ${isToday ? html`<span class="today-chip">Today</span>` : ''}
                  <button
                    type="button"
                    class="pause-day-btn"
                    title="${isPaused ? 'Resume day' : 'Pause day'}"
                    aria-label="${isPaused ? 'Resume' : 'Pause'} ${d.dateStr}"
                    @click=${(e) => {
                      e.stopPropagation();
                      this.dispatchEvent(new CustomEvent('crono-day-pause-toggle', { detail: { date: d.dateStr }, bubbles: true, composed: true }));
                    }}
                  >${isPaused ? '▶' : '⏸'}</button>
                </div>
              </div>
              ${isPaused || isCustomMode ? html`
                <div class="mode-chip" style="background:${hexToRgba(modeInfo.mode.color || '#64748B', 0.22)};color:${isPaused ? 'var(--text-secondary)' : modeInfo.mode.color};">
                  ${modeInfo.mode.icon} ${modeInfo.label}
                </div>
              ` : ''}

              <!-- Render Tag Windows with Nested Tasks -->
              ${dayTagWindows.map(tw => {
                const tag = this.tags.find(t => t.id === tw.tag_id) || { id: tw.tag_id, name: 'Tag', color: '#3B82F6' };
                const bgRgba = hexToRgba(tag.color, 0.15);

                const tagBlocks = dayBlocks.filter(b => {
                  if (b.tag_id === tag.id) return true;
                  const task = this.tasks.find(t => t.id === b.task_id);
                  return task && Array.isArray(task.tag_ids) && task.tag_ids.includes(tag.id);
                });

                tagBlocks.forEach(b => renderedBlockIds.add(b.id));

                return html`
                  <div
                    class="month-tag-box"
                    style="background: ${bgRgba}; border-color: ${tag.color};"
                  >
                    <div class="month-tag-title" style="color: ${tag.color};">
                      🏷️ ${tag.name}
                    </div>
                    ${tagBlocks.map(b => {
                      const task = this.tasks.find(t => t.id === b.task_id) || { title: b.title || 'Task', color: tag.color };
                      const color = task.color || tag.color;
                      return html`
                        <div class="month-nested-task" style="background: rgba(255, 255, 255, 0.05);">
                          <span class="task-color-dot" style="background-color: ${color}"></span>
                          <span>${task.title}</span>
                        </div>
                      `;
                    })}
                  </div>
                `;
              })}

              <!-- Render Untagged Tasks -->
              ${(() => {
                const untaggedBlocks = dayBlocks.filter(b => !renderedBlockIds.has(b.id) && b.kind !== 'meal' && b.kind !== 'break');
                if (untaggedBlocks.length === 0) return '';
                return html`
                  <div class="month-untagged-box">
                    ${untaggedBlocks.map(b => {
                      const task = this.tasks.find(t => t.id === b.task_id) || { title: b.title || 'Task', color: '#6366F1' };
                      const color = task.color || '#6366F1';
                      const taskBg = hexToRgba(color, 0.15);
                      return html`
                        <div class="month-nested-task" style="background: ${taskBg}; color: var(--text-primary);">
                          <span class="task-color-dot" style="background-color: ${color}"></span>
                          <span>${task.title}</span>
                        </div>
                      `;
                    })}
                  </div>
                `;
              })()}
            </div>
          `;
        })}
      </div>
    `;
  }
}

customElements.define('crono-calendar-month-view', CronoCalendarMonthView);
