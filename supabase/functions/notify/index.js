/**
 * Tells the signed-in user's phones to sync now, through Firebase Cloud Messaging.
 * A Supabase Edge Function: paste this file into one named `notify`, and save the
 * Firebase service account file as the secret FIREBASE_SERVICE_ACCOUNT.
 *
 * It reads the phones with the caller's own sign-in, so row security decides what
 * it can see, and it sends no task data: the message only says "sync".
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encode = value => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** A short-lived Google access token, signed with the service account's key. */
async function googleToken(account, fetcher) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: account.client_email, scope: SCOPE, aud: account.token_uri, iat: now, exp: now + 3600 })}`;
  const pem = account.private_key.replace(/-----[^-]+-----|\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const answer = await fetcher(account.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${base64url(signature)}` }).toString()
  });
  if (!answer.ok) throw new Error(`Google refused the service account (${answer.status}).`);
  return (await answer.json()).access_token;
}

export async function handle(request, env, fetcher = fetch) {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'POST') return reply(405, { error: 'POST only' });

  const authorization = request.headers.get('authorization');
  const apikey = request.headers.get('apikey');
  if (!authorization || !apikey) return reply(401, { error: 'Not signed in' });

  const { urgent = false } = await request.json().catch(() => ({}));
  const table = `${env.url}/rest/v1/devices`;
  const asUser = { authorization, apikey };
  const listed = await fetcher(`${table}?select=token`, { headers: asUser });
  if (!listed.ok) return reply(listed.status, { error: 'Could not read the phones' });
  const devices = await listed.json();
  if (!devices.length) return reply(200, { sent: 0 });

  if (!env.account) return reply(500, { error: 'FIREBASE_SERVICE_ACCOUNT is not set' });
  const account = JSON.parse(env.account);
  const bearer = `Bearer ${await googleToken(account, fetcher)}`;

  let sent = 0;
  for (const { token } of devices) {
    const answer = await fetcher(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token, data: { type: 'sync' }, android: { priority: urgent ? 'HIGH' : 'NORMAL', collapse_key: 'sync' } } })
    });
    if (answer.ok) sent++;
    // The app was removed from that phone
    else if (answer.status === 404) await fetcher(`${table}?token=eq.${encodeURIComponent(token)}`, { method: 'DELETE', headers: asUser });
  }
  return reply(200, { sent });
}

if (globalThis.Deno?.serve) {
  Deno.serve(request => handle(request, { url: Deno.env.get('SUPABASE_URL'), account: Deno.env.get('FIREBASE_SERVICE_ACCOUNT') }));
}
