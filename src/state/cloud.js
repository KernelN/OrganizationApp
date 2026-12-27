/**
 * Decides when to sync and says how it is going. The app keeps working on its own
 * database whatever happens here.
 */
import { CloudSync } from '../data/cloud-sync.js';
import { createSupabaseRemote, readCloudConfig, saveCloudConfig } from '../data/supabase-remote.js';
import { eventBus } from './event-bus.js';

const SEND_AFTER_MS = 800;
const EVERY_MS = 60000;

export const STATUS_TEXT = {
  off: 'Saved on this device only',
  'signed-out': 'Cloud sync: signed out',
  choose: 'Cloud sync: not connected yet',
  syncing: 'Syncing…',
  synced: 'Synced',
  offline: 'Offline. Changes will sync later',
  paused: 'Sync is paused. Your changes are saved here'
};

class Cloud {
  constructor() {
    this.status = 'off';
    this.user = null;
    this.linked = false;
    this.error = '';
    this.lastSynced = null;
    this.remote = null;
    this.engine = null;
    this._timer = null;
  }

  /**
   * @param {Object} app - { dal, reload() }
   */
  async init(app) {
    this.app = app;
    // Known without the network: it decides whether the old sync may still run
    this.linked = await app.dal.transactSync(({ state }) => ({ result: Boolean(state.userId) }));
    const config = readCloudConfig();
    if (!config) return;
    // Connect and run the first sync behind the scenes so startup never waits on the network
    this._startRemote(config);
  }

  async _startRemote(config) {
    try {
      this.remote = await createSupabaseRemote(config);
      this.engine = new CloudSync({ local: { transact: fn => this.app.dal.transactSync(fn) }, remote: this.remote });
      this.remote.onAuthChange(() => this.refresh());
      window.addEventListener('online', () => this.refresh());
      window.addEventListener('offline', () => this._set('offline'));
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.sync();
      });
      setInterval(() => this.sync(), EVERY_MS);
      await this.refresh();
    } catch (err) {
      this.error = err.message;
      this._set('paused');
    }
  }

  async refresh() {
    if (!this.remote) return;
    const user = await this.remote.user();
    const changedUser = user?.id !== this.user?.id;
    this.user = user;
    if (changedUser) this.remote.watch(user?.id, () => this._soon());
    await this.sync();
  }

  /** Call after every local save: the edit time is noted at once and sent shortly. */
  changed() {
    if (!this.linked || !this.engine) return;
    this.engine.capture().then(() => this._soon()).catch(err => console.warn('Sync queue:', err.message));
  }

  _soon() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.sync(), SEND_AFTER_MS);
  }

  async sync() {
    if (!this.engine) return;
    const state = await this.app.dal.transactSync(snapshot => ({ result: snapshot.state }));
    this.linked = Boolean(state.userId);
    if (!this.user) return this._set(this.linked && !navigator.onLine ? 'offline' : 'signed-out');
    if (state.userId !== this.user.id) return this._set('choose');
    // Offline edits are still queued with the time they were made
    if (!navigator.onLine) {
      await this.engine.capture();
      return this._set('offline');
    }
    this._set('syncing');
    try {
      const { changed, pending } = await this.engine.sync();
      if (changed) await this.app.reload();
      // Repairs made while bringing changes in are sent without waiting
      if (pending) this._soon();
      this.error = '';
      this.lastSynced = new Date();
      this._set('synced');
    } catch (err) {
      this.error = err.message;
      this._set(navigator.onLine ? 'paused' : 'offline');
    }
  }

  /** @param {'merge'|'replace'} mode */
  async connect(mode) {
    this._set('syncing');
    try {
      await this.engine.link(this.user.id, mode);
      this.linked = true;
      // The old sync is switched off for good here, so its copy stays as it was
      const settings = await this.app.dal.getSettings();
      await this.app.dal.updateSettings({ vercel_sync: { ...settings.vercel_sync, enabled: false } });
      await this.app.reload();
      this.lastSynced = new Date();
      this._set('synced');
    } catch (err) {
      this.error = err.message;
      this._set('choose');
      throw err;
    }
  }

  /** Called after restoring a backup clears local sync state. */
  disconnected() {
    clearTimeout(this._timer);
    this.linked = false;
    if (!this.remote) return this._set('off');
    this._set(this.user ? 'choose' : 'signed-out');
  }

  async signOut() {
    clearTimeout(this._timer);
    this.remote?.watch(null);
    await this.remote.signOut();
    await this.engine.unlink();
    this.linked = false;
    this.user = null;
    this._set('signed-out');
  }

  configure(url, key) {
    saveCloudConfig(url, key);
    // The client is built once, at start
    window.location.reload();
  }

  _set(status) {
    this.status = status;
    eventBus.emit('cloud:status', { status });
  }
}

export const cloud = new Cloud();
