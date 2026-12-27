import { LitElement, html, css } from 'lit';
import { sharedStyles } from '../../styles/shared-styles.js';
import { cloud, STATUS_TEXT } from '../../state/cloud.js';
import { readCloudConfig } from '../../data/supabase-remote.js';
import { eventBus } from '../../state/event-bus.js';

/** <crono-cloud-settings> — Supabase project, sign-in and the first upload. */
export class CronoCloudSettings extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host { display: flex; flex-direction: column; gap: var(--space-md); }
      p { margin: 0; }
      .muted { color: var(--text-secondary); font-size: 13px; }
      .row { display: flex; flex-wrap: wrap; gap: var(--space-sm); align-items: center; }
      .row .crono-input { flex: 1 1 200px; width: auto; }
      table { border-collapse: collapse; font-size: 13px; }
      th, td { text-align: left; padding: 2px var(--space-md) 2px 0; }
      .differs { color: var(--accent); font-weight: 600; }
    `
  ];

  static properties = {
    preview: { state: true },
    previewError: { state: true },
    counts: { state: true },
    busy: { state: true },
    emailSent: { state: true }
  };

  constructor() {
    super();
    const config = readCloudConfig();
    this.url = config?.url || '';
    this.key = config?.key || '';
    this.email = '';
    this.preview = null;
    this.previewError = '';
    this._loadingPreview = false;
    this.counts = null;
    this.busy = false;
    this.emailSent = false;
  }

  connectedCallback() {
    super.connectedCallback();
    this._unsubscribe = eventBus.on('cloud:status', () => {
      if (cloud.status !== 'choose') {
        this.preview = null;
        this.previewError = '';
      }
      this.requestUpdate();
    });
  }

  disconnectedCallback() {
    this._unsubscribe?.();
    super.disconnectedCallback();
  }

  updated() {
    if (cloud.status === 'choose' && cloud.user && cloud.engine && !this.preview && !this.previewError && !this._loadingPreview) {
      this._loadPreview();
    }
  }

  async _loadPreview() {
    if (this._loadingPreview || !cloud.user || !cloud.engine) return;
    this._loadingPreview = true;
    this.previewError = '';
    try {
      this.preview = await cloud.engine.preview(cloud.user.id);
    } catch (err) {
      this.previewError = err.message || 'Could not reach cloud.';
      eventBus.emit('toast:show', { message: this.previewError, type: 'error' });
    } finally {
      this._loadingPreview = false;
    }
  }

  async _run(task) {
    this.busy = true;
    try {
      await task();
    } catch (err) {
      eventBus.emit('toast:show', { message: err.message, type: 'error' });
    } finally {
      this.busy = false;
    }
  }

  _renderProject() {
    return html`
      <details ?open=${!cloud.remote}>
        <summary>Supabase project</summary>
        <form @submit=${e => { e.preventDefault(); this._run(async () => cloud.configure(this.url, this.key)); }}>
          <div class="row">
            <input class="crono-input" aria-label="Project URL" placeholder="https://your-project.supabase.co" .value=${this.url} @input=${e => (this.url = e.target.value)} />
            <input class="crono-input" aria-label="Publishable key" placeholder="Publishable (anon) key, never the secret one" .value=${this.key} @input=${e => (this.key = e.target.value)} />
            <button class="crono-btn crono-btn-secondary" type="submit">Save and reload</button>
          </div>
        </form>
      </details>
    `;
  }

  _renderSignIn() {
    return html`
      <div class="row">
        <button class="crono-btn crono-btn-primary" ?disabled=${this.busy} @click=${() => this._run(() => cloud.remote.signInWithGoogle())}>Sign in with Google</button>
      </div>
      <form class="row" @submit=${e => { e.preventDefault(); this._run(async () => { await cloud.remote.signInWithEmail(this.email.trim()); this.emailSent = true; }); }}>
        <input class="crono-input" type="email" required aria-label="Email" placeholder="you@example.com" @input=${e => (this.email = e.target.value)} />
        <button class="crono-btn crono-btn-secondary" type="submit" ?disabled=${this.busy}>Email me a sign-in link</button>
      </form>
      ${this.emailSent ? html`<p class="muted">Check your email and open the link in this browser.</p>` : ''}
    `;
  }

  _renderConnect() {
    if (this.previewError) {
      return html`
        <p class="muted">Could not check cloud data: ${this.previewError}</p>
        <div class="row">
          <button class="crono-btn crono-btn-secondary" ?disabled=${this.busy} @click=${() => this._loadPreview()}>Try again</button>
        </div>
      `;
    }
    if (!this.preview) {
      return html`<p class="muted">Looking at your cloud data…</p>`;
    }
    const { cloudTasks, localTasks } = this.preview;
    const connect = mode => this._run(async () => {
      await cloud.connect(mode);
      this.preview = null;
      this.counts = await cloud.engine.compare();
    });
    return html`
      <p>This device has ${localTasks} tasks. Your cloud account has ${cloudTasks}.</p>
      <p class="muted">Export a backup first (below). Where both have the same item, the cloud's version is kept.</p>
      <div class="row">
        <button class="crono-btn crono-btn-primary" ?disabled=${this.busy} @click=${() => connect('merge')}>
          ${cloudTasks ? 'Combine both' : 'Upload this device\'s data'}
        </button>
        ${cloudTasks ? html`<button class="crono-btn crono-btn-secondary" ?disabled=${this.busy} @click=${() => connect('replace')}>Use only the cloud copy</button>` : ''}
      </div>
    `;
  }

  _renderCounts() {
    if (!this.counts) return '';
    return html`
      <table>
        <tr><th>What</th><th>This device</th><th>Cloud</th></tr>
        ${this.counts.map(c => html`
          <tr class=${c.local === c.cloud ? '' : 'differs'}><td>${c.name.replace('_', ' ')}</td><td>${c.local}</td><td>${c.cloud}</td></tr>
        `)}
      </table>
    `;
  }

  _renderAccount() {
    return html`
      <p>Signed in as ${cloud.user.email}.</p>
      ${cloud.status === 'choose' ? this._renderConnect() : html`
        <div class="row">
          <button class="crono-btn crono-btn-secondary" ?disabled=${this.busy} @click=${() => this._run(() => cloud.sync())}>Sync now</button>
          <button class="crono-btn crono-btn-secondary" ?disabled=${this.busy} @click=${() => this._run(async () => { this.counts = await cloud.engine.compare(); })}>Compare counts</button>
        </div>
      `}
      ${this._renderCounts()}
      <div class="row">
        <button class="crono-btn crono-btn-icon" ?disabled=${this.busy} @click=${() => this._run(async () => { this.preview = null; this.previewError = ''; this.counts = null; await cloud.signOut(); })}>Sign out (keeps data on this device)</button>
      </div>
    `;
  }

  render() {
    return html`
      <p role="status"><strong>${STATUS_TEXT[cloud.status]}</strong>${cloud.lastSynced ? html` <span class="muted">· ${cloud.lastSynced.toLocaleTimeString()}</span>` : ''}</p>
      ${cloud.error ? html`<p class="muted">${cloud.error}</p>` : ''}
      ${cloud.remote ? (cloud.user ? this._renderAccount() : this._renderSignIn()) : ''}
      ${this._renderProject()}
    `;
  }
}

customElements.define('crono-cloud-settings', CronoCloudSettings);
