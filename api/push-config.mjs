// GET /api/push-config — публичный ключ для подписки и готов ли сервер.
import { json, missingEnv, PUSH_ENV, QSTASH_ENV } from './_push.mjs';

export function GET() {
  const missing = missingEnv([...PUSH_ENV, ...QSTASH_ENV]);
  return json({
    ready: missing.length === 0,
    publicKey: process.env.VAPID_PUBLIC_KEY ?? null,
    missing, // только имена переменных, без значений
  });
}
