// Muscle load: one calculation for the body maps in the Planner, the Tracker and (later) recovery and progress.
// Pure functions, tested by tools/test-muscles.mjs. Indicative only: it counts sets and effort, not physiology.

export const MUSCLES = [
  ['chest', 'Chest'], ['shoulders', 'Shoulders'], ['biceps', 'Biceps'], ['triceps', 'Triceps'], ['forearms', 'Forearms'],
  ['abs', 'Abs'], ['obliques', 'Obliques'], ['lats', 'Upper back'], ['traps', 'Traps'], ['lowerback', 'Lower back'],
  ['glutes', 'Glutes'], ['quads', 'Quads'], ['hamstrings', 'Hamstrings'], ['calves', 'Calves'],
].map(([id, label]) => ({ id, label }));
export const muscleLabel = id => MUSCLES.find(m => m.id === id)?.label || id;

const UPPER = ['chest', 'shoulders', 'biceps', 'triceps', 'forearms', 'lats', 'traps'];
const LOWER = ['glutes', 'quads', 'hamstrings', 'calves'];
const P = s => Object.fromEntries(s.split(' ').map(x => x.split(':')).map(([k, v]) => [k, +v]));
// For workouts without exercise details (logged by type, or a class without a profile).
export const TYPE_PROFILES = {
  upper: P('chest:.8 shoulders:.7 biceps:.6 triceps:.6 lats:.8 traps:.4'),
  lower: P('glutes:.9 quads:.9 hamstrings:.7 calves:.4 lowerback:.3'),
  full: P('chest:.5 shoulders:.5 biceps:.3 triceps:.4 lats:.5 abs:.4 glutes:.6 quads:.7 hamstrings:.5'),
  cardio: P('quads:.4 glutes:.3 calves:.4 abs:.2'),
  yoga: P('abs:.2 lowerback:.2 hamstrings:.2 shoulders:.1'),
  other: P('quads:.2 abs:.2 shoulders:.2'),
};

export function sumLoads(maps) {
  const out = {};
  for (const m of maps) for (const [k, v] of Object.entries(m || {})) if (v > 0) out[k] = (out[k] || 0) + v;
  return out;
}

// One exercise: primary muscles take the full load, secondary half; load = sets × impact (1–3).
// `sets` is a number (planned) or a list of logged sets (only completed ones count).
export function itemLoad(it) {
  const n = Array.isArray(it.sets) ? it.sets.filter(s => s.done).length : +it.sets || 0, w = n * (+it.impact || 1), out = {};
  for (const m of it.secondary || []) out[m] = (out[m] || 0) + w / 2;
  for (const m of it.primary || []) out[m] = (out[m] || 0) + w;
  return out;
}
export const workoutLoad = items => sumLoads((items || []).map(itemLoad));

// A class or other session from a profile {muscle: 0–1}: scaled by intensity (1–5) and length (50 min = 1).
export function profileLoad(muscles, intensity = 3, minutes = 50) {
  const k = intensity * ((minutes || 50) / 50) * 3;
  return Object.fromEntries(Object.entries(muscles || {}).map(([m, v]) => [m, v * k]));
}

// Bands 0–3 (none / light / moderate / high) relative to the busiest muscle,
// with a floor so a single light session doesn't look heavy.
export function levels(load, floor = 6) {
  const max = Math.max(floor, ...Object.values(load));
  return Object.fromEntries(Object.entries(load).map(([m, v]) => [m, v > 0 ? Math.min(3, Math.ceil((3 * v) / max)) : 0]));
}

// Upper / lower / full, for logging a strength workout with a type the badges understand.
export function dominantType(load) {
  const sum = list => list.reduce((a, m) => a + (load[m] || 0), 0), u = sum(UPPER), l = sum(LOWER);
  return u >= 2 * l && u > 0 ? 'upper' : l >= 2 * u && l > 0 ? 'lower' : 'full';
}

// The week's load, kept apart so nothing counts twice:
//   done    = logged workouts (their exercise snapshot, else their class profile or type),
//   planned = items still planned (chosen alternatives only; done items are in the log).
// profileOf(entry) returns { muscles, intensity } for a class, or null.
export function weekLoad({ agenda = [], activities = [], log = [], days, profileOf }) {
  const inWeek = e => days.includes(e.date);
  const sessionLoad = (e, type) => {
    if (e.exercises?.length) return workoutLoad(e.exercises);
    if (e.items?.length) return workoutLoad(e.items);
    const p = profileOf?.(e);
    const minutes = e.minutes || (e.start && e.end ? (+e.end.slice(0, 2) * 60 + +e.end.slice(3)) - (+e.start.slice(0, 2) * 60 + +e.start.slice(3)) : 50);
    return p?.muscles ? profileLoad(p.muscles, p.intensity, minutes) : profileLoad(TYPE_PROFILES[type] || TYPE_PROFILES.other, 3, minutes);
  };
  const KIND_TYPE = { strength: 'full', cardio: 'cardio', mobility: 'yoga' };
  return {
    done: sumLoads(log.filter(inWeek).map(l => sessionLoad(l, l.type))),
    planned: sumLoads([
      ...agenda.filter(a => inWeek(a) && a.status === 'planned').map(a => sessionLoad(a, 'other')),
      ...activities.filter(a => inWeek(a) && a.status === 'planned' && a.kind !== 'rest').map(a => sessionLoad(a, a.type || KIND_TYPE[a.kind])),
    ]),
  };
}
