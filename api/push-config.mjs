// GET /api/push-config — публичный ключ для подписки и готов ли сервер.
import { json, missingEnv, QSTASH_ENV, vapidKeys } from './_push.mjs';

export function GET() {
  const missing = missingEnv(QSTASH_ENV);
  return json({
    ready: missing.length === 0,
    publicKey: vapidKeys()?.publicKey ?? null,
    missing, // только имена переменных, без значений
  });
}
