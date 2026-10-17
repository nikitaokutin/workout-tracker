// Рисует иконки приложения (PNG) без внешних библиотек: node tools/make-icons.js
// Оранжевая гантель на чёрном (палитра Fitness/Gym из UI/UX Pro Max, стиль OLED);
// фон во весь квадрат — iOS сам скругляет углы, а гантель помещается
// в «безопасную зону» maskable-иконок (круг 80%).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'workout-tracker', 'icons');
const BG = [0, 0, 0]; // #000000
const FG = [249, 115, 22]; // #F97316

// Фигуры в долях стороны: [центр x, центр y, полуширина, полувысота, радиус скругления]
const SHAPES = [
  [0.5, 0.5, 0.27, 0.035, 0.035], // гриф
  [0.31, 0.5, 0.045, 0.21, 0.03], // внутренние блины
  [0.69, 0.5, 0.045, 0.21, 0.03],
  [0.205, 0.5, 0.035, 0.14, 0.03], // внешние блины
  [0.795, 0.5, 0.035, 0.14, 0.03],
];

function roundRectDistance(px, py, [cx, cy, hw, hh, r]) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function render(size) {
  const SS = 4; // сглаживание: 4×4 выборки на пиксель
  const rowBytes = size * 3 + 1;
  const raw = Buffer.alloc(rowBytes * size);
  for (let y = 0; y < size; y++) {
    raw[y * rowBytes] = 0; // фильтр строки: None
    for (let x = 0; x < size; x++) {
      let hits = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = (x + (sx + 0.5) / SS) / size;
          const py = (y + (sy + 0.5) / SS) / size;
          if (SHAPES.some((s) => roundRectDistance(px, py, s) <= 0)) hits++;
        }
      }
      const a = hits / (SS * SS);
      const o = y * rowBytes + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] + (FG[c] - BG[c]) * a);
    }
  }
  return encodePng(size, size, raw);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // бит на канал
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT, { recursive: true });
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  const png = render(size);
  fs.writeFileSync(path.join(OUT, name), png);
  console.log(`${name}: ${size}×${size}, ${png.length} байт`);
}
