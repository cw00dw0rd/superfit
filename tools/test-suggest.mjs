// "Suggest plan" rules R1–R6. node tools/test-suggest.mjs
import assert from 'assert/strict';
import { suggestWeek, aerobicMinutes, hits, groupsOf, trend, wellRested, CARDIO_TARGET } from '../www/js/suggest.js';
import { TYPE_PROFILES, profileLoad } from '../www/js/muscles.js';
import { weekDays } from '../www/js/plan.js';

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok  ${name}`); };
const PUMP = { chest: 0.6, shoulders: 0.6, biceps: 0.5, triceps: 0.6, lats: 0.6, traps: 0.3, abs: 0.5, obliques: 0.3, lowerback: 0.4, glutes: 0.7, quads: 0.8, hamstrings: 0.5, calves: 0.2 };
const ZUMBA = { quads: 0.3, glutes: 0.3, calves: 0.4, abs: 0.2 }, YOGA = { abs: 0.2, lowerback: 0.2, hamstrings: 0.2, shoulders: 0.2 };
const week = weekDays('2026-12-21'); // Mon 21 – Sun 27
const ses = (id, date, o) => ({ id, name: id, date, done: false, cls: false, kind: 'strength', strength: true, effort: 'moderate', aero: 0, ...o });
const own = (type, date) => ses(`${type}-${date}`, date, { load: profileLoad(TYPE_PROFILES[type], 3, 60) });
const pump = date => ses(`pump-${date}`, date, { cls: true, kind: undefined, load: profileLoad(PUMP, 3, 50), aero: aerobicMinutes({ type: 'full', intensity: 3, minutes: 50, cls: true }) });
// Options like app.js builds them: own workouts every day, BODYPUMP Tue/Thu (favourite), Zumba Wed, Yoga Sat.
function candidates(days) {
  const out = [];
  for (const d of days) {
    for (const t of ['full', 'upper', 'lower']) out.push({ date: d, slot: t, label: t, pref: 2, session: own(t, d) });
    out.push({ date: d, slot: 'cardio', label: 'Cardio', pref: 0, session: ses(`cardio-${d}`, d, { kind: 'cardio', strength: false, load: profileLoad(TYPE_PROFILES.cardio, 3, 45), aero: 45 }) });
    out.push({ date: d, slot: 'light', label: 'Mobility', pref: 0, session: ses(`mob-${d}`, d, { kind: 'mobility', strength: false, effort: 'easy', load: profileLoad(YOGA, 1, 30) }) });
  }
  for (const d of [week[1], week[3]].filter(x => days.includes(x))) out.push({ date: d, slot: 'full', label: 'BODYPUMP', pref: 3, session: pump(d) });
  if (days.includes(week[2])) out.push({ date: week[2], slot: 'cardio', label: 'ZUMBA', pref: 1, session: ses(`zumba-${week[2]}`, week[2], { cls: true, kind: undefined, strength: false, load: profileLoad(ZUMBA, 3, 60), aero: 60 }) });
  if (days.includes(week[5])) out.push({ date: week[5], slot: 'light', label: 'YOGA', pref: 1, session: ses(`yoga-${week[5]}`, week[5], { cls: true, kind: undefined, strength: false, effort: 'easy', load: profileLoad(YOGA, 1, 60) }) });
  return out;
}
const run = (o = {}) => suggestWeek({ week, days: week, context: [], candidates: candidates(o.days || week), intense: 3, today: '2026-12-21', ...o });
const strengthDays = r => r.items.filter(i => i.session.strength).map(i => i.date);
const adjacent = ds => ds.some((d, i) => i && +d.slice(8) - +ds[i - 1].slice(8) === 1);

check('R3 aerobic minutes: cardio full, vigorous double, strength classes half', () => {
  assert.equal(aerobicMinutes({ type: 'cardio', intensity: 3, minutes: 60 }), 60);
  assert.equal(aerobicMinutes({ type: 'cardio', intensity: 4, minutes: 45 }), 90);
  assert.equal(aerobicMinutes({ type: 'full', intensity: 3, minutes: 50, cls: true }), 25);
  assert.equal(aerobicMinutes({ type: 'upper', intensity: 3, minutes: 60 }), 0); // own strength workout
  assert.equal(aerobicMinutes({ type: 'yoga', intensity: 1, minutes: 60, cls: true }), 0);
  assert.deepEqual(groupsOf(own('upper', week[0])), ['push', 'pull']);
  assert.deepEqual(groupsOf(own('lower', week[0])), ['legs']);
  assert.deepEqual(groupsOf(pump(week[0])), ['push', 'pull', 'legs']);
});

check('R1 + R5: 3 intense = BODYPUMP + upper + lower, every group 2×, strength days spread out', () => {
  const r = run();
  const st = r.items.filter(i => i.session.strength);
  assert.deepEqual(st.map(i => i.slot).sort(), ['full', 'lower', 'upper']);
  assert.ok(st.some(i => i.label === 'BODYPUMP'), 'favourite class used for the full-body slot');
  assert.deepEqual(r.checks.after.hits, { push: 2, pull: 2, legs: 2 });
  assert.ok(!adjacent(strengthDays(r)), strengthDays(r).join());
  assert.ok(r.checks.after.rest >= 1);
  assert.equal(r.items.length, 7); // every open day gets a suggestion (rest included)
});

check('R1: 2 and 4 intense sessions', () => {
  assert.deepEqual(run({ intense: 2 }).checks.after.hits, { push: 2, pull: 2, legs: 2 });
  const r4 = run({ intense: 4 });
  assert.deepEqual(r4.items.filter(i => i.session.strength).map(i => i.slot).sort(), ['lower', 'lower', 'upper', 'upper']);
  assert.ok(r4.checks.after.rest >= 2 && r4.checks.minRest === 2);
});

check('R2: a hard leg day last Sunday keeps legs off Monday', () => {
  const sunday = ses('legs-sun', '2026-12-20', { done: true, effort: 'hard', load: { quads: 20, glutes: 18, hamstrings: 12 } });
  const r = run({ context: [sunday] });
  const mon = r.items.find(i => i.date === week[0]);
  assert.ok(!groupsOf(mon.session).includes('legs'), `${mon.label} on Monday`);
});

check('R3 + R4: cardio up to 2 sessions on non-strength days, with an honest note when short', () => {
  const r = run();
  const cardio = r.items.filter(i => i.slot === 'cardio'), st = strengthDays(r);
  assert.ok(cardio.length >= 1 && cardio.length <= 2);
  assert.ok(cardio.every(c => !st.includes(c.date)));
  assert.ok(cardio.some(c => c.label === 'ZUMBA'));
  const a = r.checks.after.aero;
  if (a < CARDIO_TARGET) assert.ok(r.notes.some(n => /more cardio minutes/.test(n)));
});

check('R5/R6: free days are rest days by default; tired check-ins add rest and no extras', () => {
  const normal = run();
  assert.equal(normal.state, 'normal');
  assert.equal(normal.items.filter(i => i.slot === 'light').length, 0);
  const tired = run({ readiness: { '2026-12-19': { energy: 'low', soreness: 'slight' }, '2026-12-20': { energy: 'normal', soreness: 'very' } } });
  assert.equal(tired.state, 'tired');
  assert.equal(tired.checks.minRest, 2);
  assert.ok(tired.checks.after.rest >= 2);
  assert.equal(tired.items.filter(i => i.slot === 'light').length, 0);
  assert.ok(tired.notes.some(n => /extra rest/.test(n)));
});

check('R6: good check-ins or two well-rested weeks give exactly one light extra; skipped check-ins are ignored', () => {
  const good = { '2026-12-18': { energy: 'high', soreness: 'fresh' }, '2026-12-19': { energy: 'normal', soreness: 'slight' }, '2026-12-20': { energy: 'normal', soreness: 'fresh' } };
  assert.equal(run({ readiness: good }).items.filter(i => i.slot === 'light').length, 1);
  assert.equal(run({ restedWeeks: true }).items.filter(i => i.slot === 'light').length, 1);
  assert.equal(trend({ a: { skipped: true }, '2026-12-19': { skipped: true }, '2026-12-20': { skipped: true } }, '2026-12-21'), 'normal');
  assert.equal(trend(good, '2026-12-28'), 'normal'); // older than 7 days
});

check('well-rested weeks need training, a full rest day and no cautions', () => {
  const from = '2026-12-14';
  const ok = [own('upper', '2026-12-14'), own('lower', '2026-12-16'), pump('2026-12-18')];
  assert.ok(wellRested(ok, from));
  assert.ok(!wellRested([own('upper', '2026-12-14')], from)); // barely trained
  const daily = Array.from({ length: 7 }, (_, i) => pump(`2026-12-${14 + i}`));
  assert.ok(!wellRested(daily, from));
});

check('existing plans count, their days stay untouched, and inputs are not changed', () => {
  const tue = { ...own('upper', week[1]), id: 'mine' };
  const ctx = [tue], cands = candidates(week.slice(2)), before = JSON.stringify([ctx, cands]);
  const r = suggestWeek({ week, days: week.slice(2), context: ctx, candidates: cands, intense: 3, today: week[2] });
  assert.ok(r.items.every(i => i.date >= week[2]));
  assert.deepEqual(r.items.filter(i => i.session.strength).map(i => i.slot).sort(), ['full', 'lower']);
  assert.deepEqual(r.checks.after.hits, { push: 2, pull: 2, legs: 2 });
  assert.equal(JSON.stringify([ctx, cands]), before);
  const busy = suggestWeek({ week, days: week, context: [{ ...own('full', week[0]), id: 'x' }], candidates: candidates(week), intense: 3, today: week[0] });
  assert.ok(!busy.items.some(i => i.date === week[0]));
});

check('days without options become rest days; hits() counts only strength sessions', () => {
  const r = run({ days: week, candidates: [] });
  assert.ok(r.items.every(i => i.slot === 'rest'));
  assert.ok(r.notes.some(n => /No day/.test(n)));
  assert.deepEqual(hits([{ ...own('upper', week[0]), strength: false }]), { push: 0, pull: 0, legs: 0 });
});

check('R1 short at your strength count: a note names the groups', () => {
  const ctx = [own('lower', week[0]), own('lower', week[2]), own('lower', week[4])];
  const r = suggestWeek({ week, days: week, context: ctx, candidates: candidates(week), intense: 3, today: week[0] });
  assert.equal(r.items.filter(i => i.session.strength).length, 0);
  assert.ok(r.notes.some(n => /for push and pull;/.test(n)), r.notes.join(' / '));
});

console.log(`${checks} suggest checks passed`);
