'use strict';

/* =====================================================================
   Трекер тренировок — MVP
   База: SQLite (sql.js, WebAssembly) прямо в браузере. Файл базы
   целиком хранится в IndexedDB и сохраняется после каждого изменения.
   ===================================================================== */

const SQLJS_CDN = 'https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/';
const IDB_NAME = 'workout-tracker';
const IDB_STORE = 'files';
const PHOTO_STORE = 'photos';
const DB_FILE = 'main.sqlite';

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MUSCLES = ['Спина', 'Грудь', 'Ноги', 'Плечи', 'Руки', 'Пресс'];

// Еженедельные замеры тела, см: [колонка в checkins, подпись].
// Порядок = порядок полей на экране (сетка в 2 колонки).
const MEASUREMENTS = [
  ['chest', 'Грудь'],
  ['waist_upper', 'Талия (выше)'],
  ['waist', 'Талия'],
  ['waist_lower', 'Талия (ниже)'],
  ['hips', 'Ягодицы'],
  ['thigh', 'Бедро'],
  ['arm', 'Бицепс'],
  ['forearm', 'Предплечье'],
];
const CHECKIN_COLUMNS = new Set(['body_weight', 'results', ...MEASUREMENTS.map(([col]) => col)]);
const POSES = [['front', 'Спереди'], ['side', 'Сбоку'], ['back', 'Сзади']];
const PHOTO_EVERY_WEEKS = 2;
const PHOTO_MAX_SIDE = 1600; // px — фото сжимаются перед сохранением

// Только названия — подходы, повторы и вес вы задаёте сами в плане.
const SEED_EXERCISES = [
  ['Становая тяга', 'Спина', 'штанга'],
  ['Тяга штанги в наклоне', 'Спина', 'штанга'],
  ['Подтягивания', 'Спина', 'свой вес'],
  ['Тяга верхнего блока', 'Спина', 'тренажёр'],
  ['Тяга нижнего блока', 'Спина', 'тренажёр'],
  ['Тяга гантели одной рукой', 'Спина', 'гантели'],
  ['Гиперэкстензия', 'Спина', 'свой вес'],
  ['Жим штанги лёжа', 'Грудь', 'штанга'],
  ['Жим гантелей лёжа', 'Грудь', 'гантели'],
  ['Жим на наклонной скамье', 'Грудь', 'штанга'],
  ['Разводка гантелей', 'Грудь', 'гантели'],
  ['Отжимания на брусьях', 'Грудь', 'свой вес'],
  ['Присед со штангой', 'Ноги', 'штанга'],
  ['Фронтальный присед', 'Ноги', 'штанга'],
  ['Жим ногами', 'Ноги', 'тренажёр'],
  ['Румынская тяга', 'Ноги', 'штанга'],
  ['Выпады', 'Ноги', 'гантели'],
  ['Разгибание ног', 'Ноги', 'тренажёр'],
  ['Сгибание ног', 'Ноги', 'тренажёр'],
  ['Подъём на носки', 'Ноги', 'тренажёр'],
  ['Жим стоя', 'Плечи', 'штанга'],
  ['Жим гантелей сидя', 'Плечи', 'гантели'],
  ['Махи гантелями в стороны', 'Плечи', 'гантели'],
  ['Тяга к лицу', 'Плечи', 'тренажёр'],
  ['Подъём на бицепс', 'Руки', 'штанга'],
  ['Молотки', 'Руки', 'гантели'],
  ['Французский жим', 'Руки', 'штанга'],
  ['Разгибание на блоке', 'Руки', 'тренажёр'],
  ['Скручивания', 'Пресс', 'свой вес'],
  ['Подъём ног в висе', 'Пресс', 'свой вес'],
  ['Планка', 'Пресс', 'свой вес'],
];

/* ---------------------------------------------------------------------
   Схема и миграции. Номер версии хранится в PRAGMA user_version.
   Новые изменения схемы — только новым элементом массива.
   --------------------------------------------------------------------- */

const MIGRATIONS = [
  // 1 — цикл, дни плана, каталог упражнений, упражнения в днях
  (database) => {
    database.exec(`
      CREATE TABLE cycles (
        id         INTEGER PRIMARY KEY,
        name       TEXT    NOT NULL,
        weeks      INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 52),
        start_date TEXT    NOT NULL,                 -- YYYY-MM-DD
        archived   INTEGER NOT NULL DEFAULT 0,
        created_at TEXT    NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE days (
        id       INTEGER PRIMARY KEY,
        cycle_id INTEGER NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
        name     TEXT    NOT NULL DEFAULT '',
        weekday  INTEGER CHECK (weekday BETWEEN 0 AND 6), -- 0 = Пн, NULL = без привязки
        position INTEGER NOT NULL
      );
      CREATE INDEX days_by_cycle ON days (cycle_id, position);

      CREATE TABLE exercises (
        id        INTEGER PRIMARY KEY,
        name      TEXT    NOT NULL,
        name_key  TEXT    NOT NULL UNIQUE,           -- см. nameKey(): NOCASE в SQLite не знает кириллицу
        muscle    TEXT,
        equipment TEXT,
        custom    INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE day_exercises (
        id          INTEGER PRIMARY KEY,
        day_id      INTEGER NOT NULL REFERENCES days(id) ON DELETE CASCADE,
        exercise_id INTEGER NOT NULL REFERENCES exercises(id),
        position    INTEGER NOT NULL,
        sets        INTEGER NOT NULL DEFAULT 3 CHECK (sets BETWEEN 1 AND 20),
        reps        TEXT    NOT NULL DEFAULT '',     -- «8», «8–10», «макс»
        weight      REAL                             -- NULL = без веса
      );
      CREATE INDEX day_exercises_by_day ON day_exercises (day_id, position);
    `);
    const stmt = database.prepare('INSERT INTO exercises (name, name_key, muscle, equipment) VALUES (?, ?, ?, ?)');
    try {
      for (const [name, muscle, equipment] of SEED_EXERCISES) stmt.run([name, nameKey(name), muscle, equipment]);
    } finally {
      stmt.free();
    }
  },

  // 2 — комментарий к плану
  (database) => {
    database.exec("ALTER TABLE cycles ADD COLUMN comment TEXT NOT NULL DEFAULT ''");
  },

  // 3 — итоги недели: вес и замеры тела, результаты; фото раз в 2 недели
  (database) => {
    database.exec(`
      CREATE TABLE checkins (
        id          INTEGER PRIMARY KEY,
        cycle_id    INTEGER NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
        week        INTEGER NOT NULL,
        body_weight REAL,                            -- кг
        chest       REAL,                            -- обхваты, см
        waist       REAL,
        hips        REAL,
        arm         REAL,
        thigh       REAL,
        results     TEXT    NOT NULL DEFAULT '',
        updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
        UNIQUE (cycle_id, week)
      );

      -- Сами изображения лежат в IndexedDB (хранилище photos), здесь только ссылки на них:
      -- так файл SQLite остаётся маленьким и быстро сохраняется.
      CREATE TABLE photos (
        id       INTEGER PRIMARY KEY,
        cycle_id INTEGER NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,
        week     INTEGER NOT NULL,
        pose     TEXT    NOT NULL CHECK (pose IN ('front', 'side', 'back')),
        blob_key TEXT    NOT NULL,
        width    INTEGER,
        height   INTEGER,
        size     INTEGER,
        taken_at TEXT    NOT NULL DEFAULT (datetime('now')),
        UNIQUE (cycle_id, week, pose)
      );
    `);
  },

  // 4 — замеры: талия выше и ниже, предплечье
  (database) => {
    database.exec(`
      ALTER TABLE checkins ADD COLUMN waist_upper REAL;
      ALTER TABLE checkins ADD COLUMN waist_lower REAL;
      ALTER TABLE checkins ADD COLUMN forearm REAL;
    `);
  },
];

/* ---------------------------------------------------------------------
   Хранение файла базы в IndexedDB
   --------------------------------------------------------------------- */

let idbPromise = null;

function openIdb() {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 2);
      req.onupgradeneeded = () => {
        const idb = req.result;
        for (const store of [IDB_STORE, PHOTO_STORE]) {
          if (!idb.objectStoreNames.contains(store)) idb.createObjectStore(store);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return idbPromise;
}

async function idbGet(store, key) {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const req = idb.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbWrite(store, fn) {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const tr = idb.transaction(store, 'readwrite');
    fn(tr.objectStore(store));
    tr.oncomplete = () => resolve();
    tr.onerror = () => reject(tr.error);
    tr.onabort = () => reject(tr.error);
  });
}

const idbPut = (store, key, value) => idbWrite(store, (s) => s.put(value, key));
const idbDelete = (store, key) => idbWrite(store, (s) => s.delete(key));

/* ---------------------------------------------------------------------
   Работа с SQLite
   --------------------------------------------------------------------- */

let db = null;
let saveTimer = null;

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}

function one(sql, params = []) {
  return all(sql, params)[0] ?? null;
}

function run(sql, params = []) {
  db.run(sql, params);
  scheduleSave();
}

function insert(sql, params = []) {
  run(sql, params);
  return one('SELECT last_insert_rowid() AS id').id;
}

function tx(fn) {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  scheduleSave();
}

function userVersion() {
  return one('PRAGMA user_version').user_version;
}

function migrate() {
  for (let v = userVersion(); v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[v](db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 400);
}

async function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const bytes = db.export();
  // export() закрывает и заново открывает базу — PRAGMA сбрасываются.
  db.exec('PRAGMA foreign_keys = ON');
  try {
    await idbPut(IDB_STORE, DB_FILE, bytes);
  } catch (err) {
    console.error(err);
    toast('Не удалось сохранить данные');
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer) flush();
});
window.addEventListener('pagehide', () => {
  if (saveTimer) flush();
});

/* ---------------------------------------------------------------------
   Запросы
   --------------------------------------------------------------------- */

function activeCycle() {
  return one('SELECT * FROM cycles WHERE archived = 0 ORDER BY id DESC LIMIT 1');
}

function daysOf(cycleId) {
  return all(`
    SELECT d.*, (SELECT COUNT(*) FROM day_exercises de WHERE de.day_id = d.id) AS item_count
    FROM days d WHERE d.cycle_id = ? ORDER BY d.position, d.id`, [cycleId]);
}

function itemsOf(dayId) {
  return all(`
    SELECT de.*, e.name AS exercise_name
    FROM day_exercises de JOIN exercises e ON e.id = de.exercise_id
    WHERE de.day_id = ? ORDER BY de.position, de.id`, [dayId]);
}

function exerciseByName(name) {
  return one('SELECT * FROM exercises WHERE name_key = ?', [nameKey(name)]);
}

function nextPosition(table, scopeColumn, scopeId) {
  return one(`SELECT COALESCE(MAX(position), 0) + 1 AS p FROM ${table} WHERE ${scopeColumn} = ?`, [scopeId]).p;
}

// Меняет местами строку с соседней (dir = -1 выше, 1 ниже) внутри своей группы.
function swapPosition(table, scopeColumn, id, dir) {
  const row = one(`SELECT id, position, ${scopeColumn} AS scope FROM ${table} WHERE id = ?`, [id]);
  if (!row) return;
  const neighbor = one(
    `SELECT id, position FROM ${table}
     WHERE ${scopeColumn} = ? AND position ${dir < 0 ? '<' : '>'} ?
     ORDER BY position ${dir < 0 ? 'DESC' : 'ASC'} LIMIT 1`,
    [row.scope, row.position],
  );
  if (!neighbor) return;
  tx(() => {
    db.run(`UPDATE ${table} SET position = ? WHERE id = ?`, [neighbor.position, row.id]);
    db.run(`UPDATE ${table} SET position = ? WHERE id = ?`, [row.position, neighbor.id]);
  });
}

function checkinOf(cycleId, week) {
  return one('SELECT * FROM checkins WHERE cycle_id = ? AND week = ?', [cycleId, week]);
}

// Последние известные значения до этой недели — для сравнения «было / стало».
function previousValues(cycleId, week) {
  const rows = all('SELECT * FROM checkins WHERE cycle_id = ? AND week < ? ORDER BY week DESC', [cycleId, week]);
  const prev = {};
  for (const col of CHECKIN_COLUMNS) {
    if (col === 'results') continue;
    const row = rows.find((r) => r[col] != null);
    if (row) prev[col] = { value: row[col], week: row.week };
  }
  return prev;
}

function saveCheckinField(cycleId, week, column, value) {
  if (!CHECKIN_COLUMNS.has(column)) return;
  tx(() => {
    db.run('INSERT OR IGNORE INTO checkins (cycle_id, week) VALUES (?, ?)', [cycleId, week]);
    db.run(
      `UPDATE checkins SET ${column} = ?, updated_at = datetime('now') WHERE cycle_id = ? AND week = ?`,
      [value, cycleId, week],
    );
  });
}

function photoOf(cycleId, week, pose) {
  return one('SELECT * FROM photos WHERE cycle_id = ? AND week = ? AND pose = ?', [cycleId, week, pose]);
}

/* ---------------------------------------------------------------------
   Фото: сжатие, хранение в IndexedDB, показ
   --------------------------------------------------------------------- */

const photoUrls = new Map(); // blob_key → object URL

async function compressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.round(img.naturalWidth * scale);
    const height = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сжать фото'))), 'image/jpeg', 0.82);
    });
    return { blob, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function savePhoto(cycleId, week, pose, file) {
  const { blob, width, height } = await compressImage(file);
  const key = `photo-${cycleId}-${week}-${pose}-${Date.now()}`;
  await idbPut(PHOTO_STORE, key, blob);
  const old = photoOf(cycleId, week, pose);
  run(
    `INSERT INTO photos (cycle_id, week, pose, blob_key, width, height, size) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (cycle_id, week, pose) DO UPDATE SET
       blob_key = excluded.blob_key, width = excluded.width, height = excluded.height,
       size = excluded.size, taken_at = datetime('now')`,
    [cycleId, week, pose, key, width, height, blob.size],
  );
  await flush(); // ссылка на фото должна попасть в базу сразу, не через паузу
  if (old) await removePhotoBlob(old.blob_key);
}

async function deletePhoto(cycleId, week, pose) {
  const photo = photoOf(cycleId, week, pose);
  if (!photo) return;
  run('DELETE FROM photos WHERE id = ?', [photo.id]);
  await flush();
  await removePhotoBlob(photo.blob_key);
}

async function removePhotoBlob(key) {
  await idbDelete(PHOTO_STORE, key);
  const url = photoUrls.get(key);
  if (url) URL.revokeObjectURL(url);
  photoUrls.delete(key);
}

// Подставляет изображения из IndexedDB во все <img data-photo-key>.
async function hydratePhotos(root) {
  for (const img of root.querySelectorAll('img[data-photo-key]')) {
    const key = img.dataset.photoKey;
    let url = photoUrls.get(key);
    if (!url) {
      const blob = await idbGet(PHOTO_STORE, key);
      if (!blob) continue;
      url = URL.createObjectURL(blob);
      photoUrls.set(key, url);
    }
    img.src = url;
  }
}

/* ---------------------------------------------------------------------
   Утилиты
   --------------------------------------------------------------------- */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

// Ключ для сравнения названий: без регистра, «ё» = «е», лишние пробелы не важны.
const nameKey = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase().replace(/ё/g, 'е');
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const weekdayIndex = (d) => (d.getDay() + 6) % 7; // 0 = Пн

function parseIso(value) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function mondayOf(date) {
  const d = startOfDay(date);
  d.setDate(d.getDate() - weekdayIndex(d));
  return d;
}

function todayLabel() {
  const text = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function cycleProgress(cycle) {
  const diff = Math.round((startOfDay(new Date()) - parseIso(cycle.start_date)) / 86400000);
  if (diff < 0) return { state: 'upcoming', week: 0, daysLeft: -diff };
  const week = Math.floor(diff / 7) + 1;
  if (week > cycle.weeks) return { state: 'finished', week: cycle.weeks };
  return { state: 'active', week };
}

function parseWeight(value) {
  const n = parseFloat(String(value).replace(',', '.').trim());
  return Number.isFinite(n) && n >= 0 && n < 1000 ? Math.round(n * 100) / 100 : null;
}

const formatNum = (n) => (n == null ? '' : String(n).replace('.', ','));

const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });

function weekRange(cycle, week) {
  const from = parseIso(cycle.start_date);
  from.setDate(from.getDate() + (week - 1) * 7);
  const to = new Date(from);
  to.setDate(to.getDate() + 6);
  return shortDate.formatRange ? shortDate.formatRange(from, to) : `${shortDate.format(from)} – ${shortDate.format(to)}`;
}

// Фото — на старте цикла и дальше раз в 2 недели: недели 1, 3, 5…
const isPhotoWeek = (week) => (week - 1) % PHOTO_EVERY_WEEKS === 0;

// Неделя, итоги которой сейчас заполнять: до старта — первая, после конца — последняя.
function checkinWeek(cycle) {
  const progress = cycleProgress(cycle);
  return progress.state === 'upcoming' ? 1 : progress.week;
}

// «было 84 см» / «−0,5 см» / «без изменений»; long — с указанием недели для сравнения.
function deltaText(value, prev, unit, long = false) {
  if (!prev) return '';
  if (value == null) return `было ${formatNum(prev.value)} ${unit}`;
  const diff = Math.round((value - prev.value) * 10) / 10;
  const suffix = long ? ` к неделе ${prev.week}` : '';
  if (diff === 0) return `без изменений${suffix}`;
  return `${diff > 0 ? '+' : '−'}${formatNum(Math.abs(diff))} ${unit}${suffix}`;
}

function parseIntInRange(value, min, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function planLine(item) {
  const reps = item.reps || '—';
  const weight = item.weight != null ? ` · ${formatNum(item.weight)} кг` : '';
  return `${item.sets} × ${esc(reps)}${weight}`;
}

let toastTimer = null;
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2200);
}

const ICONS = {
  cycle: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg>',
  plan: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
  log: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6"/></svg>',
  search: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  chevron: '<svg class="chevron" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  plus: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  camera: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  next: '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
};

function emptyState(icon, title, text, action = '') {
  return `
    <div class="empty">
      <span class="icon">${icon}</span>
      <h2>${title}</h2>
      <p>${text}</p>
      ${action}
    </div>`;
}

function screenHead(title, eyebrow = '') {
  return `
    <header class="screen-head">
      <div>
        ${eyebrow ? `<div class="eyebrow">${eyebrow}</div>` : ''}
        <h1>${title}</h1>
      </div>
    </header>`;
}

/* ---------------------------------------------------------------------
   Состояние интерфейса (не хранится в базе)
   --------------------------------------------------------------------- */

const ui = {
  screen: 'cycle',
  openDays: new Set(),
  openItem: null,
  exGroup: 'Все',
  exQuery: '',
  week: 1, // открытая неделя на экране итогов
  focus: null, // селектор, на который поставить фокус после отрисовки
};

/* ---------------------------------------------------------------------
   Экран «Цикл»
   --------------------------------------------------------------------- */

function renderCycle() {
  const head = screenHead('Мой цикл', todayLabel());
  const cycle = activeCycle();
  if (!cycle) {
    return head + emptyState(
      ICONS.cycle,
      'Цикла пока нет',
      'Составьте свой план: название цикла, тренировочные дни и упражнения с подходами и весом.',
      '<a class="btn" href="#plan">Составить план</a>',
    );
  }

  const progress = cycleProgress(cycle);
  const days = daysOf(cycle.id);
  const todayIdx = weekdayIndex(new Date());
  const totalItems = days.reduce((sum, d) => sum + d.item_count, 0);

  const status = progress.state === 'upcoming'
    ? `Старт через ${progress.daysLeft} ${plural(progress.daysLeft, 'день', 'дня', 'дней')}`
    : progress.state === 'finished'
      ? 'Цикл завершён'
      : `Неделя ${progress.week} из ${cycle.weeks}`;

  const bar = Array.from({ length: cycle.weeks }, (_, i) => {
    let cls = 'week-bar__seg';
    if (progress.state === 'finished' || i < progress.week - 1) cls += ' is-done';
    else if (progress.state === 'active' && i === progress.week - 1) cls += ' is-current';
    return `<span class="${cls}"></span>`;
  }).join('');

  const strip = WEEKDAYS.map((wd, i) => {
    const day = days.find((d) => d.weekday === i);
    const classes = ['week-day'];
    if (day) classes.push('has-training');
    if (i === todayIdx) classes.push('is-today');
    const tag = day ? esc(day.name || `День ${days.indexOf(day) + 1}`) : '—';
    return `<div class="${classes.join(' ')}"><span>${wd}</span><b>${tag}</b></div>`;
  }).join('');

  return `
    ${head}
    <section class="card">
      <div class="row-between">
        <div class="cycle-name">${esc(cycle.name)}</div>
        <div class="muted small">${status}</div>
      </div>
      <div class="week-bar" style="--weeks: ${cycle.weeks}">${bar}</div>
      <div class="stats">
        <div class="stat"><span>Тренировочных дней</span><b>${days.length}</b></div>
        <div class="stat"><span>Упражнений в плане</span><b>${totalItems}</b></div>
      </div>
      ${cycle.comment ? `
        <div class="comment">
          <span>Комментарий</span>
          <p>${esc(cycle.comment)}</p>
        </div>` : ''}
    </section>

    <section class="stack">
      <div class="section-label">Эта неделя</div>
      <div class="week-strip">${strip}</div>
    </section>

    ${renderTodayCard(days, todayIdx)}
    ${renderCheckinCard(cycle)}
    ${renderWeeksList(cycle)}`;
}

// Итоги текущей недели: что уже внесено и кнопка перехода.
function renderCheckinCard(cycle) {
  const week = checkinWeek(cycle);
  const c = checkinOf(cycle.id, week);
  const photoCount = one('SELECT COUNT(*) AS n FROM photos WHERE cycle_id = ? AND week = ?', [cycle.id, week]).n;
  const checks = [
    ['Вес', c?.body_weight != null],
    ['Замеры', !!c && MEASUREMENTS.some(([col]) => c[col] != null)],
    ['Результаты', !!c?.results],
  ];
  if (isPhotoWeek(week)) checks.push([`Фото ${photoCount}/${POSES.length}`, photoCount >= POSES.length]);
  const allDone = checks.every(([, done]) => done);

  let trend = '';
  const first = one(
    'SELECT week, body_weight FROM checkins WHERE cycle_id = ? AND body_weight IS NOT NULL ORDER BY week LIMIT 1',
    [cycle.id],
  );
  if (c?.body_weight != null && first && first.week < week) {
    const diff = Math.round((c.body_weight - first.body_weight) * 10) / 10;
    const sign = diff > 0 ? '+' : diff < 0 ? '−' : '±';
    trend = `Вес ${formatNum(c.body_weight)} кг · ${sign}${formatNum(Math.abs(diff))} кг с недели ${first.week}`;
  }

  return `
    <section class="card card--outlined">
      <div class="row-between row-between--center">
        <div>
          <div class="muted small">Итоги недели · ${weekRange(cycle, week)}</div>
          <div class="today-title">Неделя ${week}</div>
        </div>
        ${isPhotoWeek(week) ? `<span class="badge">${ICONS.camera}Фото-неделя</span>` : ''}
      </div>
      <div class="checks">
        ${checks.map(([label, done]) => `<span class="check ${done ? 'is-done' : ''}">${done ? ICONS.check : ''}${label}</span>`).join('')}
      </div>
      ${trend ? `<div class="muted">${trend}</div>` : ''}
      <a class="btn btn--block ${allDone ? 'btn--secondary' : ''}" href="#week/${week}">${allDone ? 'Открыть неделю' : 'Внести итоги недели'}</a>
    </section>`;
}

function renderWeeksList(cycle) {
  const current = checkinWeek(cycle);
  const checkins = new Map(all('SELECT * FROM checkins WHERE cycle_id = ?', [cycle.id]).map((c) => [c.week, c]));
  const photoCounts = new Map(
    all('SELECT week, COUNT(*) AS n FROM photos WHERE cycle_id = ? GROUP BY week', [cycle.id]).map((r) => [r.week, r.n]),
  );

  const rows = Array.from({ length: cycle.weeks }, (_, i) => {
    const week = i + 1;
    const c = checkins.get(week);
    const photos = photoCounts.get(week) || 0;
    const parts = [];
    if (c?.body_weight != null) parts.push(`${formatNum(c.body_weight)} кг`);
    if (c?.waist != null) parts.push(`талия ${formatNum(c.waist)}`);
    if (photos) parts.push(`${photos} фото`);
    const summary = parts.length ? parts.join(' · ') : week > current ? 'впереди' : 'нет данных';
    const camera = isPhotoWeek(week) ? `<span class="camera" role="img" aria-label="Фото-неделя">${ICONS.camera}</span>` : '';
    const inner = `
      <div class="grow">
        <div class="title">Неделя ${week}${week === current ? ' · сейчас' : ''}</div>
        <div class="meta">${weekRange(cycle, week)} · ${summary}</div>
      </div>
      ${camera}`;
    return week > current
      ? `<li class="list-item is-future">${inner}</li>`
      : `<li><a class="list-item" href="#week/${week}">${inner}${ICONS.next}</a></li>`;
  }).join('');

  return `
    <section class="stack">
      <div class="section-label">Все недели</div>
      <ul class="list">${rows}</ul>
    </section>`;
}

/* ---------------------------------------------------------------------
   Экран «Неделя N»: вес, замеры, результаты, фото
   --------------------------------------------------------------------- */

function renderWeek() {
  const cycle = activeCycle();
  if (!cycle) {
    return screenHead('Итоги недели') + emptyState(ICONS.cycle, 'Цикла пока нет', 'Сначала составьте план во вкладке «План».', '<a class="btn" href="#plan">Составить план</a>');
  }
  const week = Math.min(Math.max(ui.week, 1), cycle.weeks);
  ui.week = week;
  const c = checkinOf(cycle.id, week) ?? {};
  const prev = previousValues(cycle.id, week);
  const photos = new Map(all('SELECT * FROM photos WHERE cycle_id = ? AND week = ?', [cycle.id, week]).map((p) => [p.pose, p]));
  const photoWeeks = Array.from({ length: cycle.weeks }, (_, i) => i + 1).filter(isPhotoWeek).join(', ');

  const numberInput = (col, unit) => `
    <span class="input-unit">
      <input data-field="checkin" data-col="${col}" type="text" inputmode="decimal" value="${formatNum(c[col])}" placeholder="—" autocomplete="off">
      <span>${unit}</span>
    </span>`;

  const measures = MEASUREMENTS.map(([col, label]) => `
    <label class="field">${label}
      ${numberInput(col, 'см')}
      <span class="delta" data-delta="${col}">${deltaText(c[col], prev[col], 'см')}</span>
    </label>`).join('');

  return `
    <header class="screen-head screen-head--back">
      <a class="icon-btn" href="#cycle" aria-label="Назад к циклу">${ICONS.back}</a>
      <div class="grow">
        <div class="eyebrow">${esc(cycle.name)} · ${weekRange(cycle, week)}</div>
        <h1>Неделя ${week}</h1>
      </div>
    </header>
    <nav class="week-nav" aria-label="Другие недели">
      ${week > 1 ? `<a class="link-btn" href="#week/${week - 1}">← Неделя ${week - 1}</a>` : '<span></span>'}
      ${week < cycle.weeks ? `<a class="link-btn" href="#week/${week + 1}">Неделя ${week + 1} →</a>` : ''}
    </nav>

    <section class="card">
      <label class="field">Вес тела
        ${numberInput('body_weight', 'кг')}
        <span class="delta" data-delta="body_weight">${deltaText(c.body_weight, prev.body_weight, 'кг', true)}</span>
      </label>
    </section>

    <section class="card">
      <div class="card-title">Замеры</div>
      <div class="measure-grid">${measures}</div>
    </section>

    <section class="card">
      <label class="field">Результаты недели
        <textarea data-field="checkin" data-col="results" rows="3" maxlength="2000" placeholder="Рабочие веса, рекорды, самочувствие, сон…">${esc(c.results)}</textarea>
      </label>
    </section>

    <section class="card">
      <div class="row-between row-between--center">
        <div class="card-title">Фото</div>
        ${isPhotoWeek(week) ? `<span class="badge">${ICONS.camera}Фото-неделя</span>` : '<span class="muted small">по желанию</span>'}
      </div>
      <div class="photo-grid">
        ${POSES.map(([pose, label]) => photoSlot(pose, label, photos.get(pose), week)).join('')}
      </div>
      <p class="muted small lead">Фото раз в 2 недели: недели ${photoWeeks}. Снимайте при одном свете и в одной позе — так легче сравнивать.</p>
    </section>`;
}

function photoSlot(pose, label, photo, week) {
  if (photo) {
    return `
      <button type="button" class="photo-slot is-filled" data-action="open-photo" data-pose="${pose}">
        <img data-photo-key="${esc(photo.blob_key)}" alt="${label}, неделя ${week}">
        <span class="photo-slot__label">${label}</span>
      </button>`;
  }
  return `
    <label class="photo-slot">
      ${ICONS.plus}
      <span class="photo-slot__label">${label}</span>
      <input class="sr-only" type="file" accept="image/*" data-photo-input data-pose="${pose}" data-week="${week}">
    </label>`;
}

function refreshDelta(cycleId, col, value) {
  const el = view.querySelector(`[data-delta="${col}"]`);
  if (!el) return;
  const prev = previousValues(cycleId, ui.week)[col];
  el.textContent = col === 'body_weight' ? deltaText(value, prev, 'кг', true) : deltaText(value, prev, 'см');
}

function renderTodayCard(days, todayIdx) {
  if (!days.length) {
    return emptyState(ICONS.plan, 'В плане пока нет дней', 'Добавьте тренировочные дни и упражнения во вкладке «План».', '<a class="btn" href="#plan">Открыть план</a>');
  }
  const day = days.find((d) => d.weekday === todayIdx);
  if (!day) {
    const next = [1, 2, 3, 4, 5, 6]
      .map((offset) => ({ offset, day: days.find((d) => d.weekday === (todayIdx + offset) % 7) }))
      .find((x) => x.day);
    const nextText = next
      ? `Следующая: ${esc(next.day.name || 'тренировка')}, ${WEEKDAYS[(todayIdx + next.offset) % 7].toLowerCase()}`
      : 'Привяжите дни плана к дням недели, чтобы видеть расписание.';
    return `
      <section class="card card--outlined">
        <div class="muted small">Сегодня</div>
        <div class="today-title">Отдых</div>
        <div class="muted">${nextText}</div>
      </section>`;
  }

  const items = itemsOf(day.id);
  const shown = items.slice(0, 4).map((it) => `
    <li><span>${esc(it.exercise_name)}</span><span class="muted">${planLine(it)}</span></li>`).join('');
  const more = items.length > 4
    ? `<li class="muted">+ ещё ${items.length - 4} ${plural(items.length - 4, 'упражнение', 'упражнения', 'упражнений')}</li>`
    : '';

  return `
    <section class="card card--outlined">
      <div>
        <div class="muted small">Сегодня · День ${days.indexOf(day) + 1}</div>
        <div class="today-title">${esc(day.name || 'Тренировка')}</div>
      </div>
      ${items.length ? `<ul class="today-list">${shown}${more}</ul>` : '<p class="muted">В этом дне пока нет упражнений.</p>'}
      <button class="btn btn--block" data-action="start-workout">Начать тренировку</button>
    </section>`;
}

/* ---------------------------------------------------------------------
   Экран «Мой план»
   --------------------------------------------------------------------- */

function renderPlan() {
  const cycle = activeCycle();
  if (!cycle) return renderNewCycleForm();

  const days = daysOf(cycle.id);
  const names = all('SELECT name FROM exercises ORDER BY name').map((e) => `<option value="${esc(e.name)}"></option>`).join('');

  return `
    ${screenHead('Мой план', 'Изменения сохраняются сразу')}

    <section class="card">
      <div class="form-grid">
        <label class="field field--wide">Название цикла
          <input data-field="cycle-name" type="text" maxlength="60" value="${esc(cycle.name)}" autocomplete="off">
        </label>
        <label class="field">Недель
          <input data-field="cycle-weeks" type="number" inputmode="numeric" min="1" max="52" value="${cycle.weeks}">
        </label>
        <label class="field field--full">Начало цикла
          <input data-field="cycle-start" type="date" value="${esc(cycle.start_date)}">
        </label>
      </div>
    </section>

    <section class="card">
      <label class="field">Комментарий к плану
        <textarea data-field="cycle-comment" rows="3" maxlength="1000" placeholder="Цель цикла, на что обратить внимание, самочувствие…">${esc(cycle.comment)}</textarea>
      </label>
    </section>

    <div class="section-label">Дни · ${days.length}</div>
    ${days.length ? days.map((d, i) => renderDay(d, i, days.length)).join('') : '<p class="muted">Добавьте первый тренировочный день.</p>'}
    <button class="btn btn--ghost btn--block" data-action="add-day">+ Добавить день</button>

    <datalist id="exercise-names">${names}</datalist>`;
}

function renderNewCycleForm() {
  return `
    ${screenHead('Мой план', 'Новый цикл')}
    <form class="card" data-form="create-cycle">
      <p class="muted lead">Задайте цикл, затем добавьте тренировочные дни и упражнения.</p>
      <div class="form-grid">
        <label class="field field--wide">Название цикла
          <input name="name" type="text" maxlength="60" placeholder="Например: Осень, сила" required autocomplete="off">
        </label>
        <label class="field">Недель
          <input name="weeks" type="number" inputmode="numeric" min="1" max="52" value="8" required>
        </label>
        <label class="field field--full">Начало цикла
          <input name="start" type="date" value="${isoDate(mondayOf(new Date()))}" required>
        </label>
      </div>
      <button class="btn btn--block" type="submit">Создать цикл</button>
    </form>`;
}

function daySummaryMeta(day, itemCount) {
  const parts = [`${itemCount} упр.`];
  if (day.weekday != null) parts.push(WEEKDAYS[day.weekday].toLowerCase());
  return parts.join(' · ');
}

function renderDay(day, index, total) {
  const items = itemsOf(day.id);
  const open = ui.openDays.has(day.id);
  const weekdayOptions = ['<option value="">—</option>']
    .concat(WEEKDAYS.map((wd, i) => `<option value="${i}" ${day.weekday === i ? 'selected' : ''}>${wd}</option>`))
    .join('');

  return `
    <details class="day card card--outlined" data-day="${day.id}" ${open ? 'open' : ''}>
      <summary class="day__summary">
        <span class="grow">
          <span class="day__title" data-role="day-title">День ${index + 1} · ${esc(day.name || 'Без названия')}</span>
          <span class="meta" data-role="day-meta">${daySummaryMeta(day, items.length)}</span>
        </span>
        ${ICONS.chevron}
      </summary>

      <div class="day__body">
        <div class="form-grid">
          <label class="field field--wide">Название дня
            <input data-field="day-name" type="text" maxlength="40" value="${esc(day.name)}" placeholder="Например: Тяга" autocomplete="off">
          </label>
          <label class="field">День недели
            <select data-field="day-weekday">${weekdayOptions}</select>
          </label>
        </div>

        ${items.length ? `
          <div class="ex-grid ex-grid--head" aria-hidden="true">
            <span>Упражнение</span><span>Подх.</span><span>Повт.</span><span>Кг</span>
          </div>
          ${items.map((it, i) => renderItem(it, i, items.length)).join('')}
        ` : '<p class="muted small">Пока нет упражнений. Добавьте первое ниже.</p>'}

        <form class="add-ex" data-form="add-exercise" data-day="${day.id}">
          <input name="exercise" type="text" list="exercise-names" placeholder="Добавить упражнение" autocomplete="off" enterkeyhint="done" aria-label="Добавить упражнение в день ${index + 1}">
          <button class="icon-btn icon-btn--accent" type="submit" aria-label="Добавить">${ICONS.plus}</button>
        </form>

        <div class="day__actions">
          <button type="button" class="link-btn" data-action="move-day" data-dir="-1" ${index === 0 ? 'disabled' : ''}>↑ Выше</button>
          <button type="button" class="link-btn" data-action="move-day" data-dir="1" ${index === total - 1 ? 'disabled' : ''}>↓ Ниже</button>
          <button type="button" class="link-btn link-btn--danger" data-action="delete-day">Удалить день</button>
        </div>
      </div>
    </details>`;
}

function renderItem(item, index, total) {
  const open = ui.openItem === item.id;
  const name = esc(item.exercise_name);
  return `
    <div class="ex-row ${open ? 'is-open' : ''}" data-item="${item.id}">
      <div class="ex-grid">
        <button type="button" class="ex-name" data-action="toggle-item" aria-expanded="${open}">${name}</button>
        <input data-field="item-sets" type="number" inputmode="numeric" min="1" max="20" value="${item.sets}" aria-label="Подходы: ${name}">
        <input data-field="item-reps" type="text" maxlength="10" value="${esc(item.reps)}" placeholder="8" autocomplete="off" aria-label="Повторы: ${name}">
        <input data-field="item-weight" type="text" inputmode="decimal" value="${formatNum(item.weight)}" placeholder="—" autocomplete="off" aria-label="Вес, кг: ${name}">
      </div>
      ${open ? `
        <div class="ex-actions">
          <button type="button" class="link-btn" data-action="move-item" data-dir="-1" ${index === 0 ? 'disabled' : ''}>↑ Выше</button>
          <button type="button" class="link-btn" data-action="move-item" data-dir="1" ${index === total - 1 ? 'disabled' : ''}>↓ Ниже</button>
          <button type="button" class="link-btn link-btn--danger" data-action="delete-item">Убрать</button>
        </div>` : ''}
    </div>`;
}

function refreshDaySummary(dayId) {
  const el = view.querySelector(`[data-day="${dayId}"]`);
  const day = one('SELECT * FROM days WHERE id = ?', [dayId]);
  if (!el || !day) return;
  const days = daysOf(day.cycle_id);
  const index = days.findIndex((d) => d.id === dayId);
  el.querySelector('[data-role="day-title"]').textContent = `День ${index + 1} · ${day.name || 'Без названия'}`;
  el.querySelector('[data-role="day-meta"]').textContent = daySummaryMeta(day, days[index].item_count);
}

/* ---------------------------------------------------------------------
   Экран «Упражнения» (каталог; выбор в план — этап 3)
   --------------------------------------------------------------------- */

function renderExercises() {
  const chips = ['Все', ...MUSCLES, 'Свои'].map((g) => `
    <button type="button" class="chip" data-action="ex-group" data-value="${g}" aria-pressed="${ui.exGroup === g}">${g}</button>`).join('');

  return `
    ${screenHead('Упражнения', 'Каталог')}
    <label class="search">
      ${ICONS.search}
      <span class="sr-only">Поиск упражнения</span>
      <input data-field="ex-query" type="search" placeholder="Поиск упражнения" value="${esc(ui.exQuery)}" autocomplete="off">
    </label>
    <div class="chips" role="group" aria-label="Группа мышц">${chips}</div>
    <ul class="list" id="ex-list">${renderExerciseList()}</ul>`;
}

function renderExerciseList() {
  const where = [];
  const params = [];
  if (ui.exGroup === 'Свои') where.push('custom = 1');
  else if (ui.exGroup !== 'Все') { where.push('muscle = ?'); params.push(ui.exGroup); }
  const rows = all(`SELECT * FROM exercises ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name`, params);

  // LOWER() в SQLite не понимает кириллицу, поэтому поиск — на стороне JS.
  const q = nameKey(ui.exQuery);
  const list = q ? rows.filter((r) => r.name_key.includes(q)) : rows;

  if (!list.length) return '<li class="muted">Ничего не найдено.</li>';
  return list.map((e) => {
    const meta = e.custom ? 'Своё упражнение' : [e.muscle, e.equipment].filter(Boolean).join(' · ');
    return `
      <li class="list-item">
        <div class="grow"><div class="title">${esc(e.name)}</div><div class="meta">${esc(meta)}</div></div>
      </li>`;
  }).join('');
}

/* ---------------------------------------------------------------------
   Экран «Дневник» (запись тренировок — этап 4)
   --------------------------------------------------------------------- */

function renderLog() {
  return screenHead('Дневник') + emptyState(
    ICONS.log,
    'Записей пока нет',
    'Здесь появятся ваши тренировки: фактический вес и повторы по каждому подходу.',
  );
}

/* ---------------------------------------------------------------------
   Маршрутизация и отрисовка
   --------------------------------------------------------------------- */

const view = document.getElementById('view');
const SCREENS = { cycle: renderCycle, week: renderWeek, plan: renderPlan, exercises: renderExercises, log: renderLog };
const SCREEN_TAB = { week: 'cycle' }; // экран → подсвеченная вкладка

// Поле комментария растёт вместе с текстом.
function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + 2}px`;
}

function render() {
  view.innerHTML = SCREENS[ui.screen]();
  view.querySelectorAll('textarea').forEach(autoGrow);
  hydratePhotos(view);
  if (ui.focus) {
    view.querySelector(ui.focus)?.focus();
    ui.focus = null;
  }
}

function route() {
  const [name, arg] = location.hash.slice(1).split('/');
  ui.screen = SCREENS[name] ? name : 'cycle';
  if (ui.screen === 'week') ui.week = Number(arg) || 1;
  const tab = SCREEN_TAB[ui.screen] ?? ui.screen;
  document.querySelectorAll('.tabbar a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  render();
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);

/* ---------------------------------------------------------------------
   События
   --------------------------------------------------------------------- */

const closestId = (el, attr) => Number(el.closest(`[data-${attr}]`)?.dataset[attr]);

view.addEventListener('input', (e) => {
  const el = e.target;
  const field = el.dataset.field;
  if (!field) return;
  const cycle = activeCycle();

  switch (field) {
    case 'cycle-name': {
      const name = el.value.trim();
      if (name) run('UPDATE cycles SET name = ? WHERE id = ?', [name, cycle.id]);
      break;
    }
    case 'cycle-weeks': {
      const weeks = parseIntInRange(el.value, 1, 52);
      if (weeks) run('UPDATE cycles SET weeks = ? WHERE id = ?', [weeks, cycle.id]);
      break;
    }
    case 'cycle-start':
      if (/^\d{4}-\d{2}-\d{2}$/.test(el.value)) run('UPDATE cycles SET start_date = ? WHERE id = ?', [el.value, cycle.id]);
      break;
    case 'cycle-comment':
      run('UPDATE cycles SET comment = ? WHERE id = ?', [el.value.trim(), cycle.id]);
      autoGrow(el);
      break;
    case 'checkin': {
      const col = el.dataset.col;
      if (col === 'results') {
        saveCheckinField(cycle.id, ui.week, col, el.value.trim());
        autoGrow(el);
      } else {
        const value = parseWeight(el.value);
        saveCheckinField(cycle.id, ui.week, col, value);
        refreshDelta(cycle.id, col, value);
      }
      break;
    }
    case 'day-name': {
      const dayId = closestId(el, 'day');
      run('UPDATE days SET name = ? WHERE id = ?', [el.value.trim(), dayId]);
      refreshDaySummary(dayId);
      break;
    }
    case 'day-weekday': {
      const dayId = closestId(el, 'day');
      run('UPDATE days SET weekday = ? WHERE id = ?', [el.value === '' ? null : Number(el.value), dayId]);
      refreshDaySummary(dayId);
      break;
    }
    case 'item-sets': {
      const sets = parseIntInRange(el.value, 1, 20);
      if (sets) run('UPDATE day_exercises SET sets = ? WHERE id = ?', [sets, closestId(el, 'item')]);
      break;
    }
    case 'item-reps':
      run('UPDATE day_exercises SET reps = ? WHERE id = ?', [el.value.trim(), closestId(el, 'item')]);
      break;
    case 'item-weight':
      run('UPDATE day_exercises SET weight = ? WHERE id = ?', [parseWeight(el.value), closestId(el, 'item')]);
      break;
    case 'ex-query':
      ui.exQuery = el.value;
      document.getElementById('ex-list').innerHTML = renderExerciseList();
      break;
  }
});

// После ввода приводим поле к тому, что реально записано в базу.
view.addEventListener('change', (e) => {
  const el = e.target;
  const field = el.dataset.field;
  if (field === 'cycle-name') el.value = activeCycle().name;
  if (field === 'cycle-weeks') el.value = activeCycle().weeks;
  if (field === 'cycle-start') el.value = activeCycle().start_date;
  if (field === 'item-sets' || field === 'item-weight') {
    const item = one('SELECT sets, weight FROM day_exercises WHERE id = ?', [closestId(el, 'item')]);
    el.value = field === 'item-sets' ? item.sets : formatNum(item.weight);
  }
  if (field === 'checkin' && el.dataset.col !== 'results') {
    el.value = formatNum(checkinOf(activeCycle().id, ui.week)?.[el.dataset.col]);
  }
});

// Событие toggle у <details> не всплывает — ловим на погружении.
view.addEventListener('toggle', (e) => {
  const details = e.target;
  if (!details.matches?.('details[data-day]')) return;
  const id = Number(details.dataset.day);
  if (details.open) ui.openDays.add(id);
  else ui.openDays.delete(id);
}, true);

view.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.disabled) return;

  switch (btn.dataset.action) {
    case 'add-day': {
      const cycle = activeCycle();
      const id = insert('INSERT INTO days (cycle_id, name, position) VALUES (?, ?, ?)', [cycle.id, '', nextPosition('days', 'cycle_id', cycle.id)]);
      ui.openDays.add(id);
      ui.focus = `[data-day="${id}"] [data-field="day-name"]`;
      render();
      break;
    }
    case 'delete-day': {
      const dayId = closestId(btn, 'day');
      const day = one('SELECT name FROM days WHERE id = ?', [dayId]);
      if (!confirm(`Удалить день «${day.name || 'Без названия'}» вместе с упражнениями?`)) return;
      tx(() => {
        db.run('DELETE FROM day_exercises WHERE day_id = ?', [dayId]);
        db.run('DELETE FROM days WHERE id = ?', [dayId]);
      });
      ui.openDays.delete(dayId);
      render();
      toast('День удалён');
      break;
    }
    case 'move-day':
      swapPosition('days', 'cycle_id', closestId(btn, 'day'), Number(btn.dataset.dir));
      render();
      break;
    case 'toggle-item': {
      const id = closestId(btn, 'item');
      ui.openItem = ui.openItem === id ? null : id;
      render();
      break;
    }
    case 'move-item':
      swapPosition('day_exercises', 'day_id', closestId(btn, 'item'), Number(btn.dataset.dir));
      render();
      break;
    case 'delete-item':
      run('DELETE FROM day_exercises WHERE id = ?', [closestId(btn, 'item')]);
      ui.openItem = null;
      render();
      break;
    case 'ex-group':
      ui.exGroup = btn.dataset.value;
      render();
      break;
    case 'start-workout':
      toast('Запись тренировки — на следующем этапе');
      break;
    case 'open-photo':
      openViewer(btn.dataset.pose);
      break;
  }
});

// Выбор фото — и в слотах на экране недели, и кнопка «Заменить» в просмотре.
document.addEventListener('change', async (e) => {
  const input = e.target;
  if (!input.matches?.('[data-photo-input]')) return;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const week = Number(input.dataset.week);
  const pose = input.dataset.pose;
  toast('Сохраняю фото…');
  try {
    await savePhoto(activeCycle().id, week, pose, file);
    closeViewer();
    if (ui.screen === 'week') render();
    toast('Фото сохранено');
  } catch (err) {
    console.error(err);
    toast('Не удалось открыть фото');
  }
});

/* ---------------------------------------------------------------------
   Просмотр фото
   --------------------------------------------------------------------- */

const viewer = document.getElementById('photo-viewer');

function openViewer(pose) {
  const photo = photoOf(activeCycle().id, ui.week, pose);
  if (!photo) return;
  const label = POSES.find(([p]) => p === pose)[1];
  viewer.dataset.pose = pose;
  viewer.querySelector('[data-role="viewer-title"]').textContent = `${label} · неделя ${ui.week}`;
  const img = viewer.querySelector('img');
  img.removeAttribute('src');
  img.alt = `${label}, неделя ${ui.week}`;
  img.dataset.photoKey = photo.blob_key;
  const input = viewer.querySelector('[data-photo-input]');
  input.dataset.pose = pose;
  input.dataset.week = ui.week;
  hydratePhotos(viewer);
  viewer.showModal();
}

function closeViewer() {
  if (viewer.open) viewer.close();
}

viewer.addEventListener('click', async (e) => {
  const action = e.target.closest('[data-viewer]')?.dataset.viewer;
  if (action === 'close') closeViewer();
  if (action === 'delete') {
    if (!confirm('Удалить это фото?')) return;
    await deletePhoto(activeCycle().id, ui.week, viewer.dataset.pose);
    closeViewer();
    render();
    toast('Фото удалено');
  }
});

view.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;

  if (form.dataset.form === 'create-cycle') {
    const name = form.elements.name.value.trim();
    const weeks = parseIntInRange(form.elements.weeks.value, 1, 52);
    const start = form.elements.start.value;
    if (!name || !weeks || !start) {
      toast('Заполните название, недели и дату начала');
      return;
    }
    let dayId;
    tx(() => {
      db.run('INSERT INTO cycles (name, weeks, start_date) VALUES (?, ?, ?)', [name, weeks, start]);
      const cycleId = one('SELECT last_insert_rowid() AS id').id;
      db.run('INSERT INTO days (cycle_id, name, position) VALUES (?, ?, 1)', [cycleId, '']);
      dayId = one('SELECT last_insert_rowid() AS id').id;
    });
    ui.openDays.add(dayId);
    ui.focus = `[data-day="${dayId}"] [data-field="day-name"]`;
    render();
    toast('Цикл создан');
    return;
  }

  if (form.dataset.form === 'add-exercise') {
    const dayId = Number(form.dataset.day);
    const name = capitalize(form.elements.exercise.value.trim().replace(/\s+/g, ' '));
    if (!name) return;
    let exercise = exerciseByName(name);
    tx(() => {
      if (!exercise) {
        db.run('INSERT INTO exercises (name, name_key, custom) VALUES (?, ?, 1)', [name, nameKey(name)]);
        exercise = { id: one('SELECT last_insert_rowid() AS id').id };
      }
      db.run(
        'INSERT INTO day_exercises (day_id, exercise_id, position) VALUES (?, ?, ?)',
        [dayId, exercise.id, nextPosition('day_exercises', 'day_id', dayId)],
      );
    });
    ui.openDays.add(dayId);
    ui.focus = `[data-day="${dayId}"] .add-ex input`;
    render();
  }
});

/* ---------------------------------------------------------------------
   Запуск
   --------------------------------------------------------------------- */

async function boot() {
  view.innerHTML = '<p class="muted center">Загрузка…</p>';
  try {
    const SQL = await initSqlJs({ locateFile: (file) => SQLJS_CDN + file });
    const bytes = await idbGet(IDB_STORE, DB_FILE);
    db = bytes ? new SQL.Database(bytes) : new SQL.Database();
    db.exec('PRAGMA foreign_keys = ON');
    const before = userVersion();
    migrate();
    if (!bytes || userVersion() !== before) await flush();
    // Просим браузер не удалять данные при нехватке места.
    navigator.storage?.persist?.();
  } catch (err) {
    console.error(err);
    view.innerHTML = emptyState(
      ICONS.cycle,
      'Не удалось открыть базу',
      'При первом запуске нужен интернет, чтобы загрузить SQLite. Проверьте подключение и обновите страницу.',
      '<button class="btn" onclick="location.reload()">Обновить</button>',
    );
    return;
  }
  route();
}

boot();
