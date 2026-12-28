import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState } from '../../state/app-state.js';
import { pauseTag } from '../../state/live-actions.js';
import { pauseImpact, subtree, isOwnPaused } from '../../engine/pause.js';
import { formatDateISO, parseISOToLocalDate } from '../../utils/date-utils.js';
import '../shared/date-picker.js';

/**
 * <crono-tag-pause-dialog> — Pauses a tag, with an optional resume date. Tasks whose
 * main tag is not being paused are all listed here; nothing is saved until confirmed.
 *
 * @fires crono-pause-close
 */
export class CronoTagPauseDialog extends LitElement {
  static styles = [
    sharedStyles,
    css`
      .backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.6);
        z-index: 9000;
        display: flex;
        overflow-y: auto;
        padding: var(--space-md);
      }
      /* The backdrop scrolls, so the calendar is never cut off by the dialog */
      .modal {
        margin: auto;
        background: var(--bg-secondary);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: var(--space-lg);
        width: 100%;
        max-width: 440px;
        height: fit-content;
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
      }
      h3, p { margin: 0; }
      h3 { font-size: 16px; }
      p, label { font-size: 14px; color: var(--text-secondary); }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-sm);
        flex-wrap: wrap;
      }
      .row span { font-size: 14px; }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-sm);
      }
      button[aria-pressed='true'] {
        border-color: var(--accent);
        color: var(--accent);
      }
    `
  ];

  static properties = {
    tag: { type: Object },
    until: { state: true },
    choices: { state: true }
  };

  willUpdate(changed) {
    if (!changed.has('tag') || !this.tag) return;
    const current = isOwnPaused(this.tag, new Date()) && this.tag.paused_until;
    this.until = current ? formatDateISO(current) : '';
    this.choices = {};
  }

  _close() {
    this.dispatchEvent(new CustomEvent('crono-pause-close', { bubbles: true, composed: true }));
  }

  async _confirm() {
    const until = this.until ? parseISOToLocalDate(this.until) : null;
    await appState.perform(pauseTag(appState.liveState(), this.tag.id, { until, choices: this.choices }, new Date().toISOString()));
    this._close();
  }

  _choose(ids, choice) {
    this.choices = { ...this.choices, ...Object.fromEntries(ids.map(id => [id, choice])) };
  }

  _renderChoice(ids, label) {
    return html`
      <div class="row">
        <span>${label}</span>
        <div class="actions">
          ${[['pause', 'Pause it too'], ['remove', 'Remove the tag']].map(([value, text]) => html`
            <button type="button" class="crono-btn crono-btn-secondary crono-btn-sm"
              aria-pressed=${ids.every(id => (this.choices[id] || 'pause') === value)}
              @click=${() => this._choose(ids, value)}>${text}</button>
          `)}
        </div>
      </div>
    `;
  }

  render() {
    if (!this.tag) return '';
    const tags = appState.tags;
    const covered = subtree(this.tag.id, tags);
    const shared = pauseImpact(this.tag.id, tags, appState.tasks, new Date());
    const names = task => tags.filter(t => task.tag_ids.includes(t.id) && !covered.has(t.id)).map(t => t.name).join(', ');
    const editing = isOwnPaused(this.tag, new Date());
    const past = this.until && this.until <= formatDateISO(new Date());

    return html`
      <div class="backdrop" @click=${this._close}>
        <div class="modal" role="dialog" aria-modal="true" aria-label="${editing ? 'Change resume date for' : 'Pause'} ${this.tag.name}" @click=${e => e.stopPropagation()}>
          <h3>${editing ? `Paused: ${this.tag.name}` : `Pause ${this.tag.name}`}</h3>
          <p>Its tasks${covered.size > 1 ? ' and subtags' : ''} leave the plan until you resume it. Nothing is deleted.</p>
          <label>Resume on (optional)</label>
          <crono-date-picker .value=${this.until} @crono-date-change=${e => (this.until = e.detail.value)}></crono-date-picker>
          ${past ? html`<p>Pick a day after today, or leave it empty.</p>` : ''}
          ${shared.length ? html`
            <p>These also belong somewhere else:</p>
            ${shared.length > 1 ? this._renderChoice(shared.map(t => t.id), 'All of them') : ''}
            ${shared.map(t => this._renderChoice([t.id], `${t.title} (${names(t)})`))}
          ` : ''}
          <div class="actions">
            <button type="button" class="crono-btn crono-btn-secondary" @click=${this._close}>Cancel</button>
            <button type="button" class="crono-btn crono-btn-primary" ?disabled=${past} @click=${this._confirm}>${editing ? 'Save' : 'Pause'}</button>
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define('crono-tag-pause-dialog', CronoTagPauseDialog);
