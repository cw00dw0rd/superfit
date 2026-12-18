// Planner logic: week dates, availability and class ranking. node tools/test-plan.mjs
import assert from 'assert/strict';
import { weekDays, availability, rankClasses } from '../www/js/plan.js';
import { trainDefaults } from '../www/js/store.js';

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok  ${name}`); };
const cls = (name, day, start, end) => ({ c: { name, day, start, end }, date: `2026-12-${13 + day}` });
const names = list => list.map(r => `${r.c.name} ${r.c.start}`);

check('week runs Monday to Sunday', () => {
  assert.deepEqual(weekDays('2026-12-18'), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  assert.deepEqual(weekDays('2026-12-14')[0], '2026-12-14');
  assert.deepEqual(weekDays('2026-12-20')[6], '2026-12-20');
  assert.deepEqual(weekDays('2027-01-01'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
});

check('a day setting overrides the usual window', () => {
  const t = { ...trainDefaults(), days: { 2: { from: '09:00', to: '15:00' }, 3: { off: true }, 6: { any: true } } };
  assert.deepEqual(availability(1, t), { from: '08:00', to: '16:00' });
  assert.deepEqual(availability(2, t), { from: '09:00', to: '15:00', custom: true });
  assert.deepEqual(availability(3, t), { off: true });
  assert.deepEqual(availability(6, t), { any: true });
});

check('daytime BODYPUMP at preferred times beats evening classes', () => {
  const r = rankClasses([cls('BODYPUMP', 1, '19:00', '19:50'), cls('BODYPUMP', 1, '12:00', '12:50'), cls('BODYPUMP', 1, '08:00', '08:50'), cls('ZUMBA', 1, '10:00', '10:50')], trainDefaults());
  assert.deepEqual(names(r), ['BODYPUMP 12:00', 'BODYPUMP 08:00', 'ZUMBA 10:00', 'BODYPUMP 19:00']);
  assert.ok(r[0].fits && r[0].reasons.includes('preferred BODYPUMP time'));
  assert.ok(!r[3].fits && r[3].reasons.includes('outside 08:00–16:00'));
});

check('preferred times keep their order: 10:00 first', () => {
  const r = rankClasses([cls('BODYPUMP', 2, '13:00', '13:50'), cls('BODYPUMP', 2, '11:00', '11:50'), cls('BODYPUMP', 2, '10:00', '10:50')], trainDefaults());
  assert.deepEqual(names(r), ['BODYPUMP 10:00', 'BODYPUMP 11:00', 'BODYPUMP 13:00']);
});

check('BODYPUMP HEAVY is not the priority class', () => {
  const r = rankClasses([cls('BODYPUMP HEAVY', 1, '10:00', '10:50')], trainDefaults());
  assert.ok(!r[0].reasons.includes('preferred BODYPUMP time'));
});

check('nothing fits: everything stays listed, closest first', () => {
  const t = { ...trainDefaults(), days: { 1: { off: true }, 2: { from: '09:00', to: '11:00' } } };
  const r = rankClasses([cls('A', 2, '19:00', '19:50'), cls('B', 2, '11:30', '12:20'), cls('C', 1, '10:00', '10:50')], t);
  assert.ok(r.every(x => !x.fits));
  assert.deepEqual(names(r), ['B 11:30', 'A 19:00', 'C 10:00']);
  assert.ok(r[2].reasons.includes('you’re unavailable that day'));
});

check('evening preference ranks evening classes first', () => {
  const t = { ...trainDefaults(), tod: 'evening', from: '17:00', to: '22:00' };
  assert.deepEqual(names(rankClasses([cls('A', 1, '10:00', '10:50'), cls('B', 1, '18:00', '18:50')], t)), ['B 18:00', 'A 10:00']);
});

check('adjust() can add to the score', () => {
  const r = rankClasses([cls('A', 1, '10:00', '10:50'), cls('B', 1, '11:00', '11:50')], trainDefaults(), it => it.c.name === 'B' && { score: 5, reason: 'balances your week' });
  assert.deepEqual(names(r), ['B 11:00', 'A 10:00']);
  assert.ok(r[0].reasons.includes('balances your week'));
});

console.log(`${checks} planner checks passed`);
