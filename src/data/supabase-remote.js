/**
 * The cloud side of sync: sign-in, sending, fetching and live notices.
 * The library is loaded only when a project is configured, so the app starts
 * without it.
 */
const CONFIG_KEY = 'crono_cloud';

/** The project this device talks to. Neither value is secret; row security protects the data. */
export function readCloudConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY));
    if (saved?.url && saved?.key) return saved;
  } catch {
    // Nothing saved
  }
  const url = import.meta.env?.VITE_SUPABASE_URL;
  const key = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY;
  return url && key ? { url, key } : null;
}

/** A secret key would let anyone who reads this device see every user's data. */
export function isSecretKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  try {
    return JSON.parse(atob(key.split('.')[1])).role === 'service_role';
  } catch {
    return false;
  }
}

export function saveCloudConfig(url, key) {
  const config = { url: url.trim().replace(/\/+$/, ''), key: key.trim() };
  if (!config.url || !config.key) {
    localStorage.removeItem(CONFIG_KEY);
    return;
  }
  if (isSecretKey(config.key)) throw new Error('That is the secret key. Use the publishable (anon) key.');
  if (!/^https?:\/\//.test(config.url)) throw new Error('The project URL should start with https://');
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

export async function createSupabaseRemote({ url, key }) {
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(url, key, { auth: { flowType: 'pkce', persistSession: true, detectSessionInUrl: true } });
  const here = () => window.location.origin + window.location.pathname;
  const check = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };
  let channel = null;

  return {
    async user() {
      const { data } = await client.auth.getSession();
      return data.session?.user || null;
    },
    onAuthChange(callback) {
      // Deferred: calling the client from inside this callback can deadlock it
      client.auth.onAuthStateChange(() => setTimeout(callback, 0));
    },
    async signInWithGoogle() {
      check(await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: here() } }));
    },
    async signInWithEmail(email) {
      check(await client.auth.signInWithOtp({ email, options: { emailRedirectTo: here() } }));
    },
    async signOut() {
      await client.auth.signOut({ scope: 'local' });
    },

    async push(changes) {
      const rows = check(await client.rpc('push_changes', { changes }));
      // Phones are told to sync now. Not waited for: they also sync on their own,
      // so a project without this function loses nothing but speed.
      const urgent = changes.some(c => c.collection === 'day_events' && !c.deleted);
      client.functions.invoke('notify', { body: { urgent } }).catch(() => {});
      return rows;
    },
    async pull(after, limit) {
      return check(await client.from('records').select('collection,id,data,deleted,edited_at,seq')
        .gt('seq', after).order('seq', { ascending: true }).limit(limit));
    },

    watch(userId, onChange) {
      if (channel) client.removeChannel(channel);
      channel = userId
        ? client.channel(`records:${userId}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'records', filter: `user_id=eq.${userId}` }, onChange)
          .subscribe()
        : null;
    }
  };
}
