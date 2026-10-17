// Тесты серверных функций уведомлений: node --test tests/
// Сеть не нужна: QStash подменён, отправка push перехвачена.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import webpush from 'web-push';

import { GET as config } from '../api/push-config.mjs';
import { POST as schedule } from '../api/rest-schedule.mjs';
import { POST as cancel } from '../api/rest-cancel.mjs';
import { POST as fire } from '../api/rest-fire.mjs';

const ORIGIN = 'https://app.test';
const FIRE_URL = `${ORIGIN}/api/rest-fire`;
const vapid = webpush.generateVAPIDKeys();

// Настоящие ключи «телефона», чтобы web-push реально зашифровал сообщение.
const phone = crypto.createECDH('prime256v1');
phone.generateKeys();
const subscription = {
  endpoint: 'https://web.push.apple.com/QGuQyavXutnMH4EC8ITvbHf',
  keys: { p256dh: phone.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
};

let qstashCalls;
let pushes;

beforeEach(() => {
  Object.assign(process.env, {
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    QSTASH_TOKEN: 'test-token',
    QSTASH_CURRENT_SIGNING_KEY: 'sig_current',
    QSTASH_NEXT_SIGNING_KEY: 'sig_next',
  });
  delete process.env.QSTASH_URL;
  qstashCalls = [];
  pushes = [];
  globalThis.fetch = async (url, init = {}) => {
    qstashCalls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    if (init.method === 'DELETE') return new Response(null, { status: 200 });
    return Response.json({ messageId: `msg_${qstashCalls.length}` });
  };
  // Перехватываем отправку, но сначала проверяем, что web-push собирает настоящий запрос.
  webpush.sendNotification = async (sub, payload, options) => {
    const details = webpush.generateRequestDetails(sub, payload, options);
    pushes.push({ sub, payload: JSON.parse(payload), details });
    return { statusCode: 201 };
  };
});

const post = (url, body, headers = {}) => new Request(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

function sign(rawBody, key, claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const head = enc({ alg: 'HS256', typ: 'JWT' });
  const payload = enc({
    iss: 'Upstash', sub: FIRE_URL, exp: now + 300, nbf: now - 1, iat: now, jti: 'jwt_1',
    body: crypto.createHash('sha256').update(rawBody).digest('base64url'),
    ...claims,
  });
  const sig = crypto.createHmac('sha256', key).update(`${head}.${payload}`).digest('base64url');
  return `${head}.${payload}.${sig}`;
}

test('push-config: готов и отдаёт публичный ключ', async () => {
  const data = await config().json();
  assert.equal(data.ready, true);
  assert.equal(data.publicKey, vapid.publicKey);
});

test('push-config: без ключей — не готов, называет только имена переменных', async () => {
  delete process.env.QSTASH_TOKEN;
  const data = await config().json();
  assert.equal(data.ready, false);
  assert.deepEqual(data.missing, ['QSTASH_TOKEN']);
});

test('rest-schedule: ставит отложенное сообщение в QStash', async () => {
  const res = await schedule(post(`${ORIGIN}/api/rest-schedule`, {
    subscription, delay: 120, title: 'Отдых окончен', body: 'Становая тяга · подход 2', url: './#workout/3/1',
  }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).messageId, 'msg_1');
  const [call] = qstashCalls;
  assert.equal(call.url, `https://qstash.upstash.io/v2/publish/${FIRE_URL}`);
  assert.equal(call.headers['Upstash-Delay'], '120s');
  assert.equal(call.headers.Authorization, 'Bearer test-token');
  const sent = JSON.parse(call.body);
  assert.equal(sent.body, 'Становая тяга · подход 2');
  assert.equal(sent.url, './#workout/3/1');
});

test('rest-schedule: «+30 с» отменяет прошлое напоминание', async () => {
  await schedule(post(`${ORIGIN}/api/rest-schedule`, { subscription, delay: 90, replace: 'msg_old' }));
  assert.equal(qstashCalls[0].method, 'DELETE');
  assert.equal(qstashCalls[0].url, 'https://qstash.upstash.io/v2/messages/msg_old');
  assert.equal(qstashCalls[1].headers['Upstash-Delay'], '90s');
});

test('rest-schedule: отклоняет плохие данные и чужие адреса', async () => {
  const bad = async (body) => (await schedule(post(`${ORIGIN}/api/rest-schedule`, body))).status;
  assert.equal(await bad({ subscription, delay: 0 }), 400);
  assert.equal(await bad({ subscription, delay: 5000 }), 400);
  assert.equal(await bad({ subscription: { ...subscription, endpoint: 'https://evil.example/x' }, delay: 60 }), 400);
  assert.equal(await bad({ subscription: { endpoint: subscription.endpoint }, delay: 60 }), 400);
  assert.equal(qstashCalls.length, 0);
});

test('rest-schedule: без QStash — 503', async () => {
  delete process.env.QSTASH_TOKEN;
  assert.equal((await schedule(post(`${ORIGIN}/api/rest-schedule`, { subscription, delay: 60 }))).status, 503);
});

test('без VAPID_* ключи выводятся из QSTASH_TOKEN: стабильно и пригодны для отправки', async () => {
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  const first = await config().json();
  const second = await config().json();
  assert.equal(first.ready, true);
  assert.equal(Buffer.from(first.publicKey, 'base64url').length, 65);
  assert.equal(first.publicKey, second.publicKey);

  const raw = JSON.stringify({ subscription, title: 't', body: 'b' });
  const res = await fire(post(FIRE_URL, raw, { 'Upstash-Signature': sign(raw, 'sig_current') }));
  assert.equal(res.status, 200);
  const k = pushes[0].details.headers.Authorization.match(/k=([\w-]+)/)[1];
  assert.equal(k, first.publicKey);

  process.env.QSTASH_TOKEN = 'another-token';
  assert.notEqual((await config().json()).publicKey, first.publicKey);
});

test('rest-cancel: удаляет сообщение в QStash', async () => {
  const res = await cancel(post(`${ORIGIN}/api/rest-cancel`, { messageId: 'msg_42' }));
  assert.deepEqual(await res.json(), { cancelled: true });
  assert.equal(qstashCalls[0].url, 'https://qstash.upstash.io/v2/messages/msg_42');
  assert.equal(qstashCalls[0].method, 'DELETE');
});

test('rest-fire: верная подпись — шифрует и отправляет push', async () => {
  const raw = JSON.stringify({ subscription, title: 'Отдых окончен', body: 'Жим лёжа · подход 3', url: './#workout/1/2' });
  const res = await fire(post(FIRE_URL, raw, { 'Upstash-Signature': sign(raw, 'sig_current') }));
  assert.equal(res.status, 200);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].payload.body, 'Жим лёжа · подход 3');
  assert.equal(pushes[0].details.headers['Content-Encoding'], 'aes128gcm');
  assert.match(pushes[0].details.headers.Authorization, /^vapid t=.+, k=.+/);
  assert.equal(pushes[0].details.endpoint, subscription.endpoint);
});

test('rest-fire: подпись следующим ключом тоже принимается (ротация ключей)', async () => {
  const raw = JSON.stringify({ subscription, title: 't', body: 'b' });
  const res = await fire(post(FIRE_URL, raw, { 'Upstash-Signature': sign(raw, 'sig_next') }));
  assert.equal(res.status, 200);
});

test('rest-fire: без подписи, с чужой, с подменённым телом или адресом — 401', async () => {
  const raw = JSON.stringify({ subscription, title: 't', body: 'b' });
  const status = async (headers, body = raw) => (await fire(post(FIRE_URL, body, headers))).status;
  assert.equal(await status({}), 401);
  assert.equal(await status({ 'Upstash-Signature': sign(raw, 'wrong') }), 401);
  assert.equal(await status({ 'Upstash-Signature': sign(raw, 'sig_current') }, raw.replace('"b"', '"x"')), 401);
  assert.equal(await status({ 'Upstash-Signature': sign(raw, 'sig_current', { sub: 'https://evil.example/api/rest-fire' }) }), 401);
  assert.equal(await status({ 'Upstash-Signature': sign(raw, 'sig_current', { exp: 1 }) }), 401);
  assert.equal(pushes.length, 0);
});

test('rest-fire: подписка истекла — 200, чтобы QStash не повторял', async () => {
  webpush.sendNotification = async () => {
    const err = new Error('Gone');
    err.statusCode = 410;
    throw err;
  };
  const raw = JSON.stringify({ subscription, title: 't', body: 'b' });
  const res = await fire(post(FIRE_URL, raw, { 'Upstash-Signature': sign(raw, 'sig_current') }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expired, true);
});

test('rest-fire: Apple отверг токен (400) — 200 без повторов, сбой сервиса (503) — 502 для повтора', async () => {
  const raw = JSON.stringify({ subscription, title: 't', body: 'b' });
  const call = async () => fire(post(FIRE_URL, raw, { 'Upstash-Signature': sign(raw, 'sig_current') }));
  webpush.sendNotification = async () => {
    const err = new Error('BadDeviceToken');
    err.statusCode = 400;
    err.body = '{"reason":"BadDeviceToken"}';
    throw err;
  };
  const rejected = await call();
  assert.equal(rejected.status, 200);
  assert.equal((await rejected.json()).rejected, 400);
  webpush.sendNotification = async () => {
    const err = new Error('Unavailable');
    err.statusCode = 503;
    throw err;
  };
  assert.equal((await call()).status, 502);
});

test('ключи из tools/make-vapid-keys.js подходят библиотеке web-push', async () => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  let priv = ecdh.getPrivateKey();
  if (priv.length < 32) priv = Buffer.concat([Buffer.alloc(32 - priv.length), priv]);
  process.env.VAPID_PUBLIC_KEY = ecdh.getPublicKey().toString('base64url');
  process.env.VAPID_PRIVATE_KEY = priv.toString('base64url');
  const raw = JSON.stringify({ subscription, title: 't', body: 'b' });
  const res = await fire(post(FIRE_URL, raw, { 'Upstash-Signature': sign(raw, 'sig_current') }));
  assert.equal(res.status, 200);
  assert.match(pushes[0].details.headers.Authorization, /^vapid /);
});
