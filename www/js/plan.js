// Planner logic: dates, availability and class ranking. Pure functions (no DOM, no storage), tested by tools/test-plan.mjs.

export const isoDay = d => (d.getDay() + 6) % 7 + 1;
export const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const mins = hm => +hm.slice(0, 2) * 60 + +hm.slice(3, 5);
export const addMinutes = (hm, n) => { const t = mins(hm) + n; return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

// The Mon–Sun dates of the week that contains `date`.
export function weekDays(date) {
  const d = parseYmd(date);
  d.setDate(d.getDate() - isoDay(d) + 1);
  return Array.from({ length: 7 }, (_, i) => { const x = new Date(d); x.setDate(d.getDate() + i); return ymd(x); });
}

// Daytime is broad on purpose: early morning to early afternoon. Evening starts at 17:00.
const EVENING = '17:00';
export const TOD_WINDOWS = { day: ['08:00', '16:00'], evening: ['17:00', '22:00'], any: ['06:00', '23:00'] };

// When you're free on a weekday (1–7): the day's own setting, else the usual window.
export function availability(day, train) {
  const o = train.days?.[day];
  if (o?.off) return { off: true };
  if (o?.any) return { any: true };
  if (o?.from && o?.to) return { from: o.from, to: o.to, custom: true };
  return { from: train.from, to: train.to };
}

export const fmtWindow = a => (a.off ? 'unavailable' : a.any ? 'flexible' : `${a.from}–${a.to}`);

// Ranks class occurrences [{ c: {name, day, start, end}, date }] by your training times.
// Order of importance: fits your free time > your preferred time of day > your priority class at a preferred time.
// Nothing is filtered out: classes outside your times just rank lower, closest first.
// `adjust(item)` may add { score, reason } (later: recovery and weekly balance).
export function rankClasses(items, train, adjust) {
  const pri = train.priority || {}, priName = (pri.name || '').trim().toUpperCase();
  return items.map(it => {
    const { c } = it, av = availability(c.day, train), reasons = [];
    let score = 0, fits = false;
    if (av.off) { score -= 1000; reasons.push('you’re unavailable that day'); }
    else if (av.any) { fits = true; score += 1000; reasons.push('flexible day'); }
    else {
      const early = Math.max(0, mins(av.from) - mins(c.start)), late = Math.max(0, mins(c.end || c.start) - mins(av.to));
      fits = !early && !late;
      score += fits ? 1000 : 500 - early - late;
      reasons.push(fits ? `fits ${fmtWindow(av)}` : `outside ${fmtWindow(av)}`);
    }
    const evening = c.start >= EVENING;
    if (train.tod === 'day' || train.tod === 'evening') {
      if ((train.tod === 'evening') === evening) { score += 100; reasons.push(evening ? 'evening' : 'daytime'); }
    }
    if (priName && c.name.toUpperCase() === priName) {
      const i = (pri.times || []).indexOf(c.start);
      if (i >= 0) { score += 50 - i * 5; reasons.push(`preferred ${c.name} time`); }
    }
    const extra = adjust?.(it);
    if (extra) { score += extra.score || 0; if (extra.reason) reasons.push(extra.reason); }
    return { ...it, score, fits, reasons };
  }).sort((a, b) => b.score - a.score || (a.date + a.c.start).localeCompare(b.date + b.c.start));
}
