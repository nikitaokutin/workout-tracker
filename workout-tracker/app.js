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
const EQUIPMENT = ['штанга', 'гантели', 'тренажёр', 'свой вес', 'гиря', 'другое'];

const REST_DEFAULT = 120; // с, отдых между подходами по умолчанию
const REST_STEP = 15;
const REST_MAX = 600;
// Варианты отдыха для упражнения: без отдыха, 0:30–3:00 шагом 15 с, дальше 30 с и минуты.
const REST_OPTIONS = [0, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180, 210, 240, 270, 300, 360, 420, 480, 540, 600];

// Еженедельные замеры тела, см: [колонка в checkins, подпись].
// Порядок = порядок полей на экране (сетка в 2 колонки: правая и левая рука — в одном ряду).
// Колонки waist, arm, forearm остались в базе от прошлых версий, но больше не показываются.
const MEASUREMENTS = [
  ['chest', 'Грудь'],
  ['hips', 'Ягодицы'],
  ['waist_upper', 'Талия (выше)'],
  ['waist_lower', 'Талия (ниже)'],
  ['arm_right', 'Бицепс (прав.)'],
  ['arm_left', 'Бицепс (лев.)'],
  ['forearm_right', 'Предплечье (прав.)'],
  ['forearm_left', 'Предплечье (лев.)'],
  ['thigh', 'Бедро'],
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

  // 5 — тренировки: снимок плана на момент старта и фактические подходы; настройки
  (database) => {
    database.exec(`
      CREATE TABLE workouts (
        id          INTEGER PRIMARY KEY,
        cycle_id    INTEGER REFERENCES cycles(id) ON DELETE SET NULL,
        day_id      INTEGER REFERENCES days(id) ON DELETE SET NULL,
        day_name    TEXT    NOT NULL DEFAULT '',
        week        INTEGER,                         -- неделя цикла в день тренировки
        date        TEXT    NOT NULL,                -- YYYY-MM-DD
        started_at  TEXT    NOT NULL DEFAULT (datetime('now')),
        finished_at TEXT,                            -- NULL = тренировка идёт
        note        TEXT    NOT NULL DEFAULT ''
      );
      CREATE INDEX workouts_by_date ON workouts (date);

      CREATE TABLE workout_exercises (
        id          INTEGER PRIMARY KEY,
        workout_id  INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
        exercise_id INTEGER NOT NULL REFERENCES exercises(id),
        position    INTEGER NOT NULL,
        plan_sets   INTEGER,                         -- план на момент старта: правки плана
        plan_reps   TEXT    NOT NULL DEFAULT '',     -- потом не меняют историю
        plan_weight REAL,
        note        TEXT    NOT NULL DEFAULT ''
      );
      CREATE INDEX workout_exercises_by_workout ON workout_exercises (workout_id, position);
      CREATE INDEX workout_exercises_by_exercise ON workout_exercises (exercise_id);

      CREATE TABLE workout_sets (
        id                  INTEGER PRIMARY KEY,
        workout_exercise_id INTEGER NOT NULL REFERENCES workout_exercises(id) ON DELETE CASCADE,
        set_no              INTEGER NOT NULL,
        weight              REAL,                    -- кг, NULL = без веса
        reps                INTEGER,
        done                INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX workout_sets_by_exercise ON workout_sets (workout_exercise_id, set_no);

      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  },

  // 6 — тренировки показывают текущий план: связь с упражнением плана и триггер,
  // который переносит правки плана во все тренировки (факт подходов не трогается)
  (database) => {
    database.exec(`
      ALTER TABLE workout_exercises ADD COLUMN day_exercise_id INTEGER REFERENCES day_exercises(id) ON DELETE SET NULL;

      UPDATE workout_exercises SET day_exercise_id = (
        SELECT de.id FROM day_exercises de JOIN workouts w ON w.day_id = de.day_id
        WHERE w.id = workout_exercises.workout_id AND de.exercise_id = workout_exercises.exercise_id
        ORDER BY de.position LIMIT 1
      );
      UPDATE workout_exercises SET
        plan_sets   = (SELECT sets   FROM day_exercises WHERE id = day_exercise_id),
        plan_reps   = (SELECT reps   FROM day_exercises WHERE id = day_exercise_id),
        plan_weight = (SELECT weight FROM day_exercises WHERE id = day_exercise_id)
      WHERE day_exercise_id IS NOT NULL;

      CREATE INDEX workout_exercises_by_plan ON workout_exercises (day_exercise_id);

      -- Если упражнение удалят из плана, связь обнулится, а в записи останется его последний план.
      CREATE TRIGGER plan_to_workouts AFTER UPDATE OF sets, reps, weight ON day_exercises
      BEGIN
        UPDATE workout_exercises
        SET plan_sets = NEW.sets, plan_reps = NEW.reps, plan_weight = NEW.weight
        WHERE day_exercise_id = NEW.id;
      END;
    `);
  },

  // 7 — свой отдых у каждого упражнения плана (NULL = отдых по умолчанию из настроек)
  (database) => {
    database.exec(`
      ALTER TABLE day_exercises ADD COLUMN rest_seconds INTEGER;  -- с после подхода, 0 = без отдыха
      ALTER TABLE workout_exercises ADD COLUMN plan_rest INTEGER;

      DROP TRIGGER plan_to_workouts;
      CREATE TRIGGER plan_to_workouts AFTER UPDATE OF sets, reps, weight, rest_seconds ON day_exercises
      BEGIN
        UPDATE workout_exercises
        SET plan_sets = NEW.sets, plan_reps = NEW.reps, plan_weight = NEW.weight, plan_rest = NEW.rest_seconds
        WHERE day_exercise_id = NEW.id;
      END;
    `);
  },

  // 8 — бицепс и предплечье отдельно для правой и левой руки; обычная «Талия» больше не нужна.
  // Прежнее одно значение (без стороны) переносим в обе руки, чтобы не потерять историю;
  // старые колонки arm, forearm, waist не удаляем.
  (database) => {
    database.exec(`
      ALTER TABLE checkins ADD COLUMN arm_right REAL;
      ALTER TABLE checkins ADD COLUMN arm_left REAL;
      ALTER TABLE checkins ADD COLUMN forearm_right REAL;
      ALTER TABLE checkins ADD COLUMN forearm_left REAL;
      UPDATE checkins SET arm_right = arm, arm_left = arm WHERE arm IS NOT NULL;
      UPDATE checkins SET forearm_right = forearm, forearm_left = forearm WHERE forearm IS NOT NULL;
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
const idbClear = (store) => idbWrite(store, (s) => s.clear());

/* ---------------------------------------------------------------------
   Работа с SQLite
   --------------------------------------------------------------------- */

let SQL = null; // модуль sql.js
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

function exportDb() {
  const bytes = db.export();
  // export() закрывает и заново открывает базу — PRAGMA сбрасываются.
  db.exec('PRAGMA foreign_keys = ON');
  return bytes;
}

async function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const bytes = exportDb();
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

const lastId = () => one('SELECT last_insert_rowid() AS id').id;

function getSetting(key, fallback) {
  return one('SELECT value FROM settings WHERE key = ?', [key])?.value ?? fallback;
}

function setSetting(key, value) {
  run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    [key, String(value)],
  );
}

/* ---------------------------------------------------------------------
   Тренировки
   --------------------------------------------------------------------- */

function activeWorkout() {
  return one('SELECT * FROM workouts WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1');
}

function workoutExercises(workoutId) {
  return all(`
    SELECT we.*, e.name,
      (SELECT COUNT(*) FROM workout_sets s WHERE s.workout_exercise_id = we.id) AS total_sets,
      (SELECT COUNT(*) FROM workout_sets s WHERE s.workout_exercise_id = we.id AND s.done = 1) AS done_sets
    FROM workout_exercises we JOIN exercises e ON e.id = we.exercise_id
    WHERE we.workout_id = ? ORDER BY we.position, we.id`, [workoutId]);
}

function setsOf(workoutExerciseId) {
  return all('SELECT * FROM workout_sets WHERE workout_exercise_id = ? ORDER BY set_no', [workoutExerciseId]);
}

function workoutStats(workoutId) {
  return one(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(s.done), 0) AS done,
      COALESCE(SUM(CASE WHEN s.done = 1 THEN COALESCE(s.weight, 0) * COALESCE(s.reps, 0) END), 0) AS tonnage,
      (SELECT COUNT(*) FROM workout_exercises WHERE workout_id = ?) AS exercises
    FROM workout_sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id
    WHERE we.workout_id = ?`, [workoutId, workoutId]);
}

// Номер упражнения (с 1), с которого продолжать: первое с неотмеченными подходами.
function nextExerciseIndex(workoutId) {
  const list = workoutExercises(workoutId);
  const i = list.findIndex((we) => we.done_sets < we.total_sets);
  return i === -1 ? 1 : i + 1;
}

// Последний выполненный результат по упражнению — до указанной тренировки.
function lastResult(exerciseId, workout) {
  const prev = one(`
    SELECT we.id, w.date FROM workout_exercises we JOIN workouts w ON w.id = we.workout_id
    WHERE we.exercise_id = ? AND w.id <> ? AND w.finished_at IS NOT NULL
      AND (w.date < ? OR (w.date = ? AND w.id < ?))
      AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_exercise_id = we.id AND s.done = 1)
    ORDER BY w.date DESC, w.id DESC LIMIT 1`,
    [exerciseId, workout.id, workout.date, workout.date, workout.id]);
  if (!prev) return null;
  return { date: prev.date, sets: all('SELECT * FROM workout_sets WHERE workout_exercise_id = ? AND done = 1 ORDER BY set_no', [prev.id]) };
}

// Создаёт тренировку из дня плана. Упражнения тренировки связаны со строками плана:
// правки плана потом видны во всех тренировках (см. миграцию 6 и syncActiveWorkout).
function startWorkout(dayId) {
  const running = activeWorkout();
  if (running) {
    toast('Сначала завершите текущую тренировку');
    location.hash = `#workout/${running.id}/${nextExerciseIndex(running.id)}`;
    return;
  }
  const cycle = activeCycle();
  const day = one('SELECT * FROM days WHERE id = ?', [dayId]);
  const items = itemsOf(dayId);
  if (!day || !items.length) {
    toast('В этом дне пока нет упражнений');
    return;
  }
  const progress = cycleProgress(cycle);
  let workoutId;
  tx(() => {
    db.run(
      'INSERT INTO workouts (cycle_id, day_id, day_name, week, date) VALUES (?, ?, ?, ?, ?)',
      [cycle.id, day.id, day.name, progress.state === 'active' ? progress.week : null, isoDate(new Date())],
    );
    workoutId = lastId();
    items.forEach((it, i) => {
      db.run(
        `INSERT INTO workout_exercises (workout_id, exercise_id, day_exercise_id, position, plan_sets, plan_reps, plan_weight, plan_rest)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [workoutId, it.exercise_id, it.id, i + 1, it.sets, it.reps, it.weight, it.rest_seconds],
      );
      const weId = lastId();
      for (let n = 1; n <= it.sets; n++) db.run('INSERT INTO workout_sets (workout_exercise_id, set_no) VALUES (?, ?)', [weId, n]);
    });
  });
  location.hash = `#workout/${workoutId}/1`;
}

// Идущая тренировка повторяет свой день плана: новые упражнения добавляются, убранные
// из плана исчезают (если по ним ничего не записано), порядок и число подходов — как в плане.
// Вес и повторы плана во всех тренировках обновляет триггер plan_to_workouts.
function syncActiveWorkout() {
  const w = activeWorkout();
  if (!w?.day_id) return;
  const items = itemsOf(w.day_id);
  const inPlan = (we) => items.some((it) => it.id === we.day_exercise_id);
  const hasData = (weId) => one(
    'SELECT COUNT(*) AS n FROM workout_sets WHERE workout_exercise_id = ? AND (done = 1 OR weight IS NOT NULL OR reps IS NOT NULL)',
    [weId],
  ).n > 0;

  tx(() => {
    const kept = [];
    for (const we of all('SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY position', [w.id])) {
      if (inPlan(we) || hasData(we.id)) {
        kept.push(we);
      } else {
        db.run('DELETE FROM workout_sets WHERE workout_exercise_id = ?', [we.id]);
        db.run('DELETE FROM workout_exercises WHERE id = ?', [we.id]);
      }
    }
    // Убранные из плана, но уже начатые упражнения — в конец.
    let position = items.length;
    for (const we of kept.filter((k) => !inPlan(k))) {
      db.run('UPDATE workout_exercises SET position = ? WHERE id = ?', [++position, we.id]);
    }
    items.forEach((it, i) => {
      let weId = kept.find((k) => k.day_exercise_id === it.id)?.id;
      if (weId) {
        db.run('UPDATE workout_exercises SET position = ? WHERE id = ?', [i + 1, weId]);
      } else {
        db.run(
          `INSERT INTO workout_exercises (workout_id, exercise_id, day_exercise_id, position, plan_sets, plan_reps, plan_weight, plan_rest)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [w.id, it.exercise_id, it.id, i + 1, it.sets, it.reps, it.weight, it.rest_seconds],
        );
        weId = lastId();
      }
      const { n, last } = one('SELECT COUNT(*) AS n, COALESCE(MAX(set_no), 0) AS last FROM workout_sets WHERE workout_exercise_id = ?', [weId]);
      for (let k = 1; k <= it.sets - n; k++) {
        db.run('INSERT INTO workout_sets (workout_exercise_id, set_no) VALUES (?, ?)', [weId, last + k]);
      }
      // Пустые подходы сверх плана убираем; отмеченные и заполненные остаются.
      db.run(
        'DELETE FROM workout_sets WHERE workout_exercise_id = ? AND set_no > ? AND done = 0 AND weight IS NULL AND reps IS NULL',
        [weId, it.sets],
      );
    });
  });
}

function deleteWorkout(workoutId) {
  tx(() => {
    db.run(`DELETE FROM workout_sets WHERE workout_exercise_id IN
            (SELECT id FROM workout_exercises WHERE workout_id = ?)`, [workoutId]);
    db.run('DELETE FROM workout_exercises WHERE workout_id = ?', [workoutId]);
    db.run('DELETE FROM workouts WHERE id = ?', [workoutId]);
  });
}

// Сколько тренировок стояло в расписании с начала цикла по сегодня и сколько сделано.
function cycleStats(cycle, days) {
  const done = one('SELECT COUNT(*) AS n FROM workouts WHERE cycle_id = ? AND finished_at IS NOT NULL', [cycle.id]).n;
  const start = parseIso(cycle.start_date);
  const end = new Date(start);
  end.setDate(end.getDate() + cycle.weeks * 7 - 1);
  const today = startOfDay(new Date());
  const last = today < end ? today : end;
  const scheduled = days.filter((d) => d.weekday != null && d.item_count > 0).map((d) => d.weekday);
  let planned = 0;
  for (let d = new Date(start); d <= last; d.setDate(d.getDate() + 1)) {
    planned += scheduled.filter((w) => w === weekdayIndex(d)).length;
  }
  const sets = one(`
    SELECT COUNT(*) AS total, COALESCE(SUM(s.done), 0) AS done
    FROM workout_sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN workouts w ON w.id = we.workout_id
    WHERE w.cycle_id = ? AND w.finished_at IS NOT NULL`, [cycle.id]);
  return { done, planned, setsPct: sets.total ? Math.round((sets.done / sets.total) * 100) : null };
}

/* ---------------------------------------------------------------------
   Фото: сжатие, хранение в IndexedDB, показ
   --------------------------------------------------------------------- */

const photoUrls = new Map(); // blob_key → object URL

async function compressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    // onload, а не decode(): decode() может ждать отрисовки страницы.
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Не удалось открыть фото'));
      image.src = url;
    });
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
   Резервная копия: один файл SQLite — вся база плюс фото в таблице backup_photos
   --------------------------------------------------------------------- */

function rowsOf(database, sql, params = []) {
  const stmt = database.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}

async function buildBackup() {
  await flush();
  const copy = new SQL.Database(exportDb());
  try {
    copy.exec(`
      CREATE TABLE backup_photos (blob_key TEXT PRIMARY KEY, data BLOB NOT NULL);
      CREATE TABLE backup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    for (const { blob_key: key } of all('SELECT blob_key FROM photos')) {
      const blob = await idbGet(PHOTO_STORE, key);
      if (blob) copy.run('INSERT INTO backup_photos VALUES (?, ?)', [key, new Uint8Array(await blob.arrayBuffer())]);
    }
    copy.run('INSERT INTO backup_meta VALUES (?, ?)', ['created_at', new Date().toISOString()]);
    return new File([copy.export()], `trenirovki-${isoDate(new Date())}.sqlite`, { type: 'application/x-sqlite3' });
  } finally {
    copy.close();
  }
}

// Отдаёт файл: на iPhone — меню «Поделиться» (Сохранить в «Файлы», iCloud, Telegram…),
// иначе — обычное скачивание.
async function shareBackup(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Резервная копия тренировок' });
      return true;
    } catch (err) {
      if (err.name === 'AbortError') return false;
      console.warn(err); // NotAllowedError и т. п. — пробуем скачивание
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}

async function restoreBackup(file) {
  let incoming;
  try {
    incoming = new SQL.Database(new Uint8Array(await file.arrayBuffer()));
    rowsOf(incoming, 'SELECT COUNT(*) AS n FROM cycles');
  } catch {
    incoming?.close();
    throw new Error('Это не резервная копия трекера');
  }
  const version = rowsOf(incoming, 'PRAGMA user_version')[0].user_version;
  if (version > MIGRATIONS.length) {
    incoming.close();
    throw new Error('Копия сделана в более новой версии приложения — обновите приложение');
  }
  const tables = new Set(rowsOf(incoming, "SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name));
  const created = tables.has('backup_meta')
    ? rowsOf(incoming, "SELECT value FROM backup_meta WHERE key = 'created_at'")[0]?.value
    : null;
  const when = created ? new Date(created).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : 'неизвестной даты';
  if (!confirm(`Заменить все текущие данные копией от ${when}? Текущие план, тренировки, замеры и фото будут удалены.`)) {
    incoming.close();
    return false;
  }

  const photos = tables.has('backup_photos') ? rowsOf(incoming, 'SELECT blob_key, data FROM backup_photos') : [];
  await idbClear(PHOTO_STORE);
  for (const p of photos) await idbPut(PHOTO_STORE, p.blob_key, new Blob([p.data], { type: 'image/jpeg' }));
  incoming.exec('DROP TABLE IF EXISTS backup_photos; DROP TABLE IF EXISTS backup_meta;');

  for (const url of photoUrls.values()) URL.revokeObjectURL(url);
  photoUrls.clear();
  stopRest();
  db.close();
  db = incoming;
  db.exec('PRAGMA foreign_keys = ON');
  migrate();
  await flush();
  return true;
}

const formatBytes = (n) => (n >= 1024 * 1024 ? `${formatNum(Math.round(n / 1024 / 102.4) / 10)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);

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

// datetime('now') в SQLite — UTC без пояса: «2026-10-16 08:45:40».
const sqlTime = (value) => new Date(`${value.replace(' ', 'T')}Z`);
const timeOf = (value) => sqlTime(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const formatClock = (sec) => `${Math.floor(sec / 60)}:${pad(sec % 60)}`;
const logDate = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
const longDate = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });

function formatTonnage(kg) {
  return kg >= 1000 ? `${formatNum(Math.round(kg / 100) / 10)} т` : `${Math.round(kg)} кг`;
}

const setText = (s) => (s.weight != null ? `${formatNum(s.weight)} × ${s.reps ?? '—'}` : `${s.reps ?? '—'} повт.`);

// «4 × 5 · 100 кг», если все подходы одинаковые, иначе «100 × 5, 100 × 5, 95 × 6».
function summarizeSets(sets) {
  if (!sets.length) return '—';
  const first = sets[0];
  if (sets.every((s) => s.weight === first.weight && s.reps === first.reps)) {
    const weight = first.weight != null ? ` · ${formatNum(first.weight)} кг` : '';
    return `${sets.length} × ${first.reps ?? '—'}${weight}`;
  }
  return sets.map(setText).join(', ');
}

// План подхода: «100 × 5» или «8–10» без веса.
function planSetText(we) {
  const reps = we.plan_reps || '—';
  return we.plan_weight != null ? `${formatNum(we.plan_weight)} × ${esc(reps)}` : esc(reps);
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
  edit: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  dumbbell: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"/></svg>',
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

function screenHead(title, eyebrow = '', action = '') {
  return `
    <header class="screen-head">
      <div>
        ${eyebrow ? `<div class="eyebrow">${eyebrow}</div>` : ''}
        <h1>${title}</h1>
      </div>
      ${action}
    </header>`;
}

const SETTINGS_LINK = `<a class="icon-btn" href="#settings" aria-label="Настройки">${'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>'}</a>`;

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
  pickDay: null, // день плана, для которого открыт каталог («Выбрать из каталога»)
  pickTarget: null, // день, выбранный в панели «Добавить в план»
  exSelected: new Set(), // отмеченные в каталоге упражнения (в порядке нажатия)
  exEdit: null, // id своего упражнения в режиме правки или 'new'
  workoutId: null,
  exIndex: 1, // номер упражнения на экране тренировки (с 1)
  backupFile: null, // готовый файл копии: «Поделиться» должно вызываться прямо из нажатия
  focus: null, // селектор, на который поставить фокус после отрисовки
};

/* ---------------------------------------------------------------------
   Экран «Цикл»
   --------------------------------------------------------------------- */

function renderCycle() {
  const head = screenHead('Мой цикл', todayLabel(), SETTINGS_LINK);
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
  const stats = cycleStats(cycle, days);

  // Сделанные на этой неделе тренировки — по датам.
  const monday = mondayOf(new Date());
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  const doneByDate = new Map(
    all('SELECT date, day_name FROM workouts WHERE finished_at IS NOT NULL AND date BETWEEN ? AND ?', [isoDate(monday), isoDate(sunday)])
      .map((w) => [w.date, w]),
  );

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
    const date = new Date(monday);
    date.setDate(date.getDate() + i);
    const done = doneByDate.get(isoDate(date));
    const day = days.find((d) => d.weekday === i);
    const classes = ['week-day'];
    if (day || done) classes.push('has-training');
    if (done) classes.push('is-done');
    if (i === todayIdx) classes.push('is-today');
    const name = done ? done.day_name : day ? day.name || `День ${days.indexOf(day) + 1}` : '';
    const tag = name ? esc(name) : done ? 'есть' : '—';
    const label = `${wd}${done ? ', сделано' : ''}`;
    return `<div class="${classes.join(' ')}" aria-label="${label}: ${tag}"><span>${wd}</span><b>${done ? ICONS.check : ''}${tag}</b></div>`;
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
        <div class="stat"><span>Тренировок по плану</span><b>${stats.done} из ${stats.planned}</b></div>
        <div class="stat"><span>Подходов выполнено</span><b>${stats.setsPct == null ? '—' : `${stats.setsPct}%`}</b></div>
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
    ${renderWeeksList(cycle)}
    ${renderBackupReminder()}`;
}

// Данные живут только в телефоне — напоминаем о копии раз в 2 недели, когда уже есть что терять.
function renderBackupReminder() {
  const hasData = one('SELECT (SELECT COUNT(*) FROM workouts) + (SELECT COUNT(*) FROM checkins) AS n').n > 0;
  if (!hasData) return '';
  const last = getSetting('last_backup_at', null);
  const days = last ? Math.floor((Date.now() - new Date(last)) / 86400000) : null;
  if (days != null && days < 14) return '';
  return `
    <a class="card card--outlined reminder" href="#settings">
      <span class="grow">
        <b>Сделайте резервную копию</b>
        <span class="muted small">${days == null ? 'Копия ещё не делалась.' : `Последняя — ${days} ${plural(days, 'день', 'дня', 'дней')} назад.`} Данные хранятся только в телефоне.</span>
      </span>
      ${ICONS.next}
    </a>`;
}

/* ---------------------------------------------------------------------
   Экран «Настройки»: установка, резервная копия, хранилище, отдых
   --------------------------------------------------------------------- */

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function renderSettings() {
  const last = getSetting('last_backup_at', null);
  const lastText = last
    ? new Date(last).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
    : 'ещё не делалась';
  const counts = one(`SELECT
    (SELECT COUNT(*) FROM workouts WHERE finished_at IS NOT NULL) AS workouts,
    (SELECT COUNT(*) FROM checkins) AS checkins,
    (SELECT COUNT(*) FROM photos) AS photos`);

  const install = isStandalone()
    ? `<p class="lead">${ICONS.check} Приложение установлено на экран «Домой» и работает без интернета.</p>`
    : `
      <ol class="steps">
        <li>Откройте этот адрес в <b>Safari</b> на iPhone.</li>
        <li>Нажмите «Поделиться» внизу экрана.</li>
        <li>Выберите «На экран „Домой“» → «Добавить».</li>
      </ol>
      <p class="muted small lead">Данные Safari и установленного приложения хранятся раздельно. Установите приложение до того, как начнёте записывать, или перенесите данные резервной копией.</p>`;

  return `
    <header class="screen-head screen-head--back">
      <a class="icon-btn" href="#cycle" aria-label="Назад к циклу">${ICONS.back}</a>
      <div class="grow"><h1>Настройки</h1></div>
    </header>

    <section class="card">
      <div class="card-title">Резервная копия</div>
      <p class="muted lead">Один файл SQLite: план, тренировки, замеры и фото. Сохраните его в «Файлы» или iCloud — из него всё восстанавливается, в том числе на новом телефоне.</p>
      <div class="kv"><span>Последняя копия</span><b>${lastText}</b></div>
      <div class="kv"><span>Сейчас в базе</span><b>${counts.workouts} трен. · ${counts.checkins} нед. · ${counts.photos} фото</b></div>
      ${ui.backupFile
        ? `<button type="button" class="btn btn--block" data-action="backup-share">Сохранить файл · ${formatBytes(ui.backupFile.size)}</button>`
        : '<button type="button" class="btn btn--block" data-action="backup-make">Создать копию</button>'}
      <label class="btn btn--ghost btn--block">Восстановить из копии
        <input class="sr-only" type="file" data-backup-input>
      </label>
    </section>

    <section class="card">
      <div class="card-title">Приложение на iPhone</div>
      ${install}
    </section>

    <section class="card">
      <div class="card-title">Отдых по умолчанию</div>
      <p class="muted small lead">Для упражнений, у которых в плане не задан свой отдых. Свой задаётся в плане: нажмите на название упражнения.</p>
      <div class="row-between row-between--center">
        <b class="big-value">${formatClock(restDefault())}</b>
        <div class="rest__actions">
          <button type="button" class="pill-btn" data-action="rest-default" data-delta="-${REST_STEP}" aria-label="Короче на ${REST_STEP} секунд">−${REST_STEP}</button>
          <button type="button" class="pill-btn" data-action="rest-default" data-delta="${REST_STEP}" aria-label="Длиннее на ${REST_STEP} секунд">+${REST_STEP}</button>
        </div>
      </div>
    </section>

    <section class="card" data-role="push-card" aria-live="polite">${renderPushCard()}</section>

    <section class="card">
      <div class="card-title">Хранилище</div>
      <div class="kv"><span>Занято</span><b data-role="storage-used">…</b></div>
      <div class="kv"><span>Защита от очистки</span><b data-role="storage-persist">…</b></div>
      <div class="kv"><span>Версия базы</span><b>${userVersion()}</b></div>
    </section>`;
}

// Карточка «Уведомления об отдыхе»: состояние зависит от телефона, разрешения и сервера.
function renderPushCard() {
  const title = '<div class="card-title">Уведомления об отдыхе</div>';
  const lead = (text) => `<p class="muted small lead">${text}</p>`;

  if (!pushSupported()) {
    return title + lead(isIos() && !isStandalone()
      ? 'Работают, когда приложение установлено на экран «Домой» (iOS 16.4 и новее). Откройте его с иконки и включите здесь.'
      : 'Этот браузер не поддерживает уведомления.');
  }
  if (isIos() && !isStandalone()) {
    return title + lead('Работают только в приложении с экрана «Домой». Откройте его с иконки и включите здесь.');
  }
  const config = pushState.config;
  if (!config) return title + lead('Проверяю сервер уведомлений…');
  if (!config.ready) {
    return title + lead(config.unavailable
      ? 'Сервер уведомлений недоступен. Проверьте интернет или откройте приложение с сайта.'
      : `Сервер уведомлений ещё не настроен. Не хватает: ${config.missing.map(esc).join(', ')}.`);
  }
  if (Notification.permission === 'denied') {
    return title + lead('Уведомления запрещены. Разрешите их: Настройки iPhone → Уведомления → Тренировки.');
  }
  if (pushSubscription()) {
    return `
      ${title}
      <p class="lead">${ICONS.check} Включены. Когда отдых закончится, придёт уведомление — даже на заблокированный экран.</p>
      <div class="form-actions">
        <button type="button" class="btn btn--secondary" data-action="push-test">Проверить</button>
        <button type="button" class="link-btn link-btn--danger" data-action="push-disable">Выключить</button>
      </div>`;
  }
  return `
    ${title}
    ${lead('Уведомление о конце отдыха придёт, даже если экран заблокирован или открыто другое приложение.')}
    <button type="button" class="btn btn--block" data-action="push-enable">Включить уведомления</button>`;
}

async function fillPushInfo() {
  const config = await pushConfig(true);
  // Ключ сервера сменился — старая подписка больше не работает: сбрасываем, карточка предложит включить заново.
  if (config.ready && config.publicKey && getSetting('push_subscription', null) && pushSupported()) {
    try {
      const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (!subscriptionMatches(subscription, config.publicKey)) {
        await subscription?.unsubscribe();
        run("DELETE FROM settings WHERE key = 'push_subscription'");
      }
    } catch (err) {
      console.warn(err);
    }
  }
  const card = view.querySelector('[data-role="push-card"]');
  if (card) card.innerHTML = renderPushCard();
}

// Размер хранилища узнаётся асинхронно — дописываем после отрисовки.
async function fillStorageInfo() {
  const used = view.querySelector('[data-role="storage-used"]');
  const persist = view.querySelector('[data-role="storage-persist"]');
  if (!used) return;
  try {
    const { usage } = await navigator.storage.estimate();
    used.textContent = formatBytes(usage);
  } catch {
    used.textContent = '—';
  }
  try {
    persist.textContent = (await navigator.storage.persisted()) ? 'включена' : 'нет — делайте копии';
  } catch {
    persist.textContent = '—';
  }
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
    if (c?.waist_lower != null) parts.push(`талия ниже ${formatNum(c.waist_lower)}`);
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
  const running = activeWorkout();
  if (running) return activeWorkoutCard(running);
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
        <a class="btn btn--secondary btn--block" href="#start">Тренировка вне расписания</a>
      </section>`;
  }

  const items = itemsOf(day.id);
  const shown = items.slice(0, 4).map((it) => `
    <li><span>${esc(it.exercise_name)}</span><span class="muted">${planLine(it)}</span></li>`).join('');
  const more = items.length > 4
    ? `<li class="muted">+ ещё ${items.length - 4} ${plural(items.length - 4, 'упражнение', 'упражнения', 'упражнений')}</li>`
    : '';
  const doneToday = one(
    'SELECT id FROM workouts WHERE finished_at IS NOT NULL AND date = ? AND day_id = ? ORDER BY id DESC LIMIT 1',
    [isoDate(new Date()), day.id],
  );

  const actions = doneToday
    ? `<a class="btn btn--secondary btn--block" href="#entry/${doneToday.id}">${ICONS.check} Сделано — открыть запись</a>
       <a class="link-btn link-btn--center" href="#start">Ещё тренировка</a>`
    : `<button class="btn btn--block" data-action="start-day" data-day-id="${day.id}" ${items.length ? '' : 'disabled'}>Начать тренировку</button>
       <a class="link-btn link-btn--center" href="#start">Другая тренировка</a>`;

  return `
    <section class="card card--outlined">
      <div>
        <div class="muted small">Сегодня · День ${days.indexOf(day) + 1}</div>
        <div class="today-title">${esc(day.name || 'Тренировка')}</div>
      </div>
      ${items.length ? `<ul class="today-list">${shown}${more}</ul>` : '<p class="muted">В этом дне пока нет упражнений.</p>'}
      ${actions}
    </section>`;
}

function activeWorkoutCard(workout) {
  const stats = workoutStats(workout.id);
  return `
    <section class="card card--outlined card--live">
      <div>
        <div class="muted small">Идёт тренировка · начата в ${timeOf(workout.started_at)}</div>
        <div class="today-title">${esc(workout.day_name || 'Тренировка')}</div>
      </div>
      <div class="muted">Подходов отмечено: ${stats.done} из ${stats.total}</div>
      <a class="btn btn--block" href="#workout/${workout.id}/${nextExerciseIndex(workout.id)}">Продолжить тренировку</a>
      <button type="button" class="link-btn link-btn--danger link-btn--center" data-action="cancel-workout" data-workout-id="${workout.id}">Отменить тренировку</button>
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
        <a class="btn btn--ghost btn--block" href="#exercises/${day.id}">Выбрать из каталога</a>

        <div class="day__actions">
          <button type="button" class="link-btn" data-action="move-day" data-dir="-1" ${index === 0 ? 'disabled' : ''}>↑ Выше</button>
          <button type="button" class="link-btn" data-action="move-day" data-dir="1" ${index === total - 1 ? 'disabled' : ''}>↓ Ниже</button>
          <button type="button" class="link-btn link-btn--danger" data-action="delete-day">Удалить день</button>
        </div>
      </div>
    </details>`;
}

// «отдых 1:30» под названием упражнения; своё время подсвечено, иначе — по умолчанию.
function restLabel(seconds) {
  if (seconds == null) return `отдых ${formatClock(restDefault())}`;
  return seconds === 0 ? 'без отдыха' : `отдых ${formatClock(seconds)}`;
}

function restSelect(field, current) {
  const options = [`<option value="" ${current == null ? 'selected' : ''}>По умолчанию (${formatClock(restDefault())})</option>`]
    .concat(REST_OPTIONS.map((s) => `<option value="${s}" ${current === s ? 'selected' : ''}>${s === 0 ? 'Без отдыха' : formatClock(s)}</option>`));
  // Время, заданное кнопками −/+15 на тренировке, может не совпасть с вариантами списка.
  if (current != null && !REST_OPTIONS.includes(current)) options.push(`<option value="${current}" selected>${formatClock(current)}</option>`);
  return `<select data-field="${field}">${options.join('')}</select>`;
}

function renderItem(item, index, total) {
  const open = ui.openItem === item.id;
  const name = esc(item.exercise_name);
  return `
    <div class="ex-row ${open ? 'is-open' : ''}" data-item="${item.id}">
      <div class="ex-grid">
        <button type="button" class="ex-name" data-action="toggle-item" aria-expanded="${open}">
          <span class="ex-name__title">${name}</span>
          <span class="ex-name__rest ${item.rest_seconds != null ? 'is-custom' : ''}">${restLabel(item.rest_seconds)}</span>
        </button>
        <input data-field="item-sets" type="number" inputmode="numeric" min="1" max="20" value="${item.sets}" aria-label="Подходы: ${name}">
        <input data-field="item-reps" type="text" maxlength="10" value="${esc(item.reps)}" placeholder="8" autocomplete="off" aria-label="Повторы: ${name}">
        <input data-field="item-weight" type="text" inputmode="decimal" value="${formatNum(item.weight)}" placeholder="—" autocomplete="off" aria-label="Вес, кг: ${name}">
      </div>
      ${open ? `
        <label class="rest-field">Отдых после подхода
          ${restSelect('item-rest', item.rest_seconds)}
        </label>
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
   Экран «Упражнения»: каталог, выбор в план, свои упражнения
   --------------------------------------------------------------------- */

const dayLabel = (day, days) => `День ${days.findIndex((d) => d.id === day.id) + 1}${day.name ? ` · ${esc(day.name)}` : ''}`;

function renderExercises() {
  const cycle = activeCycle();
  const days = cycle ? daysOf(cycle.id) : [];
  const pickDay = days.find((d) => d.id === ui.pickDay) ?? null;
  const canPick = days.length > 0;

  const chips = ['Все', ...MUSCLES, 'Свои'].map((g) => `
    <button type="button" class="chip" data-action="ex-group" data-value="${g}" aria-pressed="${ui.exGroup === g}">${g}</button>`).join('');

  const head = pickDay
    ? `
      <header class="screen-head screen-head--back">
        <a class="icon-btn" href="#plan" aria-label="Назад к плану">${ICONS.back}</a>
        <div class="grow">
          <div class="eyebrow">В ${dayLabel(pickDay, days)}</div>
          <h1>Упражнения</h1>
        </div>
      </header>`
    : screenHead('Упражнения', canPick ? 'Отметьте упражнения, чтобы добавить их в план' : 'Каталог');

  return `
    ${head}
    <label class="search">
      ${ICONS.search}
      <span class="sr-only">Поиск упражнения</span>
      <input data-field="ex-query" type="search" placeholder="Поиск упражнения" value="${esc(ui.exQuery)}" autocomplete="off">
    </label>
    ${ui.exEdit === 'new' ? renderExerciseForm(null) : '<button type="button" class="btn btn--ghost btn--block" data-action="ex-new">+ Своё упражнение</button>'}
    <div class="chips" role="group" aria-label="Группа мышц">${chips}</div>
    <ul class="list" id="ex-list">${renderExerciseList()}</ul>
    ${canPick && ui.exSelected.size ? renderPickBar(days, pickDay) : ''}`;
}

function renderExerciseList() {
  const cycle = activeCycle();
  const canPick = !!cycle && one('SELECT COUNT(*) AS n FROM days WHERE cycle_id = ?', [cycle.id]).n > 0;
  const inDay = new Set(ui.pickDay ? itemsOf(ui.pickDay).map((i) => i.exercise_id) : []);

  const where = [];
  const params = [];
  if (ui.exGroup === 'Свои') where.push('custom = 1');
  else if (ui.exGroup !== 'Все') { where.push('muscle = ?'); params.push(ui.exGroup); }
  const rows = all(`SELECT * FROM exercises ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name`, params);

  // LOWER() в SQLite не понимает кириллицу, поэтому поиск — на стороне JS.
  const q = nameKey(ui.exQuery);
  const list = q ? rows.filter((r) => r.name_key.includes(q)) : rows;

  if (!list.length) {
    const create = ui.exQuery.trim() && ui.exEdit !== 'new'
      ? `<button type="button" class="btn btn--secondary btn--block" data-action="ex-new">Создать «${esc(capitalize(ui.exQuery.trim()))}»</button>`
      : '';
    return `<li class="empty-row"><p class="muted">Ничего не найдено.</p>${create}</li>`;
  }

  return list.map((e) => {
    if (ui.exEdit === e.id) return `<li>${renderExerciseForm(e)}</li>`;
    const on = ui.exSelected.has(e.id);
    const meta = [e.custom ? 'своё' : null, e.muscle, e.equipment, inDay.has(e.id) ? 'уже в этом дне' : null]
      .filter(Boolean).join(' · ');
    return `
      <li class="list-item ${on ? 'is-selected' : ''}" data-ex="${e.id}">
        <div class="grow"><div class="title">${esc(e.name)}</div><div class="meta">${esc(meta)}</div></div>
        ${e.custom ? `<button type="button" class="icon-btn icon-btn--plain" data-action="ex-edit" aria-label="Изменить: ${esc(e.name)}">${ICONS.edit}</button>` : ''}
        ${canPick ? `<button type="button" class="toggle-btn" data-action="ex-toggle" aria-pressed="${on}" aria-label="${on ? 'Убрать' : 'Выбрать'}: ${esc(e.name)}">${on ? ICONS.check : ICONS.plus}</button>` : ''}
      </li>`;
  }).join('');
}

function renderExerciseForm(exercise) {
  const name = exercise ? exercise.name : capitalize(ui.exQuery.trim());
  const options = (list, current) => ['<option value="">—</option>']
    .concat(list.map((v) => `<option value="${esc(v)}" ${current === v ? 'selected' : ''}>${esc(capitalize(v))}</option>`))
    .join('');
  return `
    <form class="card card--outlined ex-form" data-form="exercise" data-id="${exercise?.id ?? ''}">
      <div class="card-title">${exercise ? 'Своё упражнение' : 'Новое упражнение'}</div>
      <label class="field">Название
        <input name="name" type="text" maxlength="60" value="${esc(name)}" required autocomplete="off">
      </label>
      <div class="form-grid form-grid--even">
        <label class="field">Группа мышц
          <select name="muscle">${options(MUSCLES, exercise?.muscle)}</select>
        </label>
        <label class="field">Инвентарь
          <select name="equipment">${options(EQUIPMENT, exercise?.equipment)}</select>
        </label>
      </div>
      <div class="form-actions">
        <button class="btn" type="submit">${exercise ? 'Сохранить' : 'Создать'}</button>
        <button class="link-btn" type="button" data-action="ex-cancel">Отмена</button>
        ${exercise ? '<button class="link-btn link-btn--danger" type="button" data-action="ex-delete">Удалить</button>' : ''}
      </div>
    </form>`;
}

// Панель внизу: в какой день и сколько упражнений добавить.
function renderPickBar(days, pickDay) {
  const target = pickDay?.id ?? (days.some((d) => d.id === ui.pickTarget) ? ui.pickTarget : days[0].id);
  const select = pickDay ? '' : `
    <select data-field="pick-target" aria-label="В какой день добавить">
      ${days.map((d) => `<option value="${d.id}" ${d.id === target ? 'selected' : ''}>${dayLabel(d, days)}</option>`).join('')}
    </select>`;
  return `
    <div class="pick-spacer"></div>
    <div class="pick-bar">
      ${select}
      <button type="button" class="btn" data-action="ex-add-selected" data-target="${target}">Добавить в план · ${ui.exSelected.size}</button>
    </div>`;
}

/* ---------------------------------------------------------------------
   «Какая тренировка?» — запуск любого дня плана
   --------------------------------------------------------------------- */

function renderStart() {
  const head = `
    <header class="screen-head screen-head--back">
      <a class="icon-btn" href="#cycle" aria-label="Назад">${ICONS.back}</a>
      <div class="grow">
        <div class="eyebrow">${todayLabel()}</div>
        <h1>Какая тренировка?</h1>
      </div>
    </header>`;
  const running = activeWorkout();
  if (running) return head + activeWorkoutCard(running);
  const cycle = activeCycle();
  if (!cycle) return head + emptyState(ICONS.plan, 'Плана пока нет', 'Сначала составьте план во вкладке «План».', '<a class="btn" href="#plan">Составить план</a>');
  const days = daysOf(cycle.id);
  if (!days.length) return head + emptyState(ICONS.plan, 'В плане нет дней', 'Добавьте тренировочные дни во вкладке «План».', '<a class="btn" href="#plan">Открыть план</a>');

  const todayIdx = weekdayIndex(new Date());
  return `
    ${head}
    <ul class="list">
      ${days.map((d, i) => {
        const meta = [`${d.item_count} упр.`];
        if (d.weekday != null) meta.push(WEEKDAYS[d.weekday].toLowerCase());
        if (d.weekday === todayIdx) meta.push('по расписанию сегодня');
        return `
          <li>
            <button type="button" class="list-item list-item--button" data-action="start-day" data-day-id="${d.id}" ${d.item_count ? '' : 'disabled'}>
              <div class="grow">
                <div class="title">День ${i + 1} · ${esc(d.name || 'Без названия')}</div>
                <div class="meta">${d.item_count ? meta.join(' · ') : 'нет упражнений'}</div>
              </div>
              ${ICONS.next}
            </button>
          </li>`;
      }).join('')}
    </ul>`;
}

/* ---------------------------------------------------------------------
   Экран тренировки: одно упражнение, подходы, таймер отдыха
   --------------------------------------------------------------------- */

function notFound(title) {
  return screenHead(title) + emptyState(ICONS.log, 'Запись не найдена', 'Возможно, тренировка была удалена.', '<a class="btn" href="#log">Открыть дневник</a>');
}

function renderWorkout() {
  const w = one('SELECT * FROM workouts WHERE id = ?', [ui.workoutId]);
  if (!w) return notFound('Тренировка');
  const exercises = workoutExercises(w.id);
  if (!exercises.length) return notFound('Тренировка');
  const count = exercises.length;
  const idx = Math.min(Math.max(ui.exIndex, 1), count);
  ui.exIndex = idx;
  const we = exercises[idx - 1];
  const sets = setsOf(we.id);
  const last = lastResult(we.exercise_id, w);
  const finished = !!w.finished_at;
  const planned = { sets: we.plan_sets, reps: we.plan_reps, weight: we.plan_weight };

  const strip = exercises.map((e, i) => {
    const cls = ['ex-chip'];
    if (i + 1 === idx) cls.push('is-current');
    if (e.total_sets && e.done_sets === e.total_sets) cls.push('is-done');
    return `<a class="${cls.join(' ')}" href="#workout/${w.id}/${i + 1}" aria-label="${i + 1}. ${esc(e.name)}" ${i + 1 === idx ? 'aria-current="step"' : ''}>${i + 1}</a>`;
  }).join('');

  const rows = sets.map((s) => `
    <div class="set-grid set-row ${s.done ? 'is-done' : ''}" data-set="${s.id}">
      <span class="set-no">${s.set_no}</span>
      <span class="set-plan">${s.set_no <= (we.plan_sets ?? 0) ? planSetText(we) : 'доп.'}</span>
      <input data-field="set-weight" type="text" inputmode="decimal" value="${formatNum(s.weight)}" placeholder="${we.plan_weight != null ? formatNum(we.plan_weight) : '—'}" autocomplete="off" aria-label="Вес, подход ${s.set_no}">
      <input data-field="set-reps" type="text" inputmode="numeric" value="${s.reps ?? ''}" placeholder="${esc(we.plan_reps || '—')}" autocomplete="off" aria-label="Повторы, подход ${s.set_no}">
      <button type="button" class="set-check" data-action="toggle-set" aria-pressed="${!!s.done}" aria-label="${s.done ? 'Снять отметку' : 'Отметить'}: подход ${s.set_no}">${ICONS.check}</button>
    </div>`).join('');

  let next;
  if (idx < count) next = `<a class="btn btn--block" href="#workout/${w.id}/${idx + 1}">Следующее упражнение</a>`;
  else if (!finished) next = '<button type="button" class="btn btn--block" data-action="finish-workout">Завершить тренировку</button>';
  else next = `<a class="btn btn--block" href="#entry/${w.id}">Готово</a>`;

  return `
    <header class="workout-head">
      <div class="workout-head__bar">
        <a class="icon-btn" href="${finished ? `#entry/${w.id}` : '#cycle'}" aria-label="Назад">${ICONS.back}</a>
        <div class="eyebrow grow">${esc(w.day_name || 'Тренировка')} · ${idx} из ${count}${finished ? ' · правка записи' : ''}</div>
        ${finished ? '' : `<button type="button" class="pill-btn pill-btn--danger" data-action="cancel-workout" data-workout-id="${w.id}">Отменить</button>`}
      </div>
      <h1>${esc(we.name)}</h1>
    </header>
    <nav class="ex-strip" aria-label="Упражнения тренировки">${strip}</nav>

    <section class="stats">
      <div class="stat"><span>Мой план</span><b class="stat__text">${planLine(planned)}</b></div>
      <div class="stat"><span>Прошлый раз${last ? ` · ${shortDate.format(parseIso(last.date))}` : ''}</span><b class="stat__text">${last ? summarizeSets(last.sets) : '—'}</b></div>
    </section>

    <section class="card sets">
      <div class="set-grid set-grid--head" aria-hidden="true"><span>Подх.</span><span>План</span><span>Вес, кг</span><span>Повт.</span><span></span></div>
      ${rows}
      <div class="set-actions">
        <button type="button" class="btn btn--ghost" data-action="add-set">+ Подход</button>
        <button type="button" class="link-btn" data-action="remove-set" ${sets.length <= 1 ? 'disabled' : ''}>Убрать последний</button>
      </div>
      <p class="muted small lead">Пустые поля при ✓ заполнятся из плана. Сделали иначе — сначала впишите факт.</p>
    </section>

    ${finished ? '' : renderRestCard()}

    <label class="field">Заметка к упражнению
      <input data-field="we-note" type="text" maxlength="200" value="${esc(we.note)}" placeholder="Например: тяжело на 4-м подходе" autocomplete="off">
    </label>

    ${next}`;
}

/* ---------- Таймер отдыха ---------- */

// pushId — id отложенного уведомления на сервере, pushToken — чтобы не перепутать ответы.
const rest = { endsAt: 0, timer: null, pushId: null, pushToken: null };
let audioCtx = null;

const restDefault = () => Number(getSetting('rest_seconds', REST_DEFAULT));
const restLeft = () => Math.max(0, Math.ceil((rest.endsAt - Date.now()) / 1000));
// Отдых упражнения: своё время из плана, иначе — по умолчанию.
const restFor = (we) => we?.plan_rest ?? restDefault();
const currentWorkoutExercise = () => workoutExercises(ui.workoutId)[ui.exIndex - 1];

function renderRestCard() {
  const running = restLeft() > 0;
  const we = currentWorkoutExercise();
  const seconds = restFor(we);
  const label = running ? 'Отдых' : we?.plan_rest == null ? 'Отдых · по умолчанию' : 'Отдых упражнения';
  return `
    <section class="card rest ${running ? 'is-running' : ''}" data-role="rest" aria-live="polite">
      <div class="rest__time">
        <span class="muted small">${label}</span>
        <b data-role="rest-time">${running ? formatClock(restLeft()) : seconds ? formatClock(seconds) : 'Без отдыха'}</b>
      </div>
      <div class="rest__actions">
        ${running
          ? `<button type="button" class="pill-btn" data-action="rest-add">+30 с</button>
             <button type="button" class="pill-btn" data-action="rest-stop">Пропустить</button>`
          : `<button type="button" class="pill-btn" data-action="rest-exercise" data-delta="-${REST_STEP}" ${seconds ? '' : 'disabled'} aria-label="Отдых этого упражнения короче на ${REST_STEP} секунд">−${REST_STEP}</button>
             <button type="button" class="pill-btn" data-action="rest-exercise" data-delta="${REST_STEP}" aria-label="Отдых этого упражнения длиннее на ${REST_STEP} секунд">+${REST_STEP}</button>
             ${seconds ? '<button type="button" class="pill-btn pill-btn--accent" data-action="rest-start">Старт</button>' : ''}`}
      </div>
    </section>`;
}

function refreshRestCard() {
  const card = view.querySelector('[data-role="rest"]');
  if (card) card.outerHTML = renderRestCard();
}

function startRest(seconds = restFor(currentWorkoutExercise())) {
  unlockAudio();
  rest.endsAt = Date.now() + seconds * 1000;
  clearInterval(rest.timer);
  rest.timer = setInterval(tickRest, 250);
  refreshRestCard();
  scheduleRestPush(seconds);
}

// cancelPush = false, когда отдых закончился сам: уведомление как раз приходит, отменять нельзя.
function stopRest(cancelPush = true) {
  rest.endsAt = 0;
  clearInterval(rest.timer);
  rest.timer = null;
  refreshRestCard();
  if (cancelPush) cancelRestPush();
  else rest.pushId = rest.pushToken = null;
}

function tickRest() {
  const left = restLeft();
  if (left > 0) {
    const el = view.querySelector('[data-role="rest-time"]');
    if (el) el.textContent = formatClock(left);
    return;
  }
  stopRest(false);
  beep();
  navigator.vibrate?.([200, 100, 200]);
  toast('Отдых окончен');
}

/* ---------- Уведомление о конце отдыха (Web Push через сервер) ----------
   iPhone «замораживает» приложение в фоне, поэтому таймер на телефоне не может
   разбудить экран. Вместо этого просим сервер (api/rest-schedule) прислать
   push в момент конца отдыха; «+30 с» переносит его, «Пропустить» — отменяет. */

const PUSH_API = '/api';
const pushState = { config: null };

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function pushSubscription() {
  const raw = getSetting('push_subscription', null);
  if (!raw || !pushSupported() || Notification.permission !== 'granted') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function pushConfig(force = false) {
  if (!pushState.config || force) {
    try {
      const res = await fetch(`${PUSH_API}/push-config`, { cache: 'no-store' });
      pushState.config = res.ok ? await res.json() : { ready: false, unavailable: true };
    } catch {
      pushState.config = { ready: false, unavailable: true };
    }
  }
  return pushState.config;
}

async function pushPost(path, body) {
  const res = await fetch(`${PUSH_API}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: true, // чтобы отмена ушла, даже если приложение сейчас закроют
  });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

function base64UrlToBytes(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

const bytesToBase64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Подписка сделана под текущий ключ сервера? (ключ меняется вместе с QSTASH_TOKEN)
const subscriptionMatches = (subscription, publicKey) => {
  const key = subscription?.options?.applicationServerKey;
  return !!key && bytesToBase64Url(new Uint8Array(key)) === publicKey;
};

// Включение — строго из нажатия: iOS спрашивает разрешение только в ответ на касание.
async function enablePush() {
  const config = pushState.config;
  if (!config?.ready) throw new Error('Сервер уведомлений ещё не настроен');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Уведомления запрещены — разрешите их в настройках iPhone');
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !subscriptionMatches(subscription, config.publicKey)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(config.publicKey) });
  setSetting('push_subscription', JSON.stringify(subscription.toJSON()));
}

async function disablePush() {
  cancelRestPush();
  try {
    const registration = await navigator.serviceWorker.ready;
    await (await registration.pushManager.getSubscription())?.unsubscribe();
  } finally {
    run("DELETE FROM settings WHERE key = 'push_subscription'");
  }
}

function scheduleRestPush(seconds) {
  const subscription = pushSubscription();
  if (!subscription || seconds <= 0) return;
  const we = currentWorkoutExercise();
  const next = we && one('SELECT set_no FROM workout_sets WHERE workout_exercise_id = ? AND done = 0 ORDER BY set_no LIMIT 1', [we.id]);
  const body = !we
    ? 'Пора делать следующий подход'
    : next ? `${we.name} · подход ${next.set_no}` : `${we.name} готово — следующее упражнение`;
  const replace = rest.pushId;
  const token = {};
  rest.pushId = null;
  rest.pushToken = token;
  pushPost('rest-schedule', {
    subscription,
    delay: seconds,
    title: 'Отдых окончен',
    body,
    url: `./#workout/${ui.workoutId}/${ui.exIndex}`,
    replace,
  })
    .then(({ messageId }) => {
      // Пока ждали ответ, отдых могли пропустить или перезапустить — тогда это напоминание лишнее.
      if (rest.pushToken === token && restLeft() > 0) rest.pushId = messageId;
      else cancelRestPush(messageId);
    })
    .catch((err) => console.warn('Уведомление об отдыхе не запланировано', err));
}

function cancelRestPush(id = rest.pushId) {
  if (id === rest.pushId) {
    rest.pushId = null;
    rest.pushToken = null;
  }
  if (id) pushPost('rest-cancel', { messageId: id }).catch(() => {});
}

// Звук можно включить только после касания — поэтому «разблокируем» его на ✓.
function unlockAudio() {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {
    audioCtx = null;
  }
}

function beep() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  [0, 0.25, 0.5].forEach((delay) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, t + delay);
    gain.gain.exponentialRampToValueAtTime(0.3, t + delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.18);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t + delay);
    osc.stop(t + delay + 0.2);
  });
}

/* ---------------------------------------------------------------------
   «Дневник» и запись тренировки
   --------------------------------------------------------------------- */

function renderLog() {
  const running = activeWorkout();
  const workouts = all('SELECT * FROM workouts WHERE finished_at IS NOT NULL ORDER BY date DESC, id DESC');
  const head = screenHead('Дневник', workouts.length
    ? `${workouts.length} ${plural(workouts.length, 'тренировка', 'тренировки', 'тренировок')}`
    : '');

  const list = workouts.map((w) => {
    const s = workoutStats(w.id);
    const meta = [
      logDate.format(parseIso(w.date)),
      `${s.exercises} упр.`,
      `${s.done}/${s.total} подх.`,
      s.tonnage ? formatTonnage(s.tonnage) : null,
    ].filter(Boolean).join(' · ');
    return `
      <li>
        <a class="list-item" href="#entry/${w.id}">
          <div class="grow">
            <div class="title">${esc(w.day_name || 'Тренировка')}${w.week ? ` <span class="muted small">· неделя ${w.week}</span>` : ''}</div>
            <div class="meta">${meta}</div>
          </div>
          ${ICONS.next}
        </a>
      </li>`;
  }).join('');

  return `
    ${head}
    ${running ? activeWorkoutCard(running) : '<a class="btn btn--ghost btn--block" href="#start">+ Начать тренировку</a>'}
    ${workouts.length
      ? `<ul class="list">${list}</ul>`
      : emptyState(ICONS.log, 'Записей пока нет', 'Здесь появятся ваши тренировки: фактический вес и повторы по каждому подходу.')}`;
}

function renderEntry() {
  const w = one('SELECT * FROM workouts WHERE id = ?', [ui.workoutId]);
  if (!w) return notFound('Дневник');
  const exercises = workoutExercises(w.id);
  const stats = workoutStats(w.id);
  const minutes = w.finished_at ? Math.max(1, Math.round((sqlTime(w.finished_at) - sqlTime(w.started_at)) / 60000)) : null;
  const date = longDate.format(parseIso(w.date));

  const blocks = exercises.map((we, i) => {
    const sets = setsOf(we.id);
    const planned = { sets: we.plan_sets, reps: we.plan_reps, weight: we.plan_weight };
    return `
      <section class="card entry-ex">
        <div class="row-between">
          <a class="card-title" href="#workout/${w.id}/${i + 1}">${esc(we.name)}</a>
          <span class="muted small nowrap">план ${planLine(planned)}</span>
        </div>
        <ol class="entry-sets">
          ${sets.map((s) => `
            <li class="${s.done ? '' : 'is-missed'}">
              <span class="set-no">${s.set_no}</span>
              <span>${s.done ? setText(s) : 'не выполнен'}</span>
              ${s.done ? ICONS.check : ''}
            </li>`).join('')}
        </ol>
        ${we.note ? `<p class="entry-note">${esc(we.note)}</p>` : ''}
      </section>`;
  }).join('');

  return `
    <header class="screen-head screen-head--back">
      <a class="icon-btn" href="#log" aria-label="Назад к дневнику">${ICONS.back}</a>
      <div class="grow">
        <div class="eyebrow">${capitalize(date)}${w.week ? ` · неделя ${w.week}` : ''}</div>
        <h1>${esc(w.day_name || 'Тренировка')}</h1>
      </div>
    </header>
    ${w.finished_at ? '' : activeWorkoutCard(w)}
    <section class="stats stats--3">
      <div class="stat"><span>Время</span><b>${minutes ? `${minutes} мин` : '—'}</b></div>
      <div class="stat"><span>Подходы</span><b>${stats.done}/${stats.total}</b></div>
      <div class="stat"><span>Тоннаж</span><b>${stats.tonnage ? formatTonnage(stats.tonnage) : '—'}</b></div>
    </section>
    ${blocks}
    <section class="card">
      <label class="field">Заметка к тренировке
        <textarea data-field="workout-note" rows="2" maxlength="1000" placeholder="Самочувствие, что получилось, что нет…">${esc(w.note)}</textarea>
      </label>
    </section>
    ${w.finished_at ? `<a class="btn btn--secondary btn--block" href="#workout/${w.id}/1">Изменить записи</a>` : ''}
    <button type="button" class="link-btn link-btn--danger link-btn--center" data-action="delete-workout">Удалить тренировку</button>`;
}

/* ---------------------------------------------------------------------
   Маршрутизация и отрисовка
   --------------------------------------------------------------------- */

const view = document.getElementById('view');
const SCREENS = {
  cycle: renderCycle,
  week: renderWeek,
  plan: renderPlan,
  exercises: renderExercises,
  log: renderLog,
  start: renderStart,
  workout: renderWorkout,
  entry: renderEntry,
  settings: renderSettings,
};
// экран → подсвеченная вкладка
const SCREEN_TAB = { week: 'cycle', start: 'cycle', settings: 'cycle', workout: 'log', entry: 'log' };

// Поле комментария растёт вместе с текстом.
function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + 2}px`;
}

function render() {
  view.innerHTML = SCREENS[ui.screen]();
  view.querySelectorAll('textarea').forEach(autoGrow);
  hydratePhotos(view);
  if (ui.screen === 'settings') {
    fillStorageInfo();
    fillPushInfo();
  }
  if (ui.focus) {
    view.querySelector(ui.focus)?.focus();
    ui.focus = null;
  }
}

function route() {
  const [name, arg, arg2] = location.hash.slice(1).split('/');
  ui.screen = SCREENS[name] ? name : 'cycle';
  if (ui.screen === 'week') ui.week = Number(arg) || 1;
  if (ui.screen === 'workout' || ui.screen === 'entry') ui.workoutId = Number(arg);
  if (ui.screen === 'workout') ui.exIndex = Number(arg2) || 1;
  if (ui.screen === 'exercises') {
    const pickDay = Number(arg) || null;
    if (pickDay !== ui.pickDay) ui.exSelected.clear();
    ui.pickDay = pickDay;
    ui.exEdit = null;
  }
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
      if (sets) {
        run('UPDATE day_exercises SET sets = ? WHERE id = ?', [sets, closestId(el, 'item')]);
        syncActiveWorkout();
      }
      break;
    }
    case 'item-reps':
      run('UPDATE day_exercises SET reps = ? WHERE id = ?', [el.value.trim(), closestId(el, 'item')]);
      break;
    case 'item-rest': {
      const seconds = el.value === '' ? null : parseIntInRange(el.value, 0, REST_MAX);
      run('UPDATE day_exercises SET rest_seconds = ? WHERE id = ?', [seconds, closestId(el, 'item')]);
      const label = el.closest('.ex-row').querySelector('.ex-name__rest');
      label.textContent = restLabel(seconds);
      label.classList.toggle('is-custom', seconds != null);
      break;
    }
    case 'item-weight':
      run('UPDATE day_exercises SET weight = ? WHERE id = ?', [parseWeight(el.value), closestId(el, 'item')]);
      break;
    case 'ex-query':
      ui.exQuery = el.value;
      document.getElementById('ex-list').innerHTML = renderExerciseList();
      break;
    case 'pick-target':
      ui.pickTarget = Number(el.value);
      view.querySelector('[data-action="ex-add-selected"]').dataset.target = el.value;
      break;
    case 'set-weight':
      run('UPDATE workout_sets SET weight = ? WHERE id = ?', [parseWeight(el.value), closestId(el, 'set')]);
      break;
    case 'set-reps': {
      const reps = el.value.trim() === '' ? null : parseIntInRange(el.value.trim(), 0, 999);
      run('UPDATE workout_sets SET reps = ? WHERE id = ?', [reps, closestId(el, 'set')]);
      break;
    }
    case 'we-note': {
      const we = workoutExercises(ui.workoutId)[ui.exIndex - 1];
      if (we) run('UPDATE workout_exercises SET note = ? WHERE id = ?', [el.value.trim(), we.id]);
      break;
    }
    case 'workout-note':
      run('UPDATE workouts SET note = ? WHERE id = ?', [el.value.trim(), ui.workoutId]);
      autoGrow(el);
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
  if (field === 'set-weight' || field === 'set-reps') {
    const s = one('SELECT weight, reps FROM workout_sets WHERE id = ?', [closestId(el, 'set')]);
    el.value = field === 'set-weight' ? formatNum(s.weight) : s.reps ?? '';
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
      syncActiveWorkout();
      render();
      break;
    case 'delete-item':
      run('DELETE FROM day_exercises WHERE id = ?', [closestId(btn, 'item')]);
      syncActiveWorkout();
      ui.openItem = null;
      render();
      break;
    case 'ex-group':
      ui.exGroup = btn.dataset.value;
      render();
      break;
    case 'open-photo':
      openViewer(btn.dataset.pose);
      break;

    /* ---- каталог упражнений ---- */
    case 'ex-toggle': {
      const id = closestId(btn, 'ex');
      if (ui.exSelected.has(id)) ui.exSelected.delete(id);
      else ui.exSelected.add(id);
      render();
      break;
    }
    case 'ex-new':
      ui.exEdit = 'new';
      ui.focus = '[data-form="exercise"] input[name="name"]';
      render();
      break;
    case 'ex-edit':
      ui.exEdit = closestId(btn, 'ex');
      ui.focus = '[data-form="exercise"] input[name="name"]';
      render();
      break;
    case 'ex-cancel':
      ui.exEdit = null;
      render();
      break;
    case 'ex-delete': {
      const id = Number(btn.closest('form').dataset.id);
      const ex = one('SELECT name FROM exercises WHERE id = ?', [id]);
      const used = one(`SELECT
        (SELECT COUNT(*) FROM day_exercises WHERE exercise_id = ?) AS plan,
        (SELECT COUNT(*) FROM workout_exercises WHERE exercise_id = ?) AS log`, [id, id]);
      if (used.log) {
        toast('Упражнение есть в дневнике — удалить нельзя');
        return;
      }
      const question = used.plan
        ? `«${ex.name}» есть в плане. Удалить упражнение и убрать его из плана?`
        : `Удалить «${ex.name}»?`;
      if (!confirm(question)) return;
      tx(() => {
        db.run('DELETE FROM day_exercises WHERE exercise_id = ?', [id]);
        db.run('DELETE FROM exercises WHERE id = ?', [id]);
      });
      syncActiveWorkout();
      ui.exSelected.delete(id);
      ui.exEdit = null;
      render();
      toast('Упражнение удалено');
      break;
    }
    case 'ex-add-selected': {
      const dayId = Number(btn.dataset.target);
      const ids = [...ui.exSelected];
      tx(() => {
        let position = nextPosition('day_exercises', 'day_id', dayId);
        for (const id of ids) {
          db.run('INSERT INTO day_exercises (day_id, exercise_id, position) VALUES (?, ?, ?)', [dayId, id, position++]);
        }
      });
      syncActiveWorkout();
      ui.exSelected.clear();
      ui.openDays.add(dayId);
      toast(`Добавлено: ${ids.length} ${plural(ids.length, 'упражнение', 'упражнения', 'упражнений')}`);
      location.hash = '#plan';
      break;
    }

    /* ---- тренировка ---- */
    case 'start-day':
      startWorkout(Number(btn.dataset.dayId));
      break;
    case 'toggle-set': {
      const setId = closestId(btn, 'set');
      const s = one(`
        SELECT ws.*, we.plan_reps, we.plan_weight FROM workout_sets ws
        JOIN workout_exercises we ON we.id = ws.workout_exercise_id WHERE ws.id = ?`, [setId]);
      if (s.done) {
        run('UPDATE workout_sets SET done = 0 WHERE id = ?', [setId]);
        render();
        break;
      }
      // Пустые поля = «как в плане». Повторы берём из плана, только если там число.
      const planReps = /^\d+$/.test(s.plan_reps.trim()) ? Number(s.plan_reps) : null;
      const reps = s.reps ?? planReps;
      if (reps == null) {
        ui.focus = `[data-set="${setId}"] [data-field="set-reps"]`;
        render();
        toast('Сколько повторов?');
        break;
      }
      run('UPDATE workout_sets SET weight = ?, reps = ?, done = 1 WHERE id = ?', [s.weight ?? s.plan_weight, reps, setId]);
      const workout = one('SELECT finished_at FROM workouts WHERE id = ?', [ui.workoutId]);
      render();
      if (!workout.finished_at) {
        const seconds = restFor(currentWorkoutExercise());
        if (seconds > 0) startRest(seconds); // «Без отдыха» — таймер не запускается
      }
      break;
    }
    case 'add-set': {
      const we = workoutExercises(ui.workoutId)[ui.exIndex - 1];
      const n = one('SELECT COALESCE(MAX(set_no), 0) + 1 AS n FROM workout_sets WHERE workout_exercise_id = ?', [we.id]).n;
      run('INSERT INTO workout_sets (workout_exercise_id, set_no) VALUES (?, ?)', [we.id, n]);
      render();
      break;
    }
    case 'remove-set': {
      const we = workoutExercises(ui.workoutId)[ui.exIndex - 1];
      const lastSet = one('SELECT * FROM workout_sets WHERE workout_exercise_id = ? ORDER BY set_no DESC LIMIT 1', [we.id]);
      if (lastSet.done && !confirm(`Подход ${lastSet.set_no} уже отмечен. Убрать его?`)) return;
      run('DELETE FROM workout_sets WHERE id = ?', [lastSet.id]);
      render();
      break;
    }
    case 'rest-start':
      startRest();
      break;
    case 'rest-stop':
      stopRest();
      break;
    case 'rest-add':
      rest.endsAt += 30 * 1000;
      tickRest();
      if (restLeft() > 0) scheduleRestPush(restLeft()); // переносим уведомление
      break;
    case 'rest-exercise': {
      // −/+15 на тренировке меняют отдых упражнения прямо в плане (триггер обновит тренировки).
      const we = currentWorkoutExercise();
      const seconds = Math.min(REST_MAX, Math.max(0, restFor(we) + Number(btn.dataset.delta)));
      if (we.day_exercise_id) run('UPDATE day_exercises SET rest_seconds = ? WHERE id = ?', [seconds, we.day_exercise_id]);
      else run('UPDATE workout_exercises SET plan_rest = ? WHERE id = ?', [seconds, we.id]);
      refreshRestCard();
      break;
    }
    case 'rest-default': {
      const seconds = Math.min(600, Math.max(REST_STEP, restDefault() + Number(btn.dataset.delta)));
      setSetting('rest_seconds', seconds);
      if (ui.screen === 'settings') render();
      else refreshRestCard();
      break;
    }

    /* ---- уведомления об отдыхе ---- */
    case 'push-enable':
      // enablePush() сразу вызывает запрос разрешения — внутри этого же нажатия.
      enablePush()
        .then(() => toast('Уведомления включены'))
        .catch((err) => {
          console.warn(err);
          toast(err.message || 'Не удалось включить уведомления');
        })
        .finally(fillPushInfo);
      break;
    case 'push-test': {
      const subscription = pushSubscription();
      if (!subscription) break;
      btn.disabled = true;
      pushPost('rest-schedule', { subscription, delay: 5, title: 'Проверка', body: 'Уведомления об отдыхе работают', url: './#settings' })
        .then(() => toast('Придёт через 5 секунд — можно заблокировать экран'))
        .catch(() => toast('Не удалось отправить проверку'))
        .finally(() => { btn.disabled = false; });
      break;
    }
    case 'push-disable':
      disablePush()
        .then(() => toast('Уведомления выключены'))
        .catch(() => toast('Не удалось выключить уведомления'))
        .finally(fillPushInfo);
      break;

    /* ---- резервная копия ---- */
    case 'backup-make':
      btn.disabled = true;
      btn.textContent = 'Готовлю копию…';
      buildBackup()
        .then((file) => {
          ui.backupFile = file;
          render();
        })
        .catch((err) => {
          console.error(err);
          toast('Не удалось создать копию');
          render();
        });
      break;
    case 'backup-share': {
      const file = ui.backupFile;
      // share() вызывается сразу в обработчике нажатия — иначе iOS его не разрешит.
      shareBackup(file).then((saved) => {
        if (!saved) return;
        setSetting('last_backup_at', new Date().toISOString());
        ui.backupFile = null;
        render();
        toast('Копия сохранена');
      });
      break;
    }
    case 'finish-workout': {
      const stats = workoutStats(ui.workoutId);
      const left = stats.total - stats.done;
      if (left && !confirm(`Не отмечено подходов: ${left}. Завершить тренировку?`)) return;
      run("UPDATE workouts SET finished_at = datetime('now') WHERE id = ?", [ui.workoutId]);
      stopRest();
      flush();
      toast('Тренировка сохранена');
      location.hash = `#entry/${ui.workoutId}`;
      break;
    }
    case 'cancel-workout': {
      // Отмена = тренировки не было: запись удаляется целиком, статистика и «Прошлый раз» не меняются.
      const id = Number(btn.dataset.workoutId);
      const recorded = one(`
        SELECT
          (SELECT COUNT(*) FROM workout_sets s JOIN workout_exercises we ON we.id = s.workout_exercise_id
           WHERE we.workout_id = ? AND (s.done = 1 OR s.weight IS NOT NULL OR s.reps IS NOT NULL)) AS sets,
          (SELECT COUNT(*) FROM workout_exercises WHERE workout_id = ? AND note <> '') AS notes`, [id, id]);
      // Ничего не записано — отменяем сразу, без вопросов.
      if (recorded.sets || recorded.notes) {
        const what = recorded.sets
          ? `Записано подходов: ${recorded.sets}.`
          : 'Есть заметки к упражнениям.';
        if (!confirm(`Отменить тренировку? ${what} Всё удалится, как будто тренировку не начинали.`)) return;
      }
      deleteWorkout(id);
      stopRest();
      toast('Тренировка отменена');
      if (location.hash === '#cycle') render();
      else location.hash = '#cycle';
      break;
    }
    case 'delete-workout':
      if (!confirm('Удалить эту тренировку из дневника?')) return;
      deleteWorkout(ui.workoutId);
      stopRest();
      toast('Тренировка удалена');
      location.hash = '#log';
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

// Восстановление из файла резервной копии.
document.addEventListener('change', async (e) => {
  const input = e.target;
  if (!input.matches?.('[data-backup-input]')) return;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    if (!(await restoreBackup(file))) return;
    Object.assign(ui, { openDays: new Set(), openItem: null, exSelected: new Set(), exEdit: null, pickDay: null, backupFile: null });
    toast('Данные восстановлены');
    if (location.hash === '#cycle') route();
    else location.hash = '#cycle';
  } catch (err) {
    console.error(err);
    toast(err.message || 'Не удалось восстановить копию');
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

  if (form.dataset.form === 'exercise') {
    const id = Number(form.dataset.id) || null;
    const name = capitalize(form.elements.name.value.trim().replace(/\s+/g, ' '));
    const muscle = form.elements.muscle.value || null;
    const equipment = form.elements.equipment.value || null;
    if (!name) {
      toast('Введите название');
      return;
    }
    const twin = exerciseByName(name);
    if (twin && twin.id !== id) {
      toast('Такое упражнение уже есть');
      return;
    }
    if (id) {
      run('UPDATE exercises SET name = ?, name_key = ?, muscle = ?, equipment = ? WHERE id = ?', [name, nameKey(name), muscle, equipment, id]);
      toast('Сохранено');
    } else {
      const newId = insert(
        'INSERT INTO exercises (name, name_key, muscle, equipment, custom) VALUES (?, ?, ?, ?, 1)',
        [name, nameKey(name), muscle, equipment],
      );
      if (activeCycle()) ui.exSelected.add(newId);
      ui.exQuery = '';
      toast('Упражнение создано');
    }
    ui.exEdit = null;
    render();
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
    syncActiveWorkout();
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
    SQL = await initSqlJs({ locateFile: (file) => SQLJS_CDN + file });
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

// Офлайн-режим: service worker кэширует приложение и sql.js.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker не зарегистрирован', err));
}

boot();
