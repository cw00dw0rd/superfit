// Balance score, weekly trends, muscles over time and strength progression. node tools/test-progress.mjs
import fs from 'fs';
import assert from 'assert/strict';
import { balance, followThrough, weeks, muscleWeeks, strength, rewardWindow, addRewardTiers } from '../www/js/progress.js';
import { weekLoad } from '../www/js/muscles.js';

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok  ${name}`); };
const wk = { from: '2026-12-14', to: '2026-12-20' };
const upper = { chest: 9, triceps: 5, shoulders: 5, lats: 6 }, legs = { quads: 8, glutes: 7, hamstrings: 5 }, core = { abs: 4, biceps: 3 };
const S = (id, date, effort, load, extra = {}) => ({ id, name: id, date, start: '10:00', effort, load, strength: true, done: true, ...extra });
const part = (r, id) => r.parts.find(p => p.id === id);
const nStrength = n => Array.from({ length: n }, (_, i) => S(`s${i}`, `2026-12-${14 + i}`, 'easy', i % 2 ? legs : upper));

check('strength: 2–4 a week scores full, more scores less, never more than 25', () => {
  const pts = n => part(balance({ sessions: nStrength(n), ...wk }), 'strength').points;
  assert.deepEqual([0, 1, 2, 4, 5, 6].map(pts), [0, 12, 25, 25, 20, 15]);
  assert.ok(pts(6) < pts(4));
});

check('classes, muscle spread and the total add up', () => {
  const ss = [S('a', '2026-12-14', 'moderate', upper, { cls: true }), S('b', '2026-12-16', 'moderate', legs, { cls: true }), S('c', '2026-12-18', 'easy', core)];
  const r = balance({ sessions: ss, ...wk, goal: 3 });
  assert.equal(part(r, 'classes').points, 15);
  assert.equal(part(r, 'spread').points, 25); // chest, back, shoulders, arms, core, hips, legs
  assert.equal(r.total, r.parts.reduce((a, p) => a + p.points, 0));
  assert.equal(r.parts.reduce((a, p) => a + p.max, 0), 100);
  assert.match(part(balance({ sessions: [S('a', '2026-12-14', 'easy', legs)], ...wk }), 'spread').text, /not yet: chest/);
});

check('a rest day never lowers the score; recovery cautions do', () => {
  const busy = Array.from({ length: 7 }, (_, i) => S(`h${i}`, `2026-12-${14 + i}`, 'hard', i % 2 ? legs : upper));
  const rested = busy.filter(s => s.date !== '2026-12-17');
  const a = balance({ sessions: busy, ...wk }), b = balance({ sessions: rested, ...wk });
  assert.ok(part(b, 'recovery').points > part(a, 'recovery').points);
  assert.equal(part(a, 'recovery').points, 5); // no easy day, one run of hard days
  const twice = [S('a', '2026-12-14', 'hard', legs), S('b', '2026-12-15', 'hard', legs)];
  assert.match(part(balance({ sessions: twice, ...wk }), 'recovery').text, /1 recovery caution/);
  assert.equal(balance({ sessions: [], ...wk }).total, 0); // an empty week doesn't score for rest
});

check('follow-through: alternatives count once; nothing planned falls back to the weekly goal', () => {
  const items = [
    { id: '1', alt: 'g', date: '2026-12-15', status: 'done' }, { id: '2', alt: 'g', date: '2026-12-17', status: 'alt' },
    { id: '3', date: '2026-12-16', status: 'missed' }, { id: '4', date: '2026-12-19', status: 'planned' },
    { id: '5', date: '2026-12-18', status: 'cancelled' }, { id: '6', kind: 'rest', date: '2026-12-20', status: 'planned' },
    { id: '7', date: '2026-12-21', status: 'planned' },
  ];
  const f = followThrough(items, wk.from, wk.to);
  assert.deepEqual(f, { done: 1, skipped: 1, pending: 1 });
  assert.equal(part(balance({ sessions: [], ...wk, plan: f }), 'follow').points, 8); // 1 of 2
  assert.equal(part(balance({ sessions: [], ...wk, plan: f, projected: true }), 'follow').points, 10); // 2 of 3
  assert.equal(part(balance({ sessions: nStrength(2), ...wk, goal: 4 }), 'follow').points, 8); // 2 of 4, no plans
  assert.equal(part(balance({ sessions: nStrength(6), ...wk, goal: 3 }), 'follow').points, 15); // capped
});

check('weeks: counts per week over old entries, oldest first', () => {
  const v7 = JSON.parse(fs.readFileSync(new URL('./fixtures/v7.json', import.meta.url)));
  const w = weeks(10, { ...v7, today: '2026-12-18' });
  assert.equal(w.length, 10);
  assert.equal(w.at(-1).from, '2026-12-14');
  assert.equal(w.reduce((a, x) => a + x.done, 0), v7.log.filter(l => l.date >= w[0].from).length);
  assert.ok(w.every(x => x.kept <= x.planned && Number.isFinite(x.minutes)));
});

check('muscles over time: bands compare across weeks', () => {
  const loads = { '2026-12-07': { quads: 40 }, '2026-12-14': { quads: 10, chest: 40 } };
  const rows = muscleWeeks(['2026-12-07', '2026-12-14'], days => loads[days[0]] || {});
  const q = rows.find(r => r.id === 'quads').cells, c = rows.find(r => r.id === 'chest').cells;
  assert.deepEqual(q, [3, 1]);
  assert.deepEqual(c, [0, 3]);
  assert.equal(rows.length, 14);
});

check('strength: grouped by id or name, unticked sets ignored, best vs first', () => {
  const set = (kg, reps, done = true) => ({ kg, reps, done });
  const log = [
    { id: 'l2', date: '2026-12-10', exercises: [{ exId: 'squat', name: 'Squats', sets: [set(60, 8), set(65, 6), set(90, 5, false)] }] },
    { id: 'l1', date: '2026-12-03', exercises: [{ exId: 'squat', name: 'Squats', sets: [set(60, 6)] }, { name: 'Push-ups ', sets: [set(null, 12)] }] },
    { id: 'l3', date: '2026-12-17', exercises: [{ exId: 'squat', name: 'Squats', sets: [set(62.5, 8)] }, { name: 'push-ups', sets: [set(null, 15)] }] },
    { id: 'l4', date: '2026-12-18', name: 'BODYPUMP' },
  ];
  const before = JSON.stringify(log);
  const r = strength(log), sq = r.find(x => x.key === 'squat'), pu = r.find(x => x.key === 'push-ups');
  assert.deepEqual(sq.sessions.map(s => [s.date, s.kg, s.reps]), [['2026-12-03', 60, 6], ['2026-12-10', 65, 6], ['2026-12-17', 62.5, 8]]);
  assert.equal(sq.best.kg, 65);
  assert.ok(sq.improved && pu.improved);
  assert.equal(pu.last.reps, 15);
  assert.equal(r.length, 2);
  assert.equal(JSON.stringify(log), before);
});

check('the v7 fixture works end to end and is not changed', () => {
  const v7 = JSON.parse(fs.readFileSync(new URL('./fixtures/v7.json', import.meta.url)));
  const before = JSON.stringify(v7);
  const days = { from: '2026-12-14', to: '2026-12-20' };
  const sessions = v7.log.map(l => ({ id: l.id, name: l.name, date: l.date, effort: 'moderate', strength: !!l.exercises,
    cls: !!l.classId, load: weekLoad({ log: [l], days: [l.date] }).done, done: true }));
  const r = balance({ sessions, ...days, plan: followThrough([...v7.agenda, ...v7.activities], days.from, days.to), goal: v7.prefs.weeklyGoal });
  assert.ok(r.total >= 0 && r.total <= 100);
  assert.ok(strength(v7.log).length >= 1);
  assert.equal(JSON.stringify(v7), before);
});

check('rewards: a tier every 5 badges, three at a time, texts carried over, nothing lost', () => {
  assert.deepEqual(rewardWindow(0), [5, 10, 15]);
  assert.deepEqual(rewardWindow(14), [5, 10, 15]);
  assert.deepEqual(rewardWindow(15), [20, 25, 30]);
  assert.deepEqual(rewardWindow(31), [35, 40, 45]);
  const old = [{ at: 2, text: 'Bottle', receivedAt: '2026-10-22T19:00:00.000Z' }, { at: 5, text: 'Massage', receivedAt: null }, { at: 10, text: '', receivedAt: null, extra: 1 }];
  const before = JSON.stringify(old);
  const a = addRewardTiers(old, 7);
  assert.equal(a.added, 1);
  assert.deepEqual(a.rewards.map(r => r.at), [2, 5, 10, 15]);
  const b = addRewardTiers(a.rewards.map(r => (r.at === 15 ? { ...r, text: 'Shoes' } : r)), 16);
  assert.deepEqual(b.rewards.filter(r => r.at > 15).map(r => [r.at, r.text]), [[20, 'Massage'], [25, ''], [30, 'Shoes']]);
  assert.ok(b.rewards.some(r => r.at === 2 && r.receivedAt) && b.rewards.some(r => r.extra === 1));
  assert.equal(addRewardTiers(b.rewards, 16).added, 0);
  assert.equal(JSON.stringify(old), before);
});

console.log(`${checks} progress checks passed`);
