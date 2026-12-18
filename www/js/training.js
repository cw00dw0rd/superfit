// Recovery-aware advice: simple, explainable rules of thumb (not a measure of biological recovery).
// Pure functions, tested by tools/test-training.mjs. Advice never blocks anything.
//
// A session: { id, name, date, start?, effort: 'hard'|'moderate'|'easy'|'rest', load: {muscle: units}, strength, done }
// Done sessions come from the workout log, planned ones from the planner; nothing is counted twice.

import { muscleLabel } from './muscles.js';

const WORKED = 4;                                  // load units at which a muscle counts as worked
const WINDOW = { hard: 48, moderate: 24, easy: 0, rest: 0 }; // hours a muscle needs after a session of this effort
const ORDER = { rest: 0, easy: 1, moderate: 2, hard: 3 };

// How demanding a session is, from class intensity (1–5) or, for workouts with exercises, the total load.
export function effortOf({ kind, type, intensity, load, exercises }) {
  if (kind === 'rest') return 'rest';
  if (intensity) return intensity >= 4 ? 'hard' : intensity === 3 ? 'moderate' : 'easy';
  if (exercises) { const t = Object.values(load || {}).reduce((a, b) => a + b, 0); return t >= 40 ? 'hard' : t >= 15 ? 'moderate' : 'easy'; }
  if (kind === 'mobility' || type === 'yoga' || type === 'other' || !type && !kind) return 'easy';
  return 'moderate';
}

const hours = s => Date.parse(`${s.date}T${s.start || '12:00'}:00Z`) / 36e5;
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const worked = s => Object.keys(s.load || {}).filter(m => s.load[m] >= WORKED);
const list = ms => { const l = ms.map(muscleLabel); return l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]; };
const ago = (a, b) => { const d = dayDiff(a.date, b.date); return d === 0 ? 'earlier that day' : d === 1 ? 'the day before' : `${d} days before`; };

// Muscles a session hits that an earlier, still-recovering session also worked.
export function overlap(a, b) {
  const h = hours(b) - hours(a);
  if (h <= 0 || h >= WINDOW[a.effort]) return [];
  const bw = new Set(worked(b));
  return worked(a).filter(m => bw.has(m));
}

// All issues touching [from, to] (inclusive dates). Each: { rule, level: 'note'|'caution', date, text, why, ids, weight }.
export function assess(sessions, { from, to, readiness = {} } = {}) {
  const ss = [...sessions].sort((a, b) => hours(a) - hours(b));
  const inRange = d => (!from || d >= from) && (!to || d <= to);
  const out = [];
  // 1. The same muscles loaded again before they had time to recover.
  for (let i = 0; i < ss.length; i++) for (let j = i + 1; j < ss.length; j++) {
    const a = ss[i], b = ss[j], m = overlap(a, b);
    if (!m.length || !inRange(b.date)) continue;
    out.push({ rule: 'overlap', level: 'caution', date: b.date, ids: [a.id, b.id], muscles: m, weight: 2 + m.length * 0.5,
      text: `${list(m)} again soon after ${a.name}`,
      why: `${b.name} works ${list(m)}, which ${a.name} (${a.effort}) ${a.done ? 'worked' : 'is planned to work'} ${ago(a, b)}. Muscles usually want about ${WINDOW[a.effort]} h after a ${a.effort} session.` });
  }
  // Per day: the hardest session, and whether anything was trained.
  const byDay = {};
  for (const s of ss) if (s.kind !== 'rest') { const d = byDay[s.date] || (byDay[s.date] = { max: 'rest', ids: [] }); if (ORDER[s.effort] > ORDER[d.max]) d.max = s.effort; d.ids.push(s.id); }
  const dates = Object.keys(byDay).sort();
  // 2. Three or more hard days in a row; 4. six or more training days in a row without an easy or rest day.
  const runs = (test, min, make) => {
    let run = [];
    const flush = () => { if (run.length >= min && inRange(run.at(-1))) out.push(make(run)); run = []; };
    for (const d of dates) {
      if (!test(byDay[d])) { flush(); continue; }
      if (run.length && dayDiff(run.at(-1), d) !== 1) flush();
      run.push(d);
    }
    flush();
  };
  runs(d => d.max === 'hard', 3, run => ({ rule: 'hard-days', level: 'caution', date: run.at(-1), ids: run.flatMap(d => byDay[d].ids), weight: 3,
    text: `${run.length} hard days in a row`, why: `Hard sessions on ${run.length} consecutive days leave little time to recover. An easier day in between usually helps.` }));
  runs(d => ORDER[d.max] >= 2, 6, run => ({ rule: 'no-rest', level: 'note', date: run.at(-1), ids: run.flatMap(d => byDay[d].ids), weight: 1,
    text: `${run.length} training days without a break`, why: 'A rest or easy day every week helps you recover and keep going.' }));
  // 3. Strength sessions in a full week.
  if (from && to && dayDiff(from, to) === 6) {
    const n = ss.filter(s => s.strength && inRange(s.date)).length;
    if (n < 2) out.push({ rule: 'strength', level: 'note', date: to, ids: [], weight: 1, text: `${n} strength session${n === 1 ? '' : 's'} this week`, why: 'Two or more strength sessions a week is a common target.' });
    if (n > 5) out.push({ rule: 'strength', level: 'note', date: to, ids: [], weight: 0.5, text: `${n} strength sessions this week`, why: 'Plenty of strength work; keep at least one rest day.' });
  }
  // 5. How you said you feel today, for sessions still planned that day.
  for (const [date, r] of Object.entries(readiness)) {
    if (!inRange(date) || r.skipped) continue;
    for (const s of ss.filter(x => x.date === date && !x.done && ORDER[x.effort] >= 2)) {
      if (r.soreness === 'very') out.push({ rule: 'readiness', level: 'caution', date, ids: [s.id], weight: 1.5, text: `You feel very sore: ${s.name}`, why: `You said you feel very sore today. Consider a lighter session or moving ${s.name}.` });
      else if (r.energy === 'low' && s.effort === 'hard') out.push({ rule: 'readiness', level: 'note', date, ids: [s.id], weight: 1, text: `Low energy: ${s.name}`, why: `You said your energy is low today. Consider a lighter session or moving ${s.name}.` });
    }
  }
  return out;
}

export const penalty = issues => issues.reduce((a, i) => a + i.weight, 0);

// The one-line recovery status for today, from what you did recently and how you feel.
export function recoveryStatus(sessions, today, readiness = {}) {
  const r = readiness[today];
  if (r?.soreness === 'very') return { level: 'easy', text: 'Take it easy today: you feel very sore' };
  const now = hours({ date: today, start: '23:59' });
  const recent = sessions.filter(s => s.done && s.date <= today && now - hours(s) < WINDOW[s.effort] + 12 && worked(s).length);
  const tired = [...new Set(recent.filter(s => s.effort === 'hard' || dayDiff(s.date, today) === 0).flatMap(worked))];
  // Training days in a row up to today (or yesterday).
  let streak = 0;
  for (let d = today; ; d = addDays(d, -1)) {
    if (sessions.some(s => s.done && s.date === d && ORDER[s.effort] >= 2)) streak++;
    else if (d !== today) break;
    if (streak > 14) break;
  }
  if (streak >= 5) return { level: 'rest', text: `A rest day would fit well: ${streak} training days in a row`, tired };
  if (r?.energy === 'low') return { level: 'easy', text: 'Low energy today: an easy session or rest would fit', tired };
  if (tired.length) return { level: 'easy', text: `Go easy on ${list(tired.slice(0, 3))}: worked hard recently`, tired };
  return { level: 'go', text: 'Good to go', tired };
}

// Re-plan the week after a skipped workout. Deterministic; never changes its inputs.
//   sessions: the week (done + planned, without the skipped item) plus a few days before it
//   options:  places for the skipped workout [{ ...session, id: 'new', rank, label, altId? }]
//   moves:    { [id]: [placements: { date, start, label, classId? }] } for planned items that may move
//   range:    { from, to, readiness }
// Returns the best proposal: { skip: true, reasons } or { changes, before, after, reasons }.
const VALUE = 2.5;   // doing the workout is worth this much penalty
const MOVE = 0.75;   // moving another item costs this much
export function replan({ sessions, options, moves = {}, range }) {
  const score = ss => penalty(assess(ss, range));
  const clash = (s, ss) => ss.some(o => o.date === s.date && o.id !== s.id && (o.kind === 'rest' && !o.done
    || !o.done && s.start && o.start && Math.abs(hours(o) - hours(s)) < 1.5));
  const base = score(sessions);
  let best = { skip: true, pen: base, n: 0 };
  const consider = (p) => { if (p.pen < best.pen - 1e-9 || (Math.abs(p.pen - best.pen) < 1e-9 && !best.skip && p.n < best.n)) best = p; };
  for (const o of options) {
    if (clash(o, sessions)) continue;
    const s1 = [...sessions, o];
    consider({ changes: [{ type: 'add', option: o }], pen: score(s1) - VALUE - (o.rank || 0), n: 1, ss: s1 });
    // Try moving one planned item that now overlaps with the new session.
    const issues = assess(s1, range).filter(i => (i.rule === 'overlap' || i.rule === 'hard-days') && i.ids.includes('new'));
    const others = [...new Set(issues.flatMap(i => i.ids))].filter(id => id !== 'new' && moves[id]);
    for (const id of others) {
      const x = sessions.find(s => s.id === id);
      for (const pl of moves[id]) {
        const moved = { ...x, date: pl.date, start: pl.start };
        const rest = s1.filter(s => s.id !== id);
        if (clash(moved, rest)) continue;
        const s2 = [...rest, moved];
        consider({ changes: [{ type: 'add', option: o }, { type: 'move', id, name: x.name, from: { date: x.date, start: x.start }, to: pl }], pen: score(s2) - VALUE - (o.rank || 0) + MOVE, n: 2, ss: s2 });
      }
    }
  }
  const before = assess(sessions, range);
  if (best.skip) return { skip: true, before, reasons: [options.length ? 'Every free slot this week would clash with recovery or your other plans, so skipping it this week is the lighter choice.' : 'No other session of it fits in the rest of this week.'] };
  const after = assess(best.ss, range), add = best.changes[0].option;
  const reasons = [`${add.label}${add.why ? ` (${add.why})` : ''}.`];
  const left = after.filter(i => i.rule === 'overlap' && i.ids.includes('new'));
  reasons.push(left.length ? `Still close to: ${left.map(i => i.text).join('; ')}.` : 'No muscle overlap with the sessions around it.');
  if (best.changes[1]) reasons.push(`Moves ${best.changes[1].name} to ${best.changes[1].to.label}, so the same muscles get time to recover.`);
  return { changes: best.changes, before, after, reasons };
}
