// POST /api/rest-fire — вызывает только QStash в момент конца отдыха.
// Проверяем подпись QStash и отправляем Web Push на телефон.
import { json, missingEnv, originOf, PUSH_ENV, QSTASH_ENV, sendPush, validSubscription, verifyQstashSignature } from './_push.mjs';

export async function POST(request) {
  if (missingEnv([...PUSH_ENV, ...QSTASH_ENV]).length) return json({ error: 'not-configured' }, 503);

  const raw = await request.text();
  const origin = originOf(request);
  if (!verifyQstashSignature(request.headers.get('upstash-signature'), raw, `${origin}/api/rest-fire`)) {
    return json({ error: 'bad-signature' }, 401);
  }

  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return json({ error: 'bad-json' }, 400);
  }
  if (!validSubscription(message.subscription)) return json({ error: 'bad-subscription' }, 400);

  try {
    await sendPush(message.subscription, { title: message.title, body: message.body, url: message.url, tag: 'rest' }, origin);
    return json({ sent: true });
  } catch (err) {
    // 404/410 — подписка больше не действует (уведомления выключены на телефоне):
    // отвечаем 200, чтобы QStash не повторял попытки.
    if (err.statusCode === 404 || err.statusCode === 410) return json({ sent: false, expired: true });
    console.error(err);
    return json({ error: 'push-failed' }, 502);
  }
}
