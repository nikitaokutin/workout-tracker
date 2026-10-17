// Создаёт пару ключей VAPID для Web Push и пишет их в .env.local (файл не попадает в git).
// Значения нужно один раз перенести в Vercel → Settings → Environment Variables.
//   node tools/make-vapid-keys.js
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, '..', '.env.local');
if (fs.existsSync(out) && fs.readFileSync(out, 'utf8').includes('VAPID_PRIVATE_KEY=')) {
  console.log('.env.local уже содержит ключи — новые не создаю (старые подписки перестали бы работать).');
  process.exit(0);
}

const ecdh = crypto.createECDH('prime256v1');
ecdh.generateKeys();
const publicKey = ecdh.getPublicKey().toString('base64url'); // 65 байт, несжатая точка
let privateKey = ecdh.getPrivateKey();
if (privateKey.length < 32) privateKey = Buffer.concat([Buffer.alloc(32 - privateKey.length), privateKey]);

fs.appendFileSync(out, [
  '# Web Push (VAPID). Скопируйте обе строки в Vercel → Settings → Environment Variables.',
  '# Приватный ключ — секрет: никому не отправляйте и не коммитьте.',
  `VAPID_PUBLIC_KEY=${publicKey}`,
  `VAPID_PRIVATE_KEY=${privateKey.toString('base64url')}`,
  '',
].join('\n'));
console.log(`Ключи записаны в ${out}`);
