// POST /api/rest-fire — вызывает только QStash в момент конца отдыха.
// Проверяем подпись QStash и отправляем Web Push на телефон.
import { json, missingEnv, originOf, QSTASH_ENV, sendPush, validSubscription, verifyQstashSignature } from './_push.mjs';

export async function POST(request) {
  if (missingEnv(QSTASH_ENV).length) return json({ error: 'not-configured' }, 503);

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
    // Остальные 4xx (кроме 429) — сервис push отверг запрос (например, BadDeviceToken):
    // повтор не поможет, поэтому тоже 200. Повторяем только 5xx, 429 и сетевые сбои.
    if (err.statusCode >= 400 && err.statusCode < 500 && err.statusCode !== 429) {
      console.warn(`Push отклонён: ${err.statusCode} ${String(err.body ?? '').slice(0, 120)}`);
      return json({ sent: false, rejected: err.statusCode });
    }
    console.error(err);
    return json({ error: 'push-failed' }, 502);
  }
}
