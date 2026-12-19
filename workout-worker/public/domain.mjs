export const PARTS = Object.freeze({
  back: '背中', shoulders: '肩', chest: '胸', legs: '脚', core: '腹', other: 'その他'
});
const partOrder = Object.keys(PARTS);
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = () => dateFormat.format(new Date());
export const limits = { kg: 999, reps: 300, sets: 100 };
export const validParts = list => Array.isArray(list) && list.length > 0 && new Set(list).size === list.length
  && list.every(part => Object.hasOwn(PARTS, part) || part === 'arms');
// Existing records can still contain the old arms category.
const hasPart = (parts, part) => parts.includes(part) || (part === 'other' && parts.includes('arms'));
export const visibleParts = list => partOrder.filter(part => hasPart(list, part));
const id = value => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
const between = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
export function dateValid(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return false;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}
export function exerciseValid(exercise) {
  return exercise && id(exercise.id) && typeof exercise.name === 'string' && exercise.name.trim() === exercise.name
    && exercise.name.length > 0 && exercise.name.length <= 80 && validParts(exercise.parts) && typeof exercise.archived === 'boolean'
    && (exercise.registeredRevision === undefined || between(exercise.registeredRevision, Number.MAX_SAFE_INTEGER));
}
export function dayValid(day) {
  return day && dateValid(day.id) && Array.isArray(day.lines) && day.lines.length > 0 && day.lines.length <= 100
    && day.lines.every(line => id(line.exerciseId) && validParts(line.parts)
      && (line.weight === null || (between(line.weight, limits.kg * 100 + 99)))
      && between(line.reps, limits.reps) && between(line.sets, limits.sets));
}
// Weight is an integer number of hundredths of a kilogram.
export const kg = value => (value / 100).toLocaleString('ja-JP', { maximumFractionDigits: 2 });
export const partNames = parts => visibleParts(parts).map(part => PARTS[part]).join('・');
export function summarize(day) {
  const exercises = new Map();
  for (const line of day.lines) {
    if (!exercises.has(line.exerciseId)) exercises.set(line.exerciseId, {
      id: line.exerciseId, parts: [], sets: 0, reps: 0, highest: null, highestReps: null
    });
    const entry = exercises.get(line.exerciseId);
    entry.parts = [...new Set([...entry.parts, ...line.parts])];
    entry.sets += line.sets;
    entry.reps += line.reps * line.sets;
    if (line.weight !== null && (entry.highest === null || line.weight > entry.highest)) {
      entry.highest = line.weight;
      entry.highestReps = line.reps;
    }
  }
  return { id: day.id, exercises: [...exercises.values()] };
}
export function indexValid(day) {
  return day && dateValid(day.id) && Array.isArray(day.exercises) && day.exercises.length > 0
    && day.exercises.length <= 100 && new Set(day.exercises.map(entry => entry.id)).size === day.exercises.length
    && day.exercises.every(entry => id(entry.id) && validParts(entry.parts)
      && between(entry.sets, limits.sets * 100) && between(entry.reps, limits.reps * limits.sets * 100)
      && (entry.highest === null ? entry.highestReps === null
        : between(entry.highest, limits.kg * 100 + 99) && between(entry.highestReps, limits.reps)));
}
export const descending = (a, b) => b.id.localeCompare(a.id);
export function history(days, exercise, part, prefix = '') {
  return [...days.values()].filter(day => day.id.startsWith(prefix) && day.exercises
    .some(item => (!exercise || exercise === item.id) && (!part || hasPart(item.parts, part)))).sort(descending);
}
export function previous(days, exerciseId, date) {
  let last = null, highest = null;
  for (const day of days.values()) {
    if (day.id > date) continue;
    const entry = day.exercises.find(item => item.id === exerciseId);
    if (!entry) continue;
    if (last === null || day.id > last) last = day.id;
    if (entry.highest !== null && (highest === null || entry.highest > highest)) highest = entry.highest;
  }
  return { last, highest };
}
export function statistics(days, prefix) {
  const exercises = new Map(), parts = new Map(), intervals = new Map();
  let count = 0, sets = 0, reps = 0;
  for (const day of days.values()) {
    if (!day.id.startsWith(prefix)) continue;
    count++;
    const interval = day.id.slice(0, prefix.length === 7 ? 10 : prefix.length === 4 ? 7 : 4);
    intervals.set(interval, (intervals.get(interval) || 0) + 1);
    const seen = new Set();
    for (const entry of day.exercises) {
      const total = exercises.get(entry.id) || { days: 0, sets: 0, reps: 0, points: [] };
      total.days++;
      total.sets += entry.sets;
      total.reps += entry.reps;
      total.points.push({ date: day.id, weight: entry.highest, weightReps: entry.highestReps, reps: entry.reps });
      exercises.set(entry.id, total);
      sets += entry.sets;
      reps += entry.reps;
      for (const part of visibleParts(entry.parts)) seen.add(part);
    }
    for (const part of seen) parts.set(part, (parts.get(part) || 0) + 1);
  }
  return { count, sets, reps, exercises, parts, intervals };
}

export const exerciseName = (exercises, id) => exercises.get(id)?.name ?? '種目';
export function sortedExercises(exercises, part = '') {
  const group = item => partOrder.findIndex(key => hasPart(item.parts, key));
  return [...exercises.values()].filter(item => !part || hasPart(item.parts, part)).sort((a, b) =>
    (part ? 0 : group(a) - group(b))
    || (a.registeredRevision ?? 0) - (b.registeredRevision ?? 0)
    || a.name.localeCompare(b.name, 'ja') || a.id.localeCompare(b.id));
}
