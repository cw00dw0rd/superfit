// Recovery rules and re-planning. node tools/test-training.mjs
import fs from 'fs';
import assert from 'assert/strict';
import { effortOf, overlap, assess, penalty, recoveryStatus, replan } from '../www/js/training.js';
import { weekLoad } from '../www/js/muscles.js';

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok  ${name}`); };
const legs = { quads: 8, glutes: 7, hamstrings: 5 }, chest = { chest: 9, triceps: 5, shoulders: 5 };
const S = (id, date, start, effort, load, extra = {}) => ({ id, name: id, date, start, effort, load, strength: true, done: false, ...extra });
const week = { from: '2026-12-14', to: '2026-12-20' };

check('effort bands', () => {
  assert.equal(effortOf({ intensity: 5 }), 'hard');
  assert.equal(effortOf({ intensity: 3 }), 'moderate');
  assert.equal(effortOf({ intensity: 1 }), 'easy');
  assert.equal(effortOf({ kind: 'strength', exercises: true, load: { chest: 30, triceps: 15 } }), 'hard');
  assert.equal(effortOf({ kind: 'strength', exercises: true, load: { chest: 10, triceps: 6 } }), 'moderate');
  assert.equal(effortOf({ kind: 'rest' }), 'rest');
  assert.equal(effortOf({ kind: 'mobility' }), 'easy');
  assert.equal(effortOf({ type: 'upper' }), 'moderate');
  assert.equal(effortOf({}), 'easy'); // very old log entries without a type
});

check('overlap windows: 48 h after hard, 24 h after moderate', () => {
  assert.deepEqual(overlap(S('a', '2026-12-14', '10:00', 'hard', legs), S('b', '2026-12-15', '18:00', 'hard', legs)), ['quads', 'glutes', 'hamstrings']);
  assert.deepEqual(overlap(S('a', '2026-12-14', '10:00', 'hard', legs), S('b', '2026-12-16', '10:00', 'hard', legs)), []);
  assert.deepEqual(overlap(S('a', '2026-12-14', '10:00', 'moderate', legs), S('b', '2026-12-15', '09:00', 'hard', legs)), ['quads', 'glutes', 'hamstrings']);
  assert.deepEqual(overlap(S('a', '2026-12-14', '10:00', 'moderate', legs), S('b', '2026-12-15', '11:00', 'hard', legs)), []);
  assert.deepEqual(overlap(S('a', '2026-12-14', '10:00', 'hard', legs), S('b', '2026-12-15', '10:00', 'hard', chest)), []);
  assert.deepEqual(overlap(S('a', '2026-12-14', '10:00', 'easy', legs), S('b', '2026-12-14', '18:00', 'hard', legs)), []);
});

check('assess explains overlap and three hard days in a row', () => {
  const ss = [S('Mon legs', '2026-12-14', '10:00', 'hard', legs), S('Tue legs', '2026-12-15', '10:00', 'hard', legs), S('Wed chest', '2026-12-16', '10:00', 'hard', chest)];
  const is = assess(ss, week);
  const o = is.find(i => i.rule === 'overlap');
  assert.deepEqual(o.ids, ['Mon legs', 'Tue legs']);
  assert.match(o.why, /48 h/);
  assert.ok(is.some(i => i.rule === 'hard-days' && i.date === '2026-12-16'));
  assert.ok(!is.some(i => i.rule === 'strength')); // 3 strength sessions: fine
  assert.equal(penalty([]), 0);
});

check('strength frequency and rest spread notes', () => {
  const one = assess([S('x', '2026-12-15', '10:00', 'moderate', chest)], week);
  assert.ok(one.some(i => i.rule === 'strength' && /1 strength session /.test(i.text)));
  const six = ['14', '15', '16', '17', '18', '19'].map((d, i) => S('d' + i, `2026-12-${d}`, '10:00', 'moderate', i % 2 ? chest : legs, { strength: false }));
  const is = assess(six, week);
  assert.ok(is.some(i => i.rule === 'no-rest'));
  assert.ok(!assess([...six.slice(0, 3), S('easy', '2026-12-17', '10:00', 'easy', {}), ...six.slice(4)], week).some(i => i.rule === 'no-rest'));
});

check('readiness: very sore or low energy flags planned sessions that day', () => {
  const ss = [S('pump', '2026-12-18', '12:00', 'hard', legs)];
  assert.ok(assess(ss, { ...week, readiness: { '2026-12-18': { energy: 'normal', soreness: 'very' } } }).some(i => i.rule === 'readiness' && i.level === 'caution'));
  assert.ok(assess(ss, { ...week, readiness: { '2026-12-18': { energy: 'low', soreness: 'fresh' } } }).some(i => i.rule === 'readiness' && i.level === 'note'));
  assert.ok(!assess(ss, { ...week, readiness: { '2026-12-18': { skipped: true } } }).some(i => i.rule === 'readiness'));
  assert.ok(!assess([{ ...ss[0], done: true }], { ...week, readiness: { '2026-12-18': { soreness: 'very' } } }).some(i => i.rule === 'readiness'));
});

check('recovery status for Home', () => {
  assert.equal(recoveryStatus([], '2026-12-18').level, 'go');
  const y = S('BODYPUMP HEAVY', '2026-12-17', '10:00', 'hard', legs, { done: true });
  const r = recoveryStatus([y], '2026-12-18');
  assert.equal(r.level, 'easy'); assert.match(r.text, /Quads, Glutes and Hamstrings/);
  assert.equal(recoveryStatus([y], '2026-12-18', { '2026-12-18': { soreness: 'very' } }).text, 'Take it easy today: you feel very sore');
  const five = [14, 15, 16, 17, 18].map(d => S('d' + d, `2026-12-${d}`, '08:00', 'moderate', {}, { done: true }));
  assert.equal(recoveryStatus(five, '2026-12-18').level, 'rest');
});

const opt = (date, start, load, extra = {}) => ({ ...S('new', date, start, 'hard', load), label: `${date} ${start}`, rank: 0, ...extra });

check('re-plan picks a day without overlap, and prefers alternatives', () => {
  const sessions = [S('Thu legs', '2026-12-17', '10:00', 'hard', legs)];
  const frozen = JSON.stringify(sessions);
  const p = replan({ sessions, options: [opt('2026-12-18', '10:00', legs), opt('2026-12-20', '10:00', legs)], range: week });
  assert.equal(p.changes[0].option.date, '2026-12-20');
  assert.equal(JSON.stringify(sessions), frozen); // inputs unchanged
  const q = replan({ sessions: [], options: [opt('2026-12-18', '10:00', chest), opt('2026-12-19', '10:00', chest, { rank: 0.5, altId: 'a1' })], range: week });
  assert.equal(q.changes[0].option.altId, 'a1');
});

check('re-plan respects planned rest days and time clashes', () => {
  const sessions = [S('rest', '2026-12-18', '', 'rest', {}, { kind: 'rest', strength: false }), S('cardio', '2026-12-19', '10:00', 'moderate', {}, { strength: false })];
  const p = replan({ sessions, options: [opt('2026-12-18', '10:00', chest), opt('2026-12-19', '10:30', chest), opt('2026-12-20', '10:00', chest)], range: week });
  assert.equal(p.changes[0].option.date, '2026-12-20');
});

check('re-plan moves one other item only when it helps', () => {
  // The only free slot is the day before Saturday legs: moving legs to Sunday makes room.
  const sessions = [S('Sat legs', '2026-12-19', '10:00', 'hard', legs)];
  const p = replan({ sessions, options: [opt('2026-12-18', '10:00', legs)], moves: { 'Sat legs': [{ date: '2026-12-20', start: '10:00', label: 'Sun 20.12.' }] }, range: week });
  assert.equal(p.changes.length, 2);
  assert.deepEqual([p.changes[1].id, p.changes[1].to.date], ['Sat legs', '2026-12-20']);
  // No overlap to fix: nothing else is moved.
  const q = replan({ sessions, options: [opt('2026-12-15', '10:00', chest)], moves: { 'Sat legs': [{ date: '2026-12-20', start: '10:00', label: 'Sun' }] }, range: week });
  assert.equal(q.changes.length, 1);
});

check('re-plan suggests skipping when every slot makes the week worse', () => {
  const sessions = [S('Fri legs', '2026-12-18', '10:00', 'hard', legs), S('Sun legs', '2026-12-20', '10:00', 'hard', legs)];
  const p = replan({ sessions, options: [opt('2026-12-19', '10:00', legs)], range: week });
  assert.ok(p.skip);
  assert.ok(replan({ sessions: [], options: [], range: week }).skip);
});

check('workouts already logged count, and the stored log is not changed', () => {
  const v4 = JSON.parse(fs.readFileSync(new URL('./fixtures/v4.json', import.meta.url)));
  const before = JSON.stringify(v4.log);
  for (const l of v4.log) { // a checked-in class, a typeless old entry, an "other" workout
    const w = weekLoad({ log: [l], days: [l.date], profileOf: () => null });
    assert.ok(Object.keys(w.done).length, `${l.name} gives no load`);
    assert.ok(effortOf({ type: l.type }));
  }
  assert.equal(JSON.stringify(v4.log), before);
});

console.log(`${checks} training checks passed`);
