// Guards on-device data across app updates. Runs in CI before every deploy.
// node tools/test-storage.mjs
import fs from 'fs';
import assert from 'assert/strict';
import { STORAGE_KEY, SCHEMA_VERSION, migrate, load, normalize } from '../www/js/store.js';

const dir = new URL('./fixtures/', import.meta.url);
const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
};

// Every value in `before` must still be present (deeply) in `after`; `after` may only add.
function assertKept(before, after, path = '$') {
  if (Array.isArray(before)) {
    assert.ok(Array.isArray(after), `${path} is no longer an array`);
    assert.ok(after.length >= before.length, `${path} lost items (${before.length} -> ${after.length})`);
    before.forEach((v, i) => assertKept(v, after[i], `${path}[${i}]`));
  } else if (before && typeof before === 'object') {
    assert.ok(after && typeof after === 'object', `${path} is no longer an object`);
    for (const k of Object.keys(before)) {
      if (k === 'schemaVersion') continue;
      assert.ok(k in after, `${path}.${k} was dropped`);
      assertKept(before[k], after[k], `${path}.${k}`);
    }
  } else assert.deepEqual(after, before, `${path} changed`);
}

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`ok  ${name}`); };

// 1. A fixture exists for every released schema version.
for (let v = 0; v <= SCHEMA_VERSION; v++)
  check(`fixture v${v} exists`, () => assert.ok(fs.existsSync(new URL(`v${v}.json`, dir)), `add tools/fixtures/v${v}.json`));

for (let v = 0; v <= SCHEMA_VERSION; v++) {
  const raw = fs.readFileSync(new URL(`v${v}.json`, dir), 'utf8');
  const data = JSON.parse(raw);

  // 2. Upgrading keeps every piece of user data, including fields this version doesn't know.
  check(`v${v} -> v${SCHEMA_VERSION} keeps all data`, () => {
    const { state, from } = migrate(data);
    assert.equal(from, v);
    assert.equal(state.schemaVersion, SCHEMA_VERSION);
    assertKept(data, state);
  });

  // 3. Upgrading is idempotent: running it again changes nothing.
  check(`v${v} upgrade is idempotent`, () => {
    const once = migrate(data).state;
    assert.deepEqual(migrate(once).state, once);
  });

  // 4. Loading from storage backs up the original before upgrading older data.
  check(`v${v} load backs up before upgrading`, () => {
    const st = memory({ [STORAGE_KEY]: raw });
    const r = load(st);
    assertKept(data, r.state);
    if (v < SCHEMA_VERSION) assert.equal(st.map.get(`${STORAGE_KEY}.backup.v${v}`), raw);
  });
}

// 4b. v1 -> v2: single-value filters become multi-select arrays; the old fields stay.
check('v1 filters convert to v2 arrays', () => {
  const v1 = JSON.parse(fs.readFileSync(new URL('v1.json', dir)));
  const s = migrate({ ...v1, prefs: { ...v1.prefs, day: '3', tod: 'midday', plan: 'team' } }).state;
  assert.deepEqual([s.prefs.days, s.prefs.tods, s.prefs.plans], [[3], ['midday'], ['team']]);
  assert.equal(s.prefs.day, '3');
  const all = migrate({ ...v1, prefs: { ...v1.prefs, day: 'all', tod: 'all', plan: 'all' } }).state;
  assert.deepEqual([all.prefs.days, all.prefs.tods, all.prefs.plans, all.prefs.allStudios], [[], [], [], false]);
});

// 4c. v2 -> v3: rewards and badgesSeen added; log entries untouched (no type guessed).
check('v2 upgrade adds rewards and leaves the log as is', () => {
  const v2 = JSON.parse(fs.readFileSync(new URL('v2.json', dir)));
  const s = migrate(v2).state;
  assert.deepEqual(s.rewards.map(r => [r.at, r.text, r.receivedAt]), [[2, '', null], [5, '', null], [10, '', null]]);
  assert.equal(s.badgesSeen, null);
  assert.deepEqual(s.log, v2.log.map(l => ({ ...l, friends: l.friends || [] })));
  assert.ok(s.log.every(l => !('type' in l)));
});

// 4d. v3 -> v4: an empty "me" is added; an existing one is kept.
check('v3 upgrade adds me', () => {
  const v3 = JSON.parse(fs.readFileSync(new URL('v3.json', dir)));
  assert.deepEqual(migrate(v3).state.me, { name: '', phone: '', asked: false });
  assert.deepEqual(migrate({ ...v3, me: { name: 'Chris', extra: 1 } }).state.me, { name: 'Chris', phone: '', asked: false, extra: 1 });
});

// 4e. v4 -> v5: activities and training times added; agenda and log untouched.
check('v4 upgrade adds activities and training times', () => {
  const v4 = JSON.parse(fs.readFileSync(new URL('v4.json', dir)));
  const s = migrate(v4).state;
  assert.deepEqual(s.activities, []);
  assert.deepEqual(s.prefs.train, { tod: 'day', from: '08:00', to: '16:00', days: {}, priority: { name: 'BODYPUMP', times: ['10:00', '11:00', '12:00', '13:00'] },
    suggest: { intense: 3, classes: ['BODYPUMP', 'YOGA', 'ZUMBA'] } });
  assert.deepEqual(s.agenda, v4.agenda);
  // A partial or newer train object keeps its own values and unknown fields.
  const t = migrate({ ...v4, prefs: { ...v4.prefs, train: { to: '15:00', extra: 1, priority: { name: 'ZUMBA' } } } }).state.prefs.train;
  assert.deepEqual([t.from, t.to, t.extra, t.priority.name, t.priority.times.length], ['08:00', '15:00', 1, 'ZUMBA', 4]);
  // Defaults are fresh objects: changing one state's settings never leaks into another.
  s.prefs.train.days[1] = { off: true }; s.prefs.train.priority.times.push('14:00');
  assert.deepEqual(migrate(v4).state.prefs.train.days, {});
  assert.equal(migrate(v4).state.prefs.train.priority.times.length, 4);
});

// 4f. v5 -> v6: empty templates and custom exercises added; activities and log untouched.
check('v5 upgrade adds templates and custom exercises', () => {
  const v5 = JSON.parse(fs.readFileSync(new URL('v5.json', dir)));
  const s = migrate(v5).state;
  assert.deepEqual([s.templates, s.customExercises], [[], []]);
  assert.deepEqual(s.activities, v5.activities);
  assert.deepEqual(s.log, v5.log);
});

// 4g. v6 -> v7: an empty readiness map is added; an existing one is kept.
check('v6 upgrade adds readiness', () => {
  const v6 = JSON.parse(fs.readFileSync(new URL('v6.json', dir)));
  assert.deepEqual(migrate(v6).state.readiness, {});
  assert.deepEqual(migrate({ ...v6, readiness: { '2026-12-18': { energy: 'high', x: 1 } } }).state.readiness, { '2026-12-18': { energy: 'high', x: 1 } });
});

// 4h. v7 -> v8: suggestion settings are added; existing training times, rewards and activity types are kept.
check('v7 upgrade adds suggestion settings and keeps the rest', () => {
  const v7 = JSON.parse(fs.readFileSync(new URL('v7.json', dir)));
  const s = migrate(v7).state;
  assert.deepEqual(s.prefs.train.suggest, { intense: 3, classes: ['BODYPUMP', 'YOGA', 'ZUMBA'] });
  assert.deepEqual(s.prefs.train.priority, v7.prefs.train.priority);
  assert.deepEqual(s.rewards, v7.rewards);
  const custom = migrate({ ...v7, prefs: { ...v7.prefs, train: { ...v7.prefs.train, suggest: { intense: 4, classes: ['YOGA'], extra: 1 } } } }).state;
  assert.deepEqual(custom.prefs.train.suggest, { intense: 4, classes: ['YOGA'], extra: 1 });
  const typed = migrate({ ...v7, activities: [{ id: 'x', kind: 'strength', type: 'upper', date: '2026-12-20' }] }).state;
  assert.equal(typed.activities[0].type, 'upper');
});

// 5. Unreadable data is quarantined, never overwritten.
check('corrupt data is quarantined', () => {
  const st = memory({ [STORAGE_KEY]: '{"agenda": [ broken' });
  const r = load(st);
  assert.ok(r.corrupt);
  assert.equal(st.map.get(STORAGE_KEY), '{"agenda": [ broken');
  assert.ok([...st.map.keys()].some(k => k.startsWith(`${STORAGE_KEY}.corrupt.`)));
});

// 6. Data written by a newer app version is not downgraded or stripped by an older app.
check('newer data is left intact', () => {
  const newer = { ...JSON.parse(fs.readFileSync(new URL(`v${SCHEMA_VERSION}.json`, dir))), schemaVersion: SCHEMA_VERSION + 1, futureFeature: { x: 1 } };
  const r = migrate(newer);
  assert.ok(r.newer);
  assert.equal(r.state.schemaVersion, SCHEMA_VERSION + 1);
  assertKept(newer, r.state);
});

// 7. Empty or partial data gets every default (no crashes on first run or old partial saves).
check('partial data is completed', () => {
  const s = normalize({ prefs: { weeklyGoal: 4 }, agenda: [{ id: 'a' }] });
  assert.equal(s.prefs.weeklyGoal, 4);
  assert.deepEqual(s.prefs.studios, []);
  assert.deepEqual(s.agenda[0].friends, []);
  assert.equal(s.agenda[0].status, 'planned');
  assert.deepEqual(s.log, []);
});

console.log(`${checks} storage checks passed (schema v${SCHEMA_VERSION})`);
