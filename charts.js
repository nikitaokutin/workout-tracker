// ============================================================
// charts.js — графики для workout-tracker
// ============================================================

/**
 * Возвращает историю лучшего подхода по упражнению.
 * @param {number} exerciseId
 * @returns {Promise<Array<{date:string, weight:number, reps:number, e1rm:number}>>}
 */
async function getExerciseProgress(exerciseId) {
  const rows = await dbAll(
    `SELECT w.date AS date, ws.weight AS weight, ws.reps AS reps
       FROM workout_sets ws
       JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       JOIN workouts w           ON w.id  = we.workout_id
      WHERE we.exercise_id = ?
   ORDER BY w.date ASC`,
    [exerciseId]
  );

  const byDate = new Map();
  for (const r of rows) {
    if (!r.weight || !r.reps) continue;
    const e1rm = r.weight * (1 + r.reps / 30);
    const cur = byDate.get(r.date);
    if (!cur || e1rm > cur.e1rm) {
      byDate.set(r.date, { date: r.date, weight: r.weight, reps: r.reps, e1rm });
    }
  }
  return Array.from(byDate.values());
}

/**
 * Рисует линейный график на canvas (HiDPI-совместимо).
 * @param {HTMLCanvasElement} canvas
 * @param {Array<{x:string,y:number}>} points
 * @param {{color?:string, yLabel?:string}} opts
 */
function drawLineChart(canvas, points, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const pad = { top: 16, right: 16, bottom: 32, left: 44 };
  const w = rect.width - pad.left - pad.right;
  const h = rect.height - pad.top - pad.bottom;

  // Нет данных
  if (!points || points.length < 2) {
    ctx.fillStyle = '#888';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Недостаточно данных для графика', rect.width / 2, rect.height / 2);
    return;
  }

  const ys = points.map(p => p.y);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const yRange = yMax - yMin || 1;

  const xAt = i => pad.left + (i / (points.length - 1)) * w;
  const yAt = v => pad.top + h - ((v - yMin) / yRange) * h;

  // Оси
  ctx.strokeStyle = '#2a2d34';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad.left, pad.top);
  ctx.lineTo(pad.left, pad.top + h);
  ctx.lineTo(pad.left + w, pad.top + h);
  ctx.stroke();

  // Подписи Y
  ctx.fillStyle = '#8b8f99';
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const v = yMin + (yRange * i) / 4;
    ctx.fillText(v.toFixed(1), pad.left - 6, yAt(v));
  }

  // Подписи X — первая и последняя даты
  ctx.textAlign = 'left';
  ctx.fillText(points[0].x, pad.left, pad.top + h + 14);
  ctx.textAlign = 'right';
  ctx.fillText(points[points.length - 1].x, pad.left + w, pad.top + h + 14);

  // Линия
  const color = opts.color || '#4ade80';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  points.forEach((p, i) => {
    const x = xAt(i), y = yAt(p.y);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Точки
  ctx.fillStyle = color;
  points.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(xAt(i), yAt(p.y), 3, 0, Math.PI * 2);
    ctx.fill();
  });
}
