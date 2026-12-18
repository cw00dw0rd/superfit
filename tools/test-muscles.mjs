// Muscle load used by the body maps. node tools/test-muscles.mjs
import fs from 'fs';
import assert from 'assert/strict';
import { MUSCLES, itemLoad, workoutLoad, profileLoad, levels, dominantType, weekLoad } from '../www/js/muscles.js';

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok  ${name}`); };
const read = f => JSON.parse(fs.readFileSync(new URL(`../www/data/${f}`, import.meta.url)));
const lib = read('exercises.json').exercises, info = read('classinfo.json').entries;
const ids = new Set(MUSCLES.map(m => m.id));
const ex = id => lib.find(e => e.id === id);

check('library and class profiles only use known muscles', () => {
  for (const e of lib) for (const m of [...e.primary, ...e.secondary]) assert.ok(ids.has(m), `${e.id}: ${m}`);
  for (const e of lib) assert.ok(e.primary.length && e.sets > 0 && e.impact >= 1 && e.impact <= 3, e.id);
  for (const e of info) { assert.ok(e.muscles, `${e.keys[0]} has no profile`); for (const m of Object.keys(e.muscles)) assert.ok(ids.has(m), `${e.keys[0]}: ${m}`); }
  for (const n of ['bench-press', 'incline-db-press', 'shoulder-press', 'lateral-raise', 'lat-pulldown', 'seated-cable-row', 'leg-press', 'squat', 'romanian-deadlift', 'biceps-curl', 'triceps-pushdown', 'cable-crunch'])
    assert.ok(ex(n), `missing ${n}`);
});

check('primary muscles count fully, secondary at half', () => {
  assert.deepEqual(itemLoad(ex('bench-press')), { chest: 9, triceps: 4.5, shoulders: 4.5 });
  assert.deepEqual(itemLoad({ ...ex('bench-press'), sets: 1 }), { chest: 3, triceps: 1.5, shoulders: 1.5 });
});

check('logged sets count only when done', () => {
  const logged = { ...ex('squat'), sets: [{ kg: 80, reps: 5, done: true }, { kg: 80, reps: 5, done: false }] };
  assert.equal(itemLoad(logged).quads, 3);
  assert.deepEqual(workoutLoad([]), {});
});

check('BODYPUMP HEAVY and BODYPUMP have different profiles', () => {
  const p = k => info.find(e => e.keys[0] === k);
  assert.notDeepEqual(p('BODYPUMP HEAVY').muscles, p('BODYPUMP').muscles);
  assert.ok(profileLoad(p('BODYPUMP HEAVY').muscles, 4).quads > profileLoad(p('BODYPUMP').muscles, 3).quads);
  assert.equal(profileLoad({ quads: 1 }, 3, 25).quads, profileLoad({ quads: 1 }, 3, 50).quads / 2);
});

check('levels are relative, with a floor for light sessions', () => {
  assert.deepEqual(levels({ chest: 30, quads: 10, abs: 0 }), { chest: 3, quads: 1, abs: 0 });
  assert.deepEqual(levels({ abs: 1 }), { abs: 1 });
});

check('dominant type for logging', () => {
  assert.equal(dominantType(workoutLoad([ex('bench-press'), ex('lat-pulldown')])), 'upper');
  assert.equal(dominantType(workoutLoad([ex('squat'), ex('leg-curl')])), 'lower');
  assert.equal(dominantType(workoutLoad([ex('squat'), ex('bench-press'), ex('lat-pulldown')])), 'full');
  assert.equal(dominantType({}), 'full');
});

check('week load: planned and done kept apart, only chosen alternatives count', () => {
  const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'];
  const profileOf = e => (e.name === 'BODYPUMP' ? { muscles: { quads: 1 }, intensity: 3 } : null);
  const pump = { name: 'BODYPUMP', start: '10:00', end: '10:50' };
  const w = weekLoad({
    days, profileOf,
    agenda: [{ ...pump, date: '2026-12-19', status: 'planned', alt: 'g' }, { ...pump, date: '2026-12-20', status: 'alt', alt: 'g' },
      { ...pump, date: '2026-12-15', status: 'done' }, { ...pump, date: '2026-12-21', status: 'planned' }],
    activities: [{ kind: 'strength', date: '2026-12-17', status: 'planned', items: [ex('leg-curl')] }, { kind: 'rest', date: '2026-12-18', status: 'planned' }],
    log: [{ ...pump, date: '2026-12-15', classId: 'x' }],
  });
  assert.equal(w.done.quads, 9);          // the one logged class
  assert.equal(w.planned.quads, 9);       // the chosen alternative only; next week's class not counted
  assert.equal(w.planned.hamstrings, 3);  // planned strength from its set-up
  assert.equal(w.done.hamstrings, undefined);
});

check('a planned own workout with a type loads that type', () => {
  const day = ['2026-12-21'];
  const up = weekLoad({ days: day, activities: [{ kind: 'strength', type: 'upper', date: day[0], status: 'planned', minutes: 60 }] }).planned;
  const plain = weekLoad({ days: day, activities: [{ kind: 'strength', date: day[0], status: 'planned', minutes: 60 }] }).planned;
  assert.ok(up.chest > 0 && !up.quads);
  assert.ok(plain.quads > 0); // no type: full body, as before
});

console.log(`${checks} muscle checks passed`);
