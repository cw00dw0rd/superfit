// Progress: the weekly balance score, weekly trends, muscles over time and strength progression.
// Pure functions, tested by tools/test-progress.mjs. Everything is read from the log and the planner;
// nothing here changes stored data. The score is a rule-of-thumb summary, not a fitness or health score.

import { weekDays, parseYmd, ymd } from './plan.js';
import { MUSCLES, levels, sumLoads } from './muscles.js';
import { assess } from './training.js';

export const GROUPS = [
  ['chest', 'chest', ['chest']], ['back', 'back', ['lats', 'traps', 'lowerback']], ['shoulders', 'shoulders', ['shoulders']],
  ['arms', 'arms', ['biceps', 'triceps', 'forearms']], ['core', 'core', ['abs', 'obliques']], ['hips', 'glutes & hips', ['glutes']],
  ['legs', 'legs', ['quads', 'hamstrings', 'calves']],
];
const LIGHT = 2; // load units at which a muscle counts as worked at least lightly
const ORDER = { rest: 0, easy: 1, moderate: 2, hard: 3 };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : w.endsWith('s') ? 'es' : 's'}`;
const shift = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };

// Planned items in [from, to], alternatives counted once (a group is done if any of it was done).
// pending = still planned; cancelled items don't count either way.
export function followThrough(items, from, to) {
  const groups = {};
  for (const e of items) if (e.kind !== 'rest' && e.date >= from && e.date <= to && e.status !== 'cancelled') (groups[e.alt || e.id] ||= []).push(e.status);
  const out = { done: 0, skipped: 0, pending: 0 };
  for (const st of Object.values(groups)) {
    if (st.includes('done')) out.done++;
    else if (st.includes('planned')) out.pending++;
    else if (st.includes('missed')) out.skipped++;
  }
  return out;
}

// One week's score. sessions: done (and, for "with your plan", planned) sessions from 3 days before `from` to `to`
// (each { id, date, effort, load, strength, cls, kind, done }); plan: followThrough(); projected: count pending as done.
export function balance({ sessions, from, to, plan = { done: 0, skipped: 0, pending: 0 }, goal = 3, projected = false, readiness = {} }) {
  const week = sessions.filter(s => s.date >= from && s.date <= to && s.kind !== 'rest');
  const days = weekDays(from);
  const parts = [];
  // Strength: 2–4 a week is the sweet spot; more doesn't score higher.
  const st = week.filter(s => s.strength).length;
  const stPts = st >= 6 ? 15 : st === 5 ? 20 : st >= 2 ? 25 : st === 1 ? 12 : 0;
  parts.push({ id: 'strength', label: 'Strength', max: 25, points: stPts,
    text: `${plural(st, 'strength session')}${st < 2 ? ' · 2–4 a week scores full' : st > 4 ? ' · plenty; more doesn’t add points' : ''}` });
  // Gym classes.
  const cl = week.filter(s => s.cls).length;
  parts.push({ id: 'classes', label: 'Classes', max: 15, points: cl >= 2 ? 15 : cl === 1 ? 10 : 0,
    text: `${plural(cl, 'gym class')}${cl < 2 ? ' · 2 scores full' : ''}` });
  // Muscle spread: groups worked at least lightly.
  const load = sumLoads(week.map(s => s.load));
  const hit = GROUPS.filter(([, , ms]) => ms.some(m => (load[m] || 0) >= LIGHT));
  const miss = GROUPS.filter(g => !hit.includes(g)).map(g => g[1]);
  parts.push({ id: 'spread', label: 'Muscle spread', max: 25, points: Math.round((25 * hit.length) / GROUPS.length),
    text: `${hit.length} of ${GROUPS.length} muscle groups${miss.length ? ` · not yet: ${miss.join(', ')}` : ''}` });
  // Recovery: at least one rest or easy day, and no recovery cautions. Rest never costs points.
  const maxOf = d => Math.max(0, ...week.filter(s => s.date === d).map(s => ORDER[s.effort] || 0));
  const restDays = days.filter(d => maxOf(d) <= ORDER.easy).length;
  const cautions = assess(sessions, { from, to, readiness }).filter(i => i.rule === 'overlap' || i.rule === 'hard-days').length;
  parts.push(week.length
    ? { id: 'recovery', label: 'Recovery', max: 20, points: (restDays ? 10 : 0) + Math.max(0, 10 - 5 * cautions),
      text: `${plural(restDays, 'rest or easy day')} · ${cautions ? plural(cautions, 'recovery caution') : 'no recovery cautions'}` }
    : { id: 'recovery', label: 'Recovery', max: 20, points: 0, text: 'no workouts yet' });
  // Follow-through: planned items done; with nothing planned, workouts against the weekly goal.
  const done = plan.done + (projected ? plan.pending : 0), of = done + plan.skipped;
  const workouts = week.length;
  parts.push(of
    ? { id: 'follow', label: 'Follow-through', max: 15, points: Math.round((15 * done) / of), text: `${done} of ${of} planned ${projected ? 'done or still planned' : 'done'}` }
    : { id: 'follow', label: 'Follow-through', max: 15, points: Math.round(15 * Math.min(1, workouts / goal)), text: `nothing planned · ${workouts} of your ${goal} weekly workouts` });
  return { total: parts.reduce((a, p) => a + p.points, 0), parts };
}

// The last n weeks (oldest first): workouts done, planned items (alternatives once) and how many of those were done.
export function weeks(n, { log = [], agenda = [], activities = [], today }) {
  const first = weekDays(today)[0];
  return Array.from({ length: n }, (_, i) => {
    const from = shift(first, -7 * (n - 1 - i)), to = shift(from, 6);
    const done = log.filter(l => l.date >= from && l.date <= to);
    const f = followThrough([...agenda, ...activities], from, to);
    return { from, to, done: done.length, minutes: done.reduce((a, l) => a + (+l.minutes || 0), 0), planned: f.done + f.skipped + f.pending, kept: f.done };
  });
}

// Done load per muscle for each of the given weeks, banded 0–3 against the busiest muscle-week so colours compare.
export function muscleWeeks(starts, loadOf) {
  const flat = {};
  starts.forEach((from, i) => { for (const [m, v] of Object.entries(loadOf(weekDays(from)))) flat[`${m}|${i}`] = v; });
  const lv = levels(flat, 12);
  return MUSCLES.map(({ id, label }) => ({ id, label, cells: starts.map((_, i) => lv[`${id}|${i}`] || 0) }));
}

// Strength progression per exercise from logged Tracker workouts. Sets count only when ticked; the top set of a
// session is the heaviest (then most reps). Exercises group by library id, or by name for entries without one.
const better = (a, b) => (a.kg - b.kg || a.reps - b.reps) > 0;
export function strength(log) {
  const ex = {};
  for (const l of [...log].sort((a, b) => a.date.localeCompare(b.date))) for (const e of l.exercises || []) {
    const sets = (e.sets || []).filter(s => s.done && (s.kg > 0 || s.reps > 0)).map(s => ({ kg: +s.kg || 0, reps: +s.reps || 0 }));
    if (!sets.length || !e.name) continue;
    const top = sets.reduce((a, s) => (better(s, a) ? s : a));
    const key = e.exId || e.name.trim().toLowerCase();
    const x = (ex[key] ||= { key, sessions: [] });
    x.name = e.name; // the most recent name
    x.sessions.push({ date: l.date, ...top, sets: sets.length, logId: l.id });
  }
  return Object.values(ex).map(x => {
    const first = x.sessions[0], last = x.sessions.at(-1), best = x.sessions.reduce((a, s) => (better(s, a) ? s : a));
    return { ...x, first, last, best, improved: x.sessions.length > 1 && better(best, first) };
  }).sort((a, b) => b.last.date.localeCompare(a.last.date) || a.name.localeCompare(b.name));
}

// Rewards: a tier every 5 badges, shown three at a time; once the third is reached the next three appear.
export const rewardWindow = earned => [5, 10, 15].map(n => 15 * Math.floor(earned / 15) + n);
// Adds missing tiers of the current window ({ at, text, receivedAt }, the stored shape), carrying over the text of
// the tier 15 below. Existing entries (including old ones like the 2-badge tier) are kept untouched.
export function addRewardTiers(rewards, earned) {
  const missing = rewardWindow(earned).filter(at => !rewards.some(r => r.at === at));
  const out = [...rewards, ...missing.map(at => ({ at, text: rewards.find(r => r.at === at - 15)?.text || '', receivedAt: null }))];
  return { rewards: out.sort((a, b) => a.at - b.at), added: missing.length };
}
