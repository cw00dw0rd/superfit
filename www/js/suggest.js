// "Suggest plan": fills the open days of a week from simple, hard-coded rules based on published guidelines.
// Pure functions, tested by tools/test-suggest.mjs. Nothing here changes stored data.
//
//   R1  every major muscle group (push, pull, legs) gets 2+ strength sessions a week   (ACSM 2026; WHO 2020; Schoenfeld 2016)
//   R2  no hard work on the same muscles within 48 h (24 h after a moderate session)  (training.js overlap rule)
//   R3  about 150 cardio minutes a week; vigorous counts double                       (WHO 2020; Willis 2012)
//   R4  cardio on non-strength days, never a second session on a strength day          (concurrent-training meta-analysis 2021)
//   R5  at least 1 full rest day (2 with 4+ strength sessions); never 3 hard days in a row
//   R6  free days stay rest days; one light extra only when check-ins or recent weeks show you're well recovered
//
// A session (built in app.js): { id, name, date, start?, effort, load, strength, cls, kind, done, aero }
// A candidate: { date, slot: 'full'|'upper'|'lower'|'cardio'|'light', label, session, pref?, option }

import { assess } from './training.js';
import { weekDays, parseYmd, ymd } from './plan.js';

export const GROUPS = { push: ['chest', 'shoulders', 'triceps'], pull: ['lats', 'traps', 'biceps'], legs: ['quads', 'hamstrings', 'glutes'] };
export const GROUP_LABEL = { push: 'push (chest, shoulders, triceps)', pull: 'pull (back, biceps)', legs: 'legs' };
const HIT = 4;            // load units in a group for a session to count as training it
export const CARDIO_TARGET = 150;
const MAX_CARDIO = 2;     // suggested cardio sessions a week at most; the rest of R3 can be walking or cycling
export const SPLITS = { 1: ['full'], 2: ['full', 'full'], 3: ['full', 'upper', 'lower'], 4: ['upper', 'lower', 'upper', 'lower'],
  5: ['upper', 'lower', 'full', 'upper', 'lower'], 6: ['upper', 'lower', 'full', 'upper', 'lower', 'full'] };
const SLOT_GROUPS = { full: ['push', 'pull', 'legs'], upper: ['push', 'pull'], lower: ['legs'] };
const shift = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };

// R3: cardio minutes credited to a session. Cardio counts fully, vigorous (intensity 4–5) double,
// strength classes (e.g. BODYPUMP, high reps) half; own strength workouts, yoga and rest count nothing.
export function aerobicMinutes({ type, intensity, minutes, cls }) {
  const m = +minutes || 0;
  if (type === 'cardio') return intensity >= 4 ? 2 * m : m;
  if (cls && ['full', 'upper', 'lower'].includes(type) && intensity >= 3) return m / 2;
  return 0;
}

// R1: which groups a session trains.
export const groupsOf = s => (s.strength && s.effort !== 'easy' && s.effort !== 'rest'
  ? Object.keys(GROUPS).filter(g => GROUPS[g].reduce((a, m) => a + (s.load?.[m] || 0), 0) >= HIT) : []);
export function hits(sessions) {
  const out = { push: 0, pull: 0, legs: 0 };
  for (const s of sessions) for (const g of groupsOf(s)) out[g]++;
  return out;
}

// R6: how recovered you've been. readiness = the stored daily check; restedWeeks = the previous two weeks were well rested.
export function trend(readiness, today, restedWeeks = false) {
  const last7 = Object.entries(readiness || {}).filter(([d, r]) => d <= today && d > shift(today, -7) && r && !r.skipped && r.energy);
  const tired = last7.filter(([, r]) => r.energy === 'low' || r.soreness === 'very').length;
  if (tired >= 2) return 'tired';
  if ((last7.length >= 3 && tired === 0) || restedWeeks) return 'good';
  return 'normal';
}

// R5/R2 check for a past week: training happened, a full rest day, no recovery cautions.
export function wellRested(sessions, from) {
  const to = shift(from, 6), days = weekDays(from), week = sessions.filter(s => s.date >= from && s.date <= to && s.kind !== 'rest');
  if (week.length < 2) return false;
  const rest = days.filter(d => !week.some(s => s.date === d)).length;
  return rest >= 1 && !cautions(sessions, from, to);
}

const cautions = (sessions, from, to) => assess(sessions, { from, to }).filter(i => i.rule === 'overlap' || i.rule === 'hard-days').length;

// Strength sessions already in the week cover split slots: by their type, else a full slot, else any.
function missingSlots(split, existing) {
  const slots = [...split];
  for (const s of existing) {
    const g = groupsOf(s), type = g.length === 3 ? 'full' : g.includes('legs') ? 'lower' : g.length ? 'upper' : null;
    if (!type) continue;
    const i = [slots.indexOf(type), slots.indexOf('full'), 0].find(x => x >= 0 && x < slots.length);
    if (i !== undefined && slots.length) slots.splice(i, 1);
  }
  return slots;
}

// days: open dates (today on) of the week; context: sessions from the previous Monday to this Sunday;
// candidates: options for open days; intense: strength sessions wanted; readiness, restedWeeks for R6.
export function suggestWeek({ week, days, context, candidates, intense = 3, readiness = {}, today, restedWeeks = false }) {
  const from = week[0], to = week[6];
  const state = trend(readiness, today, restedWeeks);
  const inWeek = s => s.date >= from && s.date <= to;
  const existing = context.filter(inWeek);
  const busy = new Set(existing.map(s => s.date));                  // days with anything planned or done stay as they are
  const free = days.filter(d => !busy.has(d));
  const strengthN = Math.max(intense, existing.filter(s => s.strength).length);
  const minRest = state === 'tired' || strengthN >= 4 ? 2 : 1;
  let all = [...context];
  const picked = [], notes = [];
  const restDays = () => week.filter(d => !all.some(s => inWeek(s) && s.date === d && s.kind !== 'rest')).length;
  const take = (c, why) => { all = [...all, c.session]; picked.push({ ...c, why }); free.splice(free.indexOf(c.date), 1); };
  const before = { hits: hits(existing), aero: existing.reduce((a, s) => a + (s.aero || 0), 0), rest: restDays() };

  // 1. Strength: fill the split's missing slots, spread out, without recovery cautions (R1, R2, R5).
  const slots = missingSlots(SPLITS[Math.min(6, Math.max(1, intense))] || SPLITS[3], existing.filter(s => s.strength));
  const gap = state === 'tired' ? 15 : 5;
  for (const slot of slots) {
    if (restDays() - 1 < minRest) { notes.push('Not enough free days left for every strength session and your rest days.'); break; }
    const base = cautions(all, from, to);
    let best = null;
    for (const c of candidates.filter(c => c.slot === slot && free.includes(c.date))) {
      const trial = [...all, c.session];
      if (cautions(trial, from, to) > base) continue;
      const near = [-1, 1].filter(n => all.some(s => s.strength && s.date === shift(c.date, n))).length;
      const score = (c.pref || 0) - near * gap - (free.indexOf(c.date) * 0.1);
      if (!best || score > best.score) best = { c, score };
    }
    if (!best) { notes.push(`No day without a recovery clash for a ${slot === 'full' ? 'full-body' : slot + '-body'} session.`); continue; }
    take(best.c, null); // reasons are written in date order at the end
  }

  // 2. Cardio on free non-strength days until about 150 minutes, keeping the rest days (R3, R4, R5).
  let aero = all.filter(inWeek).reduce((a, s) => a + (s.aero || 0), 0), cardioN = 0;
  while (aero < CARDIO_TARGET && cardioN < MAX_CARDIO && restDays() - 1 >= minRest) {
    const base = cautions(all, from, to);
    const opts = candidates.filter(c => c.slot === 'cardio' && free.includes(c.date) && cautions([...all, c.session], from, to) <= base);
    if (!opts.length) break;
    const best = opts.reduce((a, c) => ((c.pref || 0) + Math.min(c.session.aero, CARDIO_TARGET - aero) / 10 > (a.pref || 0) + Math.min(a.session.aero, CARDIO_TARGET - aero) / 10 ? c : a));
    aero += best.session.aero; cardioN++;
    take(best, null);
  }
  if (aero < CARDIO_TARGET) notes.push(`About ${Math.ceil((CARDIO_TARGET - aero) / 5) * 5} more cardio minutes would reach ${CARDIO_TARGET}: a brisk walk or cycling counts.`);

  // 3. R6: one light extra when you've been recovering well; every other free day is a rest day.
  if (state === 'good' && restDays() - 1 >= minRest) {
    const hard = d => all.some(s => s.date === shift(d, -1) && (s.effort === 'hard' || s.effort === 'moderate'));
    const opts = candidates.filter(c => c.slot === 'light' && free.includes(c.date) && cautions([...all, c.session], from, to) === cautions(all, from, to));
    const best = opts.sort((a, b) => hard(b.date) - hard(a.date) || (b.pref || 0) - (a.pref || 0))[0];
    if (best) take(best, `variety: ${restedWeeks ? 'your last two weeks were well rested' : 'your check-ins look good'}`);
  }
  if (state === 'tired') notes.push('Your check-ins suggest extra rest this week, so strength days are spread out.');
  for (const d of [...free]) {
    const prev = all.filter(s => s.date === shift(d, -1) && s.kind !== 'rest');
    const why = prev.some(s => s.effort === 'hard' || s.strength) ? 'recovery after a strength day' : 'a full rest day';
    take({ date: d, slot: 'rest', label: 'Rest day', session: { id: `rest-${d}`, name: 'Rest day', date: d, kind: 'rest', effort: 'rest', load: {}, done: false, aero: 0 } }, why);
  }

  // R1 short with the strength count you chose: say which groups and what would cover them.
  const h = hits(all.filter(inWeek)), short = Object.keys(GROUPS).filter(g => h[g] < 2);
  if (short.length) notes.push(`Fewer than 2 strength sessions this week for ${short.join(' and ')}; ${short.includes('legs') && short.length === 1 ? 'a lower or full-body' : short.includes('legs') ? 'a full-body' : 'an upper or full-body'} session instead of another would cover ${short.length > 1 ? 'them' : 'it'} twice.`);
  // Running totals by date: "push 2×, pull 2× so far this week", "cardio 25 → 85 of 150 min".
  const wk = all.filter(inWeek), upTo = d => wk.filter(s => s.date <= d);
  for (const it of picked.sort((a, b) => a.date.localeCompare(b.date))) {
    if (it.why) continue;
    if (it.session.strength) {
      const h = hits(upTo(it.date));
      it.why = `${SLOT_GROUPS[it.slot].map(g => `${g} ${h[g]}×`).join(', ')} so far this week`;
    } else {
      const sum = list => Math.round(list.reduce((a, s) => a + (s.aero || 0), 0));
      it.why = `cardio ${sum(upTo(shift(it.date, -1)))} → ${sum(upTo(it.date))} of ${CARDIO_TARGET} min`;
    }
  }
  return {
    items: picked, notes, state,
    checks: { before, after: { hits: hits(wk), aero: wk.reduce((a, s) => a + (s.aero || 0), 0), rest: restDays() }, minRest },
  };
}
