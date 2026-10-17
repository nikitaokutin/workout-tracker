// Общий код серверных функций уведомлений об отдыхе (Vercel Functions, Node.js).
// Файл начинается с «_» — Vercel не делает из него отдельную функцию.
//
// Схема: приложение просит /api/rest-schedule «напомнить через N секунд» →
// функция ставит отложенное сообщение в Upstash QStash → в нужный момент QStash
// вызывает /api/rest-fire → та отправляет Web Push на телефон.
//
// Переменные окружения (Vercel → Settings → Environment Variables):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY — ключи Web Push (генерирует tools/make-vapid-keys.js)
//   QSTASH_TOKEN, QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY — из Upstash QStash
//   QSTASH_URL — необязательно, по умолчанию https://qstash.upstash.io

import crypto from 'node:crypto';
import webpush from 'web-push';

export const MAX_DELAY = 900; // с — отдых в приложении не больше 10 минут

// Подписки бывают только у этих сервисов — чужие адреса не принимаем.
const PUSH_HOSTS = [
  'web.push.apple.com',
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
];

export const json = (data, status = 200) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store' },
});

export function missingEnv(names) {
  return names.filter((name) => !process.env[name]);
}

export const PUSH_ENV = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'];
export const QSTASH_ENV = ['QSTASH_TOKEN', 'QSTASH_CURRENT_SIGNING_KEY', 'QSTASH_NEXT_SIGNING_KEY'];

// Адрес сайта, на который пришёл запрос (нужен, чтобы QStash знал, куда вернуться).
export function originOf(request) {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') ?? url.host;
  const proto = request.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '');
  return `${proto}://${host}`;
}

export function validSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth) return false;
  let url;
  try {
    url = new URL(sub.endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:'
    && (PUSH_HOSTS.includes(url.hostname) || url.hostname.endsWith('.notify.windows.com'));
}

export const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/* ---------- Upstash QStash ---------- */

const qstashBase = () => (process.env.QSTASH_URL || 'https://qstash.upstash.io').replace(/\/+$/, '');

export async function qstashPublish(destination, payload, delaySeconds) {
  const res = await fetch(`${qstashBase()}/v2/publish/${destination}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.QSTASH_TOKEN}`,
      'Content-Type': 'application/json',
      'Upstash-Delay': `${delaySeconds}s`,
      'Upstash-Retries': '2',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`QStash publish ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).messageId;
}

export async function qstashCancel(messageId) {
  if (!/^[\w-]{1,200}$/.test(String(messageId))) return false;
  const res = await fetch(`${qstashBase()}/v2/messages/${messageId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${process.env.QSTASH_TOKEN}` },
  });
  // 404 — сообщение уже доставлено или отменено: для нас это тоже «отменено».
  return res.ok || res.status === 404;
}

// Проверка подписи QStash: JWT (HMAC SHA-256), iss = Upstash, sub = наш адрес,
// body = SHA-256 тела в base64url. Так же делает официальная библиотека (receiver.ts).
export function verifyQstashSignature(token, rawBody, expectedUrl) {
  if (typeof token !== 'string') return false;
  const keys = [process.env.QSTASH_CURRENT_SIGNING_KEY, process.env.QSTASH_NEXT_SIGNING_KEY].filter(Boolean);
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [head, payload, signature] = parts;

  let header;
  let claims;
  try {
    header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  if (header.alg !== 'HS256') return false;

  const given = Buffer.from(signature, 'base64url');
  const signed = keys.some((key) => {
    const expected = crypto.createHmac('sha256', key).update(`${head}.${payload}`).digest();
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  });
  if (!signed) return false;

  const now = Math.floor(Date.now() / 1000);
  const tolerance = 30;
  if (claims.iss !== 'Upstash') return false;
  if (typeof claims.exp === 'number' && now > claims.exp + tolerance) return false;
  if (typeof claims.nbf === 'number' && now + tolerance < claims.nbf) return false;
  if (expectedUrl && claims.sub !== expectedUrl) return false;

  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('base64url');
  return String(claims.body ?? '').replace(/=+$/, '') === bodyHash;
}

/* ---------- Web Push ---------- */

export async function sendPush(subscription, message, origin) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || origin,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
  return webpush.sendNotification(subscription, JSON.stringify(message), { TTL: 120, urgency: 'high' });
}
