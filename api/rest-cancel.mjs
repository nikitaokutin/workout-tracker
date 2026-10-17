// POST /api/rest-cancel — отменить запланированное напоминание
// («Пропустить», завершение или отмена тренировки). Тело: { messageId }
import { json, missingEnv, QSTASH_ENV, qstashCancel } from './_push.mjs';

export async function POST(request) {
  if (missingEnv(QSTASH_ENV).length) return json({ error: 'not-configured' }, 503);
  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'bad-json' }, 400);
  }
  try {
    return json({ cancelled: await qstashCancel(input.messageId) });
  } catch (err) {
    console.error(err);
    return json({ error: 'qstash-failed' }, 502);
  }
}
