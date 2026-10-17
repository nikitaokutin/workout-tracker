// POST /api/rest-schedule — «пришли уведомление через N секунд».
// Тело: { subscription, delay, title, body, url, replace? }
// replace — id прошлого напоминания (например, после «+30 с»): его отменяем.
import {
  cleanText, json, MAX_DELAY, missingEnv, originOf, PUSH_ENV, QSTASH_ENV,
  qstashCancel, qstashPublish, validSubscription,
} from './_push.mjs';

export async function POST(request) {
  const missing = missingEnv([...PUSH_ENV, ...QSTASH_ENV]);
  if (missing.length) return json({ error: 'not-configured', missing }, 503);

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'bad-json' }, 400);
  }

  const delay = Math.round(Number(input.delay));
  if (!Number.isFinite(delay) || delay < 1 || delay > MAX_DELAY) return json({ error: 'bad-delay' }, 400);
  if (!validSubscription(input.subscription)) return json({ error: 'bad-subscription' }, 400);

  const origin = originOf(request);
  const url = cleanText(input.url, 200);
  const message = {
    subscription: input.subscription,
    title: cleanText(input.title, 80) || 'Отдых окончен',
    body: cleanText(input.body, 160),
    url: url.startsWith('./') || url.startsWith('#') ? url : './',
  };

  try {
    if (input.replace) await qstashCancel(input.replace);
    const messageId = await qstashPublish(`${origin}/api/rest-fire`, message, delay);
    return json({ messageId });
  } catch (err) {
    console.error(err);
    return json({ error: 'qstash-failed' }, 502);
  }
}
