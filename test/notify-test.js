/** The notify function, against stand-ins for Supabase and Google. */
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { handle } from '../supabase/functions/notify/index.js';

let passed = 0, failed = 0;
const assert = (ok, message) => {
  if (ok) { passed++; console.log(`  ok: ${message}`); }
  else { failed++; console.error(`  FAIL: ${message}`); }
};

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = JSON.stringify({
  project_id: 'demo', client_email: 'sender@demo.test', token_uri: 'https://oauth.test/token',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
});
const env = { url: 'https://db.test', account };

let calls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const world = devices => async (url, options = {}) => {
  calls.push({ url, ...options });
  if (url.startsWith('https://db.test')) return options.method === 'DELETE' ? json({}) : json(devices);
  if (url === 'https://oauth.test/token') return json({ access_token: 'google-token' });
  return JSON.parse(options.body).message.token === 'gone' ? json({}, 404) : json({});
};
const ask = (body, headers = { authorization: 'Bearer user', apikey: 'public' }) =>
  new Request('https://fn.test/notify', { method: 'POST', headers, body: JSON.stringify(body) });

console.log('notify function');
let answer = await handle(ask({}, {}), env, world([]));
assert(answer.status === 401 && calls.length === 0, 'Without a sign-in nothing happens');

answer = await handle(ask({ urgent: true }), env, world([{ token: 'phone' }, { token: 'gone' }]));
assert((await answer.json()).sent === 1, 'It reports the phones it reached');
assert(calls[0].headers.authorization === 'Bearer user', 'Phones are read as the caller');

const [head, claims, signature] = new URLSearchParams(calls[1].body).get('assertion').split('.');
assert(createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, signature, 'base64url'), 'The Google request is signed');
const message = JSON.parse(calls[2].body).message;
assert(message.android.priority === 'HIGH' && !message.notification && message.data.type === 'sync', 'A timer is urgent and carries no task data');
assert(calls.some(c => c.method === 'DELETE' && c.url.endsWith('token=eq.gone')), 'A phone that is gone is forgotten');

calls = [];
answer = await handle(ask({}), env, world([]));
assert(calls.length === 1 && (await answer.json()).sent === 0, 'With no phones, Google is not asked');

answer = await handle(new Request('https://fn.test/notify', { method: 'OPTIONS' }), env, world([]));
assert(answer.ok && answer.headers.get('access-control-allow-origin') === '*', 'The browser may call it');

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed) process.exit(1);
