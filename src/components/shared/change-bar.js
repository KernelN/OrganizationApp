import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { appState, AppStateController } from '../../state/app-state.js';

/** <crono-change-bar> — Undo for a pause, resume or unlink, on the screen where it was made. */
export class CronoChangeBar extends LitElement {
  static styles = [
    sharedStyles,
    css`
      .bar {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        background: var(--bg-surface);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        font-size: 14px;
      }
      span { flex: 1; }
    `
  ];

  constructor() {
    super();
    this.appStateCtrl = new AppStateController(this);
  }

  render() {
    const change = appState.lastChange;
    if (!change?.ops.some(op => op.store === 'tags' || op.store === 'dependencies')) return '';
    return html`
      <div class="bar" role="status">
        <span>${change.label}</span>
        <button class="crono-btn crono-btn-secondary crono-btn-sm" @click=${() => appState.undoLastChange()}>Undo</button>
        <button class="crono-btn crono-btn-icon crono-btn-sm" aria-label="Dismiss" @click=${() => appState.dismissChange()}>✕</button>
      </div>
    `;
  }
}

customElements.define('crono-change-bar', CronoChangeBar);
