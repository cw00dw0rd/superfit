import { syncSchedule, toClasses, diffSchedules } from './js/sync.js';
import * as store from './js/store.js';
import { MUSCLES, muscleLabel, workoutLoad, levels as muscleLevels, dominantType, weekLoad, sumLoads } from './js/muscles.js';
import { effortOf, overlap, assess, recoveryStatus, replan } from './js/training.js';
import { balance, followThrough, weeks as weekStats, muscleWeeks, strength as strengthHistory, rewardWindow, addRewardTiers } from './js/progress.js';
import { suggestWeek, aerobicMinutes, wellRested, GROUP_LABEL, CARDIO_TARGET } from './js/suggest.js';
import { weekDays, availability, rankClasses, fmtWindow, addMinutes, TOD_WINDOWS, isoDay, ymd, parseYmd, mins } from './js/plan.js';

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const PLAN_LABEL = { kurs: 'Kursplan', team: 'Teamtraining' };
const BRANDS = { LESMILLS: 'Les Mills', SUPERFIT: 'Superfit', TEAMTRAINING: 'Teamtraining', 'ZUMBA FITNESS': 'Zumba Fitness' };
const brandLabel = b => BRANDS[b] || (b || '').toLowerCase().replace(/(^|\s)\S/g, m => m.toUpperCase());
const fmtDate = s => { const d = parseYmd(s); return `${DAYS[isoDay(d) - 1]} ${d.getDate()}.${d.getMonth() + 1}.`; };
const todayYmd = () => ymd(new Date());
const nowHm = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const fullName = c => [c.name, ...(c.tags || [])].join(' ');

// actions: [{ label, act, id }] rendered as buttons handled by the normal data-act click handler.
function toast(msg, actions = []) {
  const t = $('#toast');
  t.innerHTML = `<span>${h(msg)}</span>` + actions.map(a => `<button class="toast-act" data-act="${a.act}" data-id="${h(a.id)}">${h(a.label)}</button>`).join('');
  t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), actions.length ? 6000 : 2600);
}

// ---------- state (all local; versioned and migrated by js/store.js) ----------
const loaded = store.load(localStorage);
let S = loaded.state;
const save = () => { try { store.save(localStorage, S); } catch (e) { toast('Could not save: storage full?'); } };
// Persist an upgrade right away (the original was already backed up by store.load).
if (!loaded.fresh && !loaded.corrupt && !loaded.newer && loaded.from < store.SCHEMA_VERSION) save();

let schedule = { studios: [], classes: [] };
let info = [];
let library = []; // exercise library (data/exercises.json)
const studioById = id => schedule.studios.find(s => s.id === id) || { id, name: id };

async function loadData() {
  const [bundled, ci, ex] = await Promise.all([
    fetch('data/schedule.json').then(r => r.json()).catch(() => null),
    fetch('data/classinfo.json').then(r => r.json()).catch(() => ({ entries: [] })),
    fetch('data/exercises.json').then(r => r.json()).catch(() => ({ exercises: [] })),
  ]);
  info = ci.entries; library = ex.exercises;
  // Use whichever schedule is newer: one synced on this device, or the one shipped with the app.
  const local = S.schedule;
  schedule = local && (!bundled || (local.generated || '') >= (bundled.generated || '')) ? local : bundled || { studios: [], classes: [] };
}

function classInfo(c) {
  const name = `${c.brand || ''} ${fullName(c)}`.toUpperCase();
  return info.find(e => e.keys.some(k => new RegExp(`(^|[^A-ZÄÖÜ])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(name))) || null;
}

// ---------- links: maps, calendar, messaging ----------
const studioQuery = st => st.address || `Superfit ${st.name} Berlin`;
const routeUrl = st => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(studioQuery(st))}`;
const compact = (date, hm) => date.replace(/-/g, '') + 'T' + hm.replace(':', '') + '00';

function eventOf(e) {
  const st = studioById(e.studio);
  return {
    title: `${e.name} @ Superfit ${st.name}`,
    location: st.address ? `Superfit ${st.name}, ${st.address}` : `Superfit ${st.name}, Berlin`,
    start: compact(e.date, e.start), end: compact(e.date, e.end), st,
  };
}

function gcalUrl(e, emails = []) {
  const ev = eventOf(e);
  const p = new URLSearchParams({ action: 'TEMPLATE', text: ev.title, dates: `${ev.start}/${ev.end}`, ctz: 'Europe/Berlin', location: ev.location, details: `Route: ${routeUrl(ev.st)}` });
  if (emails.length) p.set('add', emails.join(','));
  return `https://calendar.google.com/calendar/render?${p}`;
}

const VTZ = ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'END:VTIMEZONE'];

function icsFor(e) {
  const ev = eventOf(e);
  const esc = s => s.replace(/[\\,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Superfit Planner//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...VTZ,
    'BEGIN:VEVENT', `UID:${e.id}@superfit-planner`, `DTSTAMP:${stamp}`,
    `DTSTART;TZID=Europe/Berlin:${ev.start}`, `DTEND;TZID=Europe/Berlin:${ev.end}`,
    `SUMMARY:${esc(ev.title)}`, `LOCATION:${esc(ev.location)}`, `DESCRIPTION:${esc('Route: ' + routeUrl(ev.st))}`,
    'BEGIN:VALARM', 'TRIGGER:-PT60M', 'ACTION:DISPLAY', 'DESCRIPTION:Workout in 1 hour', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

function downloadIcs(e) {
  const blob = new Blob([icsFor(e)], { type: 'text/calendar' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${e.name.replace(/\W+/g, '-')}-${e.date}.ics` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function inviteText(e) {
  const ev = eventOf(e);
  return `Join me for ${e.name} at Superfit ${ev.st.name} on ${fmtDate(e.date)} ${e.start}–${e.end}! 💪\n` +
    `Add it to your SF Planner: ${joinUrl(e)}\nAdd to calendar: ${gcalUrl(e)}\nRoute: ${routeUrl(ev.st)}`;
}

// ---------- invite links: the class snapshot + who invited, in the URL hash (no server) ----------
const b64u = s => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
const joinUrl = e => `${location.origin}${location.pathname}#join=${b64u(JSON.stringify({ v: 1, c: e.classId, n: e.name, s: e.studio, sn: e.studioName, p: e.plan, d: e.date, a: e.start, b: e.end, f: S.me.name, t: S.me.phone }))}`;
function readJoin(text) {
  const m = String(text || '').match(/join=([\w-]+)/);
  try { const j = m && JSON.parse(unb64u(m[1])); return j?.n && j.d && j.a ? j : null; } catch { return null; }
}
// iPhone Home Screen apps keep their own storage, apart from Safari where shared links open.
const isIos = /iP(hone|ad|od)/.test(navigator.userAgent);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
// The app's own address, without any #join= or other hash.
const appUrl = () => location.origin + location.pathname;
let pendingJoin = null;
function joinSheet(j) {
  pendingJoin = j;
  const have = S.agenda.some(a => a.date === j.d && a.start === j.a && (a.classId === j.c || a.name === j.n));
  const past = j.d < todayYmd();
  modal(`<h3>${j.f ? `${h(j.f)} invited you` : 'You’re invited'}</h3>
    <div class="card"><div class="name">${h(j.n)}</div><div class="muted small">${fmtDate(j.d)} ${h(j.a)}–${h(j.b)} · ${h(j.sn)}</div></div>
    ${have ? `<p class="muted">Already in your planner.</p>` : past ? `<p class="muted">This class has already taken place.</p>`
      : `<button class="btn block" data-act="join-add">Add to my planner</button>
        ${isIos && !standalone ? `<p class="small muted">Using SF Planner from your Home Screen? Copy the invite, open the app and tap “Paste invite” in Planner.</p>
          <button class="btn ghost block" data-act="join-copy">Copy invite</button>` : ''}`}`);
}
// Adds the class (a snapshot, like any agenda entry) with the inviter as a friend on it.
function acceptJoin(j) {
  let f = null;
  if (j.f) {
    f = S.friends.find(x => (j.t && x.phone && waPhone(x.phone) === waPhone(j.t)) || x.name.toLowerCase() === j.f.toLowerCase());
    if (!f) S.friends.push(f = { id: uid(), name: j.f, phone: j.t || '', email: '' });
    else if (j.t && !f.phone) f.phone = j.t;
  }
  S.agenda.push({ id: uid(), classId: j.c, name: j.n, studio: j.s, studioName: j.sn || studioById(j.s).name, plan: j.p, date: j.d, start: j.a, end: j.b, friends: f ? [f.id] : [], status: 'planned' });
  save(); closeModal(); tab = 'agenda'; render();
  toast(`Added ${j.n}${f ? ` with ${f.name}` : ''}`);
}
function openJoinFromHash() {
  const j = readJoin(location.hash);
  if (!j) return;
  history.replaceState(null, '', location.pathname + location.search);
  joinSheet(j);
}

// German numbers default: 0151… -> 49151…
const waPhone = p => { let d = (p || '').replace(/[^\d+]/g, ''); if (d.startsWith('+')) d = d.slice(1); else if (d.startsWith('00')) d = d.slice(2); else if (d.startsWith('0')) d = '49' + d.slice(1); return d; };

// ---------- schedule queries ----------
function nextDates(day, start, n = 4) {
  const out = [], d = new Date();
  for (let i = 0; out.length < n && i < 28; i++, d.setDate(d.getDate() + 1)) {
    if (isoDay(d) !== day) continue;
    if (i === 0 && start <= nowHm()) continue;
    out.push(ymd(d));
  }
  return out;
}

// ---------- views ----------
let tab = 'search';
const TITLES = { search: 'Classes', agenda: 'Planner', friends: 'Friends', progress: 'Progress', settings: 'Settings' };

function render() {
  $('#view-title').textContent = TITLES[tab];
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  ({ search: renderSearch, agenda: renderAgenda, friends: renderFriends, progress: renderProgress, settings: renderSettings })[tab]();
}

const TOD = { morning: ['00:00', '12:00'], midday: ['12:00', '17:00'], evening: ['17:00', '24:00'] };
const TOD_LABEL = { morning: 'Morning', midday: 'Midday', evening: 'Evening' };
const DAY_SHORT = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const toggle = (list, v) => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);

// Studios you train at: the ones you picked, else the ones in your agenda/log history.
function myStudios() {
  if (S.prefs.studios.length) return S.prefs.studios;
  const seen = [...new Set([...S.log, ...S.agenda].map(e => e.studio).filter(Boolean))];
  return seen.filter(id => schedule.studios.some(s => s.id === id));
}
// Studios shown on the dashboard; [] = all.
const shownStudios = () => (S.prefs.allStudios ? [] : myStudios());

function filteredClasses(anyDay = false) {
  const p = S.prefs, q = (p.q || '').trim().toUpperCase(), studios = shownStudios();
  return schedule.classes.filter(c =>
    (!studios.length || studios.includes(c.studio)) &&
    (!p.plans.length || p.plans.includes(c.plan)) &&
    (anyDay || !p.days.length || p.days.includes(c.day)) &&
    (!p.tods.length || p.tods.some(t => TOD[t] && c.start >= TOD[t][0] && c.start < TOD[t][1])) &&
    (!q || fullName(c).toUpperCase().includes(q) || brandLabel(c.brand).toUpperCase().includes(q) || (classInfo(c)?.title || '').toUpperCase().includes(q)));
}

// One-tap suggestion: your usual classes and your priority class (BODYPUMP) in the next 7 days,
// ranked by your training times first, then by how often you went.
function suggestNext() {
  const taken = new Set(S.agenda.filter(a => a.status === 'planned' || a.status === 'alt').map(a => `${a.classId}|${a.date}`));
  const busy = [...S.agenda, ...S.activities].filter(a => a.status === 'planned' && a.start && a.kind !== 'rest');
  const clash = (date, start) => busy.some(a => a.date === date && Math.abs(mins(a.start) - mins(start)) < 90);
  const usual = new Map(), today = parseYmd(todayYmd());
  const add = (e, w) => {
    if (!e.classId || !e.date) return;
    const ago = Math.max(0, (today - parseYmd(e.date)) / 864e5);
    usual.set(e.classId, (usual.get(e.classId) || 0) + w + Math.max(0, 1 - ago / 90));
  };
  S.log.forEach(l => add(l, 2));
  S.agenda.filter(a => a.status === 'planned' || a.status === 'done').forEach(a => add(a, 1));
  const pri = (S.prefs.train.priority.name || '').toUpperCase();
  const candidates = studios => schedule.classes
    .filter(c => (!studios.length || studios.includes(c.studio)) && (usual.has(c.id) || c.name.toUpperCase() === pri))
    .flatMap(c => nextDates(c.day, c.start, 1).filter(d => !taken.has(`${c.id}|${d}`) && !clash(d, c.start)).map(date => ({ c, date })));
  const mine = myStudios();
  const list = candidates(mine).length ? candidates(mine) : candidates([]);
  const rec = recoveryAdjust(todayYmd(), shiftYmd(todayYmd(), 7));
  const best = rankClasses(list, S.prefs.train, it => {
    const r = rec(it), u = usual.has(it.c.id) && { score: Math.min(60, usual.get(it.c.id) * 10), reason: 'your usual' };
    return r || u ? { score: (r?.score || 0) + (u?.score || 0), reason: [u?.reason, r?.reason].filter(Boolean).join(' · ') } : null;
  })[0];
  if (!best) return null;
  const why = !best.fits ? 'closest to your times' : best.reasons.find(r => r === 'your usual' || r.startsWith('preferred')) || best.reasons[0];
  return { c: best.c, date: best.date, why };
}

const relDay = (date, start) => {
  const diff = Math.round((parseYmd(date) - parseYmd(todayYmd())) / 864e5);
  return diff === 0 ? `today ${start}` : diff === 1 ? `tomorrow ${start}` : `${fmtDate(date)} ${start} · in ${diff} days`;
};

// ---------- planner items: classes (S.agenda) and other activities (S.activities) ----------
const KINDS = {
  strength: { ico: '💪', label: 'Strength', name: 'Strength workout' },
  cardio: { ico: '🫀', label: 'Cardio', name: 'Cardio', type: 'cardio' },
  mobility: { ico: '🧘', label: 'Mobility', name: 'Mobility / Pilates', type: 'yoga' },
  rest: { ico: '😴', label: 'Rest', name: 'Rest day' },
};
// 'missed' is the stored name for Skipped (kept for older app versions).
const STATUS_LABEL = { planned: 'Planned', done: 'Done', missed: 'Skipped', cancelled: 'Cancelled', alt: 'Alternative' };
const isClass = e => !e.kind;
const planEntry = id => S.agenda.find(a => a.id === id) || S.activities.find(a => a.id === id);
const endOf = e => e.end || (e.start && e.minutes ? addMinutes(e.start, e.minutes) : e.start || '');
const byTime = (a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || ''));
const hasEnded = e => e.date < todayYmd() || (e.date === todayYmd() && !!e.start && endOf(e) <= nowHm());
const planIcon = e => (isClass(e) ? '🏋️' : e.kind !== 'rest' && typeById(e.type)?.ico || KINDS[e.kind]?.ico || '✨');
// The add sheet offers the log form's workout types; each is stored as a kind older versions know, plus `type`.
const PICK_KIND = { upper: 'strength', lower: 'strength', full: 'strength', cardio: 'cardio', yoga: 'mobility', other: 'mobility' };
const pickOf = e => (e.kind === 'rest' ? 'rest' : e.type || { strength: 'full', cardio: 'cardio', mobility: 'yoga' }[e.kind] || 'other');
const isDefaultName = n => [...Object.keys(PICK_KIND), 'rest'].some(p => pickName(p) === n) || Object.values(KINDS).some(k => k.name === n);
const pickName = p => (p === 'rest' ? 'Rest day' : p === 'other' ? 'Other workout' : typeById(p).label);
// Planned items whose time has passed ("Did you go?"). Rest days aren't asked about.
const pendingItems = () => [...S.agenda, ...S.activities.filter(a => a.kind !== 'rest')].filter(e => e.status === 'planned' && !e._sugg && hasEnded(e)).sort(byTime);
const pendingHtml = e => `<div class="pending"><span class="grow">Did you go? <b>${h(e.name)}</b> · ${fmtDate(e.date)} ${e.start || ''}</span>
  <button class="btn sm" data-act="done" data-id="${e.id}" aria-label="I went">✓</button>
  <button class="btn sm plain" data-act="missed" data-id="${e.id}" aria-label="Skipped it">✗</button></div>`;
// Workouts still to do this week (rest days and alternatives not counted).
const plannedLeft = days => [...S.agenda, ...S.activities.filter(a => a.kind !== 'rest')].filter(e => e.status === 'planned' && days.includes(e.date) && !hasEnded(e)).length;

function snapshotHtml() {
  const s = stats(), today = todayYmd();
  const todays = [...S.log.filter(l => l.date === today).map(l => ({ ...l, status: 'done' })),
    ...[...S.agenda, ...S.activities].filter(e => e.date === today && ['planned', 'missed'].includes(e.status))].sort(byTime);
  const next = [...S.agenda, ...S.activities].filter(e => e.status === 'planned' && e.date > today && e.kind !== 'rest').sort(byTime)[0];
  const left = plannedLeft(weekDays(today)), days = weekDays(today);
  const wk = weekLoad({ agenda: S.agenda, activities: S.activities, log: S.log, days, profileOf });
  const rec = recoveryStatus(sessionsBetween(shiftYmd(today, -3), today), today, S.readiness), rd = S.readiness[today];
  return `<div class="card snap">
    <div class="snap-line">
      <div class="grow"><span class="muted small">Today</span>
        ${todays.length ? todays.slice(0, 3).map(e => `<span class="today-item"><b>${e.start || ''}</b> ${h(e.name)}${e.status === 'planned' ? '' : ` <span class="st ${e.status}">${STATUS_LABEL[e.status]}</span>`}</span>`).join('')
          : `<span class="name">Nothing planned today</span>`}
        ${next ? `<span class="small muted">Next: ${h(next.name)} · ${relDay(next.date, next.start || '')}</span>` : todays.length ? '' : `<span class="small muted">Pick a class below</span>`}</div>
      <button class="jump" data-act="goto" data-id="agenda"><span class="ico">📅</span>Planner</button>
    </div>
    <div class="snap-rec">
      <button class="figbtn" data-act="goto" data-id="agenda" aria-label="This week's muscle map, open the planner">${bodyMap(sumLoads([wk.done, wk.planned]), { small: true, bare: true, floor: 12 })}<span class="tiny muted">This week</span></button>
      <div class="grow">
        <span class="rec ${rec.level}">${{ go: '✅', easy: '🟡', rest: '🛌' }[rec.level]} ${h(rec.text)}</span>
        <span class="rec-actions">${rd && !rd.skipped ? `<button class="chip" data-act="readiness">${ENERGY[rd.energy]} · ${SORE[rd.soreness]}</button>`
          : `<button class="chip" data-act="readiness">How do you feel today?</button>`}
          <button class="chip" data-act="new-workout">🏋️ Start workout</button></span>
        <span class="tiny muted">Rule of thumb, not medical advice.</span>
      </div>
    </div>
    <div class="snap-stats">
      <div class="grow stats-wrap">
        <span>🔥 <b>${s.streak}</b> wk streak <span class="muted">(best ${s.longestStreak})</span></span>
        <span>This week <b>${s.thisWeek}/${s.goal}</b> <span class="minibar"><i style="width:${Math.min(100, (s.thisWeek / s.goal) * 100)}%"></i></span>${left ? ` <span class="muted">· ${left} planned</span>` : ''}</span>
        ${s.nextBadges.length ? `<span class="badge-prog"><span class="muted small">${s.nextBadges.length > 1 ? 'Badges in progress' : 'Next badge'}</span>
          ${s.nextBadges.map(b => `<span class="bp"><span>${b.ico} ${h(b.name)}</span><b>${frac(b.have, b.need, b.unit)}</b><span class="minibar"><i style="width:${(b.have / b.need) * 100}%"></i></span></span>`).join('')}</span>`
          : `<span>All badges earned</span>`}
      </div>
      <button class="jump" data-act="goto" data-id="progress"><span class="ico">🏆</span>All badges</button>
    </div>
    ${pendingItems().slice(-2).map(pendingHtml).join('')}
  </div>`;
}

function quickActionsHtml() {
  const sug = suggestNext();
  const st = sug && studioById(sug.c.studio);
  return `<div class="quick">
    ${sug ? `<button class="suggest" data-act="quick-plan" data-id="${h(sug.c.id)}" data-date="${sug.date}"
        aria-label="Add ${h(fullName(sug.c))} ${fmtDate(sug.date)} ${sug.c.start} at ${h(st.name)} to planner">
      <span class="grow"><span class="cap">Suggested · ${h(sug.why)}</span><span class="what">${h(fullName(sug.c))}</span><span class="when">${fmtDate(sug.date)} ${sug.c.start} · ${h(st.name)}</span></span>
      <span class="add-pill">＋ Add</span>
    </button>` : ''}
    <button class="btn plain log-btn" data-act="log-manual">＋ Log<br>workout</button>
  </div>`;
}

function renderSearch() {
  const p = S.prefs, mine = myStudios(), all = p.allStudios || !mine.length;
  const seg = (act, val, on, label) => `<button class="seg ${on ? 'on' : ''}" aria-pressed="${on}" data-act="${act}" data-id="${val}">${label}</button>`;
  $('#view').innerHTML = `
    ${snapshotHtml()}
    ${quickActionsHtml()}
    <input id="q" type="search" placeholder="Search, e.g. BODYPUMP, Yoga, Rücken" value="${h(p.q)}" autocomplete="off">
    <div class="chips" style="margin-top:8px">
      ${mine.length ? `<button class="chip ${all ? '' : 'on'}" data-act="studio-mine">My studios</button>` : ''}
      <button class="chip ${all ? 'on' : ''}" data-act="studio-all">All studios</button>
      ${(all ? schedule.studios : [...mine.map(studioById), ...schedule.studios.filter(s => !mine.includes(s.id))])
        .map(s => `<button class="chip ${!all && mine.includes(s.id) ? 'on' : ''}" data-act="studio" data-id="${h(s.id)}">${h(s.name)}</button>`).join('')}
    </div>
    <div class="segrow ${pastDate ? 'dim' : ''}" role="group" aria-label="Days">${DAY_SHORT.map((d, i) => seg('toggle-day', i + 1, p.days.includes(i + 1), d)).join('')}</div>
    <div class="segrow" role="group" aria-label="Time and plan">${Object.keys(TOD).map(t => seg('toggle-tod', t, p.tods.includes(t), TOD_LABEL[t])).join('')}<span class="sep"></span>${seg('toggle-plan', 'kurs', p.plans.includes('kurs'), 'Kurs')}${seg('toggle-plan', 'team', p.plans.includes('team'), 'Team')}</div>
    <div class="pastrow"><label for="past-date">📅 Past class</label><input id="past-date" type="date" min="${pastMin()}" max="${todayYmd()}" value="${pastDate || ''}">
      ${pastDate ? `<button class="btn sm plain" data-act="past-clear">✕ Upcoming</button>` : ''}</div>
    <div id="results"></div>`;
  renderResults();
}

const expandedDays = new Set();
const DAY_CAP = 6;
// A past day on the Classes screen (last 14 days), to log a class you went to. Not stored.
let pastDate = null;
const pastMin = () => { const d = new Date(); d.setDate(d.getDate() - 14); return ymd(d); };

function renderResults() {
  if (!schedule.classes.length) {
    $('#results').innerHTML = `<div class="empty">No schedule data yet.<br><br><button class="btn" data-act="goto-settings">Check for updates</button></div>`;
    return;
  }
  const now = nowHm(), base = new Date();
  const multi = shownStudios().length !== 1;
  if (pastDate) {
    const day = isoDay(parseYmd(pastDate)), logged = new Set(S.log.filter(l => l.date === pastDate).map(l => l.classId));
    const rows = filteredClasses(true).filter(c => c.day === day && (pastDate < todayYmd() || c.start <= now)).sort((a, b) => a.start.localeCompare(b.start));
    $('#results').innerHTML = rows.length ? `<div class="daygrid"><section class="daycard wide">
      <div class="dayhead"><b>${fmtDate(pastDate)}</b><span class="muted small">${rows.length} · tap a class to log it</span></div>
      ${rows.map(c => classRow(c, pastDate, multi, logged.has(c.id) ? ' ✓' : '')).join('')}</section></div>`
      : `<div class="empty">No classes match these filters on that day.</div>`;
    return;
  }
  const list = filteredClasses();
  const planned = new Set(S.agenda.filter(a => a.status === 'planned').map(a => `${a.classId}|${a.date}`));
  const cards = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(base); d.setDate(base.getDate() + i);
    const day = isoDay(d), date = ymd(d);
    const rows = list.filter(c => c.day === day && (i > 0 || c.end > now)).sort((a, b) => a.start.localeCompare(b.start));
    if (!rows.length) continue;
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : DAYS_LONG[day - 1];
    const open = expandedDays.has(date), shown = open ? rows : rows.slice(0, DAY_CAP);
    const canExpand = rows.length > DAY_CAP;
    cards.push(`<section class="daycard ${open ? 'wide' : ''}" data-day="${date}">
      <button class="dayhead" ${canExpand ? `data-act="expand-day" data-id="${date}" aria-expanded="${open}"` : ''}><b>${label}</b><span class="muted small">${d.getDate()}.${d.getMonth() + 1}. · ${rows.length}${canExpand ? (open ? ' ▴' : ' ▾') : ''}</span></button>
      ${shown.map(c => classRow(c, date, multi, planned.has(`${c.id}|${date}`) ? ' 📌' : '')).join('')}
      ${canExpand ? `<button class="more" data-act="expand-day" data-id="${date}">${open ? 'Show less ▴' : `+${rows.length - shown.length} more ▾`}</button>` : ''}
    </section>`);
  }
  $('#results').innerHTML = cards.length ? `<div class="daygrid">${cards.join('')}</div>` : `<div class="empty">No classes match these filters.</div>`;
}

function classRow(c, date, multi, mark = '') {
  return `<button class="crow ${c.plan}" data-act="open-class" data-id="${h(c.id)}" data-date="${date}" title="${h(fullName(c))} · ${c.start}–${c.end} · ${PLAN_LABEL[c.plan]}">
    <span class="t">${c.start}</span><span class="n">${h(fullName(c))}${mark}</span>
    ${multi ? `<span class="s">${h(studioById(c.studio).name)}</span>` : ''}
  </button>`;
}

function openClass(id, prefDate) {
  const c = schedule.classes.find(x => x.id === id);
  if (!c) return;
  const st = studioById(c.studio), ci = classInfo(c);
  const dates = nextDates(c.day, c.start);
  const dots = n => '●'.repeat(n) + '○'.repeat(5 - n);
  const past = prefDate && (prefDate < todayYmd() || (prefDate === todayYmd() && c.start <= nowHm()));
  const logged = past && S.log.some(l => l.classId === c.id && l.date === prefDate);
  modal(`
    <h3>${h(fullName(c))}</h3>
    <div class="muted">${c.brand ? h(brandLabel(c.brand)) + ' · ' : ''}<span class="badge ${c.plan === 'team' ? 'team' : ''}">${PLAN_LABEL[c.plan]}</span></div>
    <p><b>${past ? fmtDate(prefDate) : DAYS_LONG[c.day - 1]} ${c.start}–${c.end}</b><br>Superfit ${h(st.name)}${st.address ? ' · ' + h(st.address) : ''}</p>
    ${ci ? `<div class="card">
      <div class="row between"><b>${h(ci.title)}</b><span class="small" title="Intensity">${dots(ci.intensity)}</span></div>
      <p class="small">${h(ci.what)}</p>
      <div class="small muted">${ci.focus.map(h).join(' · ')}${ci.duration ? ' · ' + h(ci.duration) : ''}</div>
      ${ci.bring ? `<p class="small"><b>Bring:</b> ${h(ci.bring)}</p>` : ''}
      ${ci.tip ? `<p class="small"><b>Tip:</b> ${h(ci.tip)}</p>` : ''}
      ${ci.source ? `<a class="small" href="${h(ci.source)}" target="_blank" rel="noopener">More about this class ↗</a>` : ''}
    </div>` : ''}
    ${past ? `<div class="actions">${logged ? `<button class="btn" disabled>Logged ✓</button>`
      : `<button class="btn" data-act="log-class" data-id="${h(c.id)}" data-date="${prefDate}">✓ Log this class</button>`}</div>`
    : `<label>Date</label>
    <select id="class-date">${dates.map(d => `<option value="${d}" ${d === prefDate ? 'selected' : ''}>${fmtDate(d)}</option>`).join('')}</select>
    <div class="actions">
      <button class="btn" data-act="add-agenda" data-id="${h(c.id)}">＋ Add to planner</button>
      <button class="btn ghost" data-act="add-invite" data-id="${h(c.id)}">Add &amp; invite</button>
      <a class="btn plain" href="${h(routeUrl(st))}" target="_blank" rel="noopener">🗺️ Route</a>
    </div>`}`);
}

const classEntry = (c, date, extra = {}) => ({ id: uid(), classId: c.id, name: fullName(c), studio: c.studio, studioName: studioById(c.studio).name,
  plan: c.plan, date, start: c.start, end: c.end, friends: [], status: 'planned', ...extra });

function addToAgenda(classId, date) {
  const c = schedule.classes.find(x => x.id === classId);
  let e = S.agenda.find(a => a.classId === classId && a.date === date);
  if (!e) { S.agenda.push(e = classEntry(c, date)); save(); toast('Added to planner'); }
  else if (e.status === 'alt') { pickAlt(e); toast('Chosen from your alternatives'); }
  else if (e.status === 'missed' || e.status === 'cancelled') { e.status = 'planned'; save(); toast('Back in your planner'); }
  else toast('Already in your planner');
  return e;
}

// ---------- planner: a Mon–Sun week of classes, activities and logged workouts ----------
let showAllDone = false;
let plannerWeek = null; // Monday of the week shown; null = this week
const dm = date => `${+date.slice(8)}.${+date.slice(5, 7)}.`;

function renderAgenda() {
  if (tracker) return renderTracker();
  // Suggestions are previewed as planned items (marked _sugg) for this render only; nothing is saved.
  const real = { agenda: S.agenda, activities: S.activities };
  if (suggestion) { const p = suggestionEntries(); S.agenda = [...S.agenda, ...p.agenda]; S.activities = [...S.activities, ...p.activities]; }
  try { renderAgendaView(); } finally { Object.assign(S, real); }
}
function renderAgendaView() {
  const today = todayYmd(), days = weekDays(plannerWeek || today), isThisWeek = days.includes(today);
  const done = [...S.log].sort((a, b) => byTime(b, a));
  const logged = S.log.filter(l => days.includes(l.date)).length, left = plannedLeft(days), issues = weekIssues(days);
  const weekNotes = issues.filter(i => i.rule === 'strength');
  $('#view').innerHTML = `
    ${pendingItems().map(pendingHtml).join('')}
    <div class="weeknav">
      <button class="btn sm plain" data-act="week" data-id="-7" aria-label="Previous week">‹</button>
      <div class="grow"><b>${isThisWeek ? 'This week' : `${dm(days[0])} – ${dm(days[6])}`}</b>
        <span class="small muted">${logged} done${left ? ` · ${left} planned` : ''}</span></div>
      ${isThisWeek ? '' : `<button class="btn sm plain" data-act="week" data-id="0">Today</button>`}
      <button class="btn sm plain" data-act="week" data-id="7" aria-label="Next week">›</button>
    </div>
    ${days[6] >= today && !suggestion ? `<button class="btn ghost block sugg-btn" data-act="suggest">✨ Suggest plan</button>` : ''}
    ${weekNotes.map(i => `<p class="small muted wnote">💡 ${h(i.text)}: ${h(i.why)}</p>`).join('')}
    ${weekMapHtml(days)}
    ${days.map(d => dayHtml(d, today, issues.filter(i => i.date === d && i.rule !== 'strength'))).join('')}
    <div class="actions"><button class="btn ghost block" data-act="new-workout">🏋️ Start a workout now</button>
      <button class="btn plain block" data-act="log-manual">＋ Log another workout</button>
      ${isIos && standalone ? `<button class="btn plain block" data-act="join-paste">📋 Paste invite</button>` : ''}</div>
    <h2>All workouts (${done.length})</h2>
    ${done.length ? done.slice(0, showAllDone ? done.length : 10).map(l => `<div class="card row"><div class="grow"><div class="name">${workoutIcon(l)} ${h(l.name)}</div>
      <div class="muted small">${workoutLine(l)}</div></div>
      <button class="btn sm plain" data-act="log-edit" data-id="${l.id}" aria-label="Edit workout">✎</button>
      <button class="btn sm plain" data-act="log-del" data-id="${l.id}" aria-label="Delete workout">✕</button></div>`).join('')
      : `<div class="empty">No workouts yet. Tap “I went” after a class, or log one.</div>`}
    ${done.length > 10 && !showAllDone ? `<button class="btn plain block" data-act="show-all-done">Show all (${done.length})</button>` : ''}
    ${suggestion ? suggestBarHtml() : ''}`;
}

function dayHtml(date, today, issues = []) {
  // Done classes and activities appear through their log entry; done rest days have none, so they show themselves.
  const plans = [...S.agenda, ...S.activities].filter(e => e.date === date && (e.status !== 'done' || e.kind === 'rest'));
  const rows = [...S.log.filter(l => l.date === date).map(l => ({ ...l, status: 'done', logged: true })), ...plans]
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  const d = parseYmd(date);
  return `<section class="pday ${date === today ? 'today' : ''} ${date < today ? 'past' : ''}">
    <div class="pday-head"><b>${date === today ? 'Today' : DAYS_LONG[isoDay(d) - 1]}</b><span class="muted small grow">${dm(date)}</span>
      ${date >= today ? `<button class="padd" data-act="plan-add" data-date="${date}" aria-label="Add to ${fmtDate(date)}">＋</button>` : ''}</div>
    ${issues.length ? `<button class="pwarn ${issues.some(i => i.level === 'caution') ? 'caution' : ''}" data-act="warn" data-date="${date}">⚠ ${h(issues[0].text)}${issues.length > 1 ? ` +${issues.length - 1}` : ''}</button>` : ''}
    ${rows.map(planRow).join('')}
  </section>`;
}

function planRow(e) {
  if (e._sugg) return `<div class="prow sugg ${isClass(e) ? e.plan || '' : 'act'}"><span class="t">${e.start || ''}</span>
    <span class="n">${planIcon(e)} ${h(e.name)}</span><span class="st">Suggested</span><span class="m">${h(e._sugg)}</span></div>`;
  const meta = [e.logged ? e.studioName : isClass(e) ? e.studioName : '', e.minutes && !isClass(e) ? `${e.minutes} min` : '',
    (e.logged ? e.exercises : e.items)?.length ? `${(e.logged ? e.exercises : e.items).length} exercises` : '',
    e.logged && e.friends.length ? `👥 ${e.friends.length}` : '', e.logged ? '' : altNote(e)].filter(Boolean).join(' · ');
  return `<button class="prow ${isClass(e) ? e.plan || '' : 'act'} ${e.status}" data-act="${e.logged ? 'log-edit' : 'plan-open'}" data-id="${e.id}">
    <span class="t">${e.start || ''}</span>
    <span class="n">${e.logged ? workoutIcon(e) : planIcon(e)} ${h(e.name)}</span>
    <span class="st ${e.session ? 'live' : e.status}">${e.session ? 'In progress' : e.status === 'planned' ? '' : STATUS_LABEL[e.status]}</span>
    ${meta ? `<span class="m">${h(meta)}</span>` : ''}
  </button>`;
}

// Alternatives: several sessions of one intended workout. The chosen one is 'planned', the others 'alt'.
const altGroup = e => (e.alt ? S.agenda.filter(a => a.alt === e.alt && a.id !== e.id && ['planned', 'alt'].includes(a.status)) : []);
const altNote = e => {
  const others = altGroup(e);
  return e.status === 'planned' && others.length ? `or ${others.map(a => `${fmtDate(a.date)} ${a.start}`).join(', ')}` : '';
};
function pickAlt(e) {
  for (const a of altGroup(e)) if (a.status === 'planned') a.status = 'alt';
  e.status = 'planned'; save();
}

// What stands out about a ranked class (the day's window is shown above the list).
const rankNote = r => r.reasons.map(x => (x.startsWith('preferred') ? '★ preferred time' : x.startsWith('outside') ? 'outside your times' : /^(fits|daytime|evening|flexible)/.test(x) ? '' : x)).filter(Boolean).join(' · ');

// Other sessions of the same class in the next 14 days, at your studios, best fit first.
function otherSessions(e) {
  const dates = Array.from({ length: 14 }, (_, i) => shiftYmd(todayYmd(), i));
  return rankClasses(classOccurrences(e, dates), S.prefs.train, recoveryAdjust(dates[0], dates[13])).slice(0, 5);
}
// Upcoming sessions of the same class on these dates, at your studios (or its own), not already in the planner.
function classOccurrences(e, dates) {
  const studios = shownStudios(), now = nowHm(), today = todayYmd();
  const have = new Set(S.agenda.filter(a => a.status !== 'alt').map(a => `${a.classId}|${a.date}`));
  return dates.flatMap(date => schedule.classes.filter(c => c.day === isoDay(parseYmd(date)) && fullName(c) === e.name
    && (!studios.length || studios.includes(c.studio) || c.studio === e.studio) && (date > today || c.start > now) && !have.has(`${c.id}|${date}`)).map(c => ({ c, date })));
}
const shiftYmd = (date, n) => { const d = parseYmd(date); d.setDate(d.getDate() + n); return ymd(d); };

function planSheet(e) {
  if (!e) return;
  const cls = isClass(e), planned = e.status === 'planned', st = cls && studioById(e.studio);
  const friends = (e.friends || []).map(id => S.friends.find(f => f.id === id)?.name).filter(Boolean);
  const chosen = e.status === 'alt' && S.agenda.find(a => a.alt === e.alt && a.status === 'planned');
  const others = cls && planned ? otherSessions(e) : [];
  modal(`<h3>${planIcon(e)} ${h(e.name)}</h3>
    <p class="muted small">${fmtDate(e.date)} ${e.start ? `${e.start}${endOf(e) && endOf(e) !== e.start ? '–' + endOf(e) : ''}` : ''}${cls ? ` · ${h(e.studioName)}` : e.minutes ? ` · ${e.minutes} min` : ''} · ${STATUS_LABEL[e.status] || h(e.status)}</p>
    ${friends.length ? `<p class="small">👥 ${friends.map(h).join(', ')}</p>` : ''}
    ${e.note ? `<p class="small">${h(e.note)}</p>` : ''}
    ${e.kind === 'strength' && planned ? `<div class="actions"><button class="btn block" data-act="tr-open" data-id="${e.id}">${e.session ? '▶ Continue workout' : e.items?.length ? `🏋️ Open workout (${e.items.length} exercises)` : '🏋️ Set up workout'}</button></div>` : ''}
    ${e.kind !== 'rest' ? bodyMap(itemPlanLoad(e), { small: true }) : ''}
    ${planned ? weekIssues(weekDays(e.date)).filter(i => i.ids.includes(e.id)).map(i => `<p class="small advice ${i.level}">⚠ <b>${h(i.text)}</b><br>${h(i.why)}</p>`).join('') : ''}
    ${e.status === 'alt' ? `<p class="small">Alternative${chosen ? ` to ${fmtDate(chosen.date)} ${chosen.start}` : ''}. Only the chosen session counts.</p>
      <div class="actions"><button class="btn" data-act="alt-pick" data-id="${e.id}">Choose this one</button><button class="btn plain" data-act="remove" data-id="${e.id}">Remove</button></div>`
    : planned ? `<div class="actions">
      ${e.date <= todayYmd() ? `<button class="btn sm" data-act="done" data-id="${e.id}">✓ Done</button>` : ''}
      ${cls ? `<button class="btn sm" data-act="invite" data-id="${e.id}">Invite</button>
        <button class="btn sm ghost" data-act="cal" data-id="${e.id}">📅 Calendar</button>
        <a class="btn sm plain" href="${h(routeUrl(st))}" target="_blank" rel="noopener">🗺️ Route</a>`
        : `<button class="btn sm ghost" data-act="act-edit" data-id="${e.id}">Edit</button>`}
    </div>
    <div class="actions">
      <button class="btn sm plain" data-act="missed" data-id="${e.id}">Skip</button>
      <button class="btn sm plain" data-act="cancel" data-id="${e.id}">Cancel</button>
      <button class="btn sm plain" data-act="remove" data-id="${e.id}">Delete</button>
    </div>
    ${others.length ? `<h4>Other sessions</h4><p class="small muted">Move here, or keep both as alternatives (only one counts).</p>
      ${others.map(r => `<div class="alt-row"><span class="grow"><b>${fmtDate(r.date)} ${r.c.start}</b> · ${h(studioById(r.c.studio).name)}${rankNote(r) ? `<br><span class="small muted">${h(rankNote(r))}</span>` : ''}</span>
        <button class="btn sm plain" data-act="plan-move" data-id="${e.id}" data-class="${h(r.c.id)}" data-date="${r.date}">Move</button>
        <button class="btn sm ghost" data-act="alt-add" data-id="${e.id}" data-class="${h(r.c.id)}" data-date="${r.date}">＋ Alt</button></div>`).join('')}` : ''}`
    : `<div class="actions"><button class="btn sm" data-act="restore" data-id="${e.id}">Back to planned</button>
      <button class="btn sm plain" data-act="remove" data-id="${e.id}">Delete</button></div>`}`);
}

// Adding to a day: a class from the real timetable (ranked by your training times), or another activity.
let addFor = null; // { date, kind, editId }
// `kind` here is the picked type: 'class', a WORKOUT_TYPES id or 'rest'. `name` carries a typed name across type switches.
function addSheet(date, kind = 'class', editId = null, name = null, picked = false) {
  addFor = { date, kind, editId, picked };
  const ed = editId && planEntry(editId);
  const kinds = [...(ed ? [] : [['class', '🏋️', 'Class']]), ...WORKOUT_TYPES.map(t => [t.id, t.ico, t.short]), ['rest', KINDS.rest.ico, KINDS.rest.label]];
  modal(`<h3>${ed ? `Edit ${h(ed.name)}` : `Add to ${fmtDate(date)}`}</h3>
    <div class="typegrid kinds">${kinds.map(([k, ico, label]) => `<button class="typebtn ${k === kind ? 'on' : ''}" data-act="add-kind" data-id="${k}"><span>${ico}</span>${label}</button>`).join('')}</div>
    ${kind === 'class' ? classPickerHtml(date) : activityFormHtml(kind, date, ed, name)}`);
}

let showAllClasses = false;
function classPickerHtml(date) {
  const day = isoDay(parseYmd(date)), av = availability(day, S.prefs.train), studios = shownStudios(), now = nowHm();
  const taken = new Set(S.agenda.filter(a => a.date === date && ['planned', 'alt'].includes(a.status)).map(a => a.classId));
  const occ = schedule.classes.filter(c => c.day === day && (!studios.length || studios.includes(c.studio)) && (date > todayYmd() || c.start > now) && !taken.has(c.id))
    .map(c => ({ c, date }));
  const ranked = rankClasses(occ, S.prefs.train, recoveryAdjust(date, date)), fit = ranked.filter(r => r.fits);
  const shown = showAllClasses ? ranked : fit.length ? fit.slice(0, 8) : ranked.slice(0, 5);
  const multi = studios.length !== 1;
  return `<p class="small muted">Your times ${DAYS[day - 1]}: ${fmtWindow(av)} · <a href="#" data-act="goto" data-id="settings">change</a></p>
    ${!occ.length ? `<div class="empty">No more classes at your studios that day.</div>`
      : `${fit.length || showAllClasses ? '' : `<p class="small">No class fits your times that day. Closest:</p>`}
      ${shown.map(r => `<button class="prow pick ${r.c.plan}" data-act="quick-plan" data-id="${h(r.c.id)}" data-date="${date}">
        <span class="t">${r.c.start}</span><span class="n">${h(fullName(r.c))}</span><span class="st"></span>
        <span class="m">${h([multi ? studioById(r.c.studio).name : '', rankNote(r)].filter(Boolean).join(' · '))}</span></button>`).join('')}
      ${shown.length < ranked.length ? `<button class="more" data-act="all-classes">Show all ${ranked.length} classes that day</button>` : ''}`}`;
}

function activityFormHtml(kind, date, ed, name) {
  return `<label>Name</label><input id="af-name" value="${h(name ?? ed?.name ?? pickName(kind))}" maxlength="60">
    <div class="lf-row"><input id="af-date" type="date" value="${ed?.date || date}" aria-label="Date">
      ${kind === 'rest' ? '' : `<input id="af-time" type="time" value="${ed?.start || ''}" aria-label="Start time (optional)">
      <select id="af-min" aria-label="Length"><option value="">Length</option>${[20, 30, 45, 60, 75, 90, 120].map(m => `<option value="${m}" ${m === ed?.minutes ? 'selected' : ''}>${m} min</option>`).join('')}</select>`}</div>
    <div class="actions"><button class="btn block" data-act="act-save">${ed ? 'Save' : kind === 'rest' ? 'Add rest day' : `Add ${typeById(kind).short.toLowerCase()} workout`}</button></div>`;
}

function saveActivity() {
  const { kind: pick, editId, picked } = addFor, name = $('#af-name').value.trim() || pickName(pick);
  const kind = pick === 'rest' ? 'rest' : PICK_KIND[pick];
  const fields = { name, date: $('#af-date').value || addFor.date };
  if (!editId || picked) Object.assign(fields, { kind }, pick === 'rest' ? {} : { type: pick });
  const start = $('#af-time')?.value, minutes = +($('#af-min')?.value || 0);
  if (editId) {
    const e = planEntry(editId);
    Object.assign(e, fields);
    if (kind === 'rest' && picked) delete e.type;
    if (start) e.start = start; else delete e.start;
    if (minutes) e.minutes = minutes; else delete e.minutes;
  } else S.activities.push({ id: uid(), ...fields, ...(start ? { start } : {}), ...(minutes ? { minutes } : {}), status: 'planned', friends: [] });
  save(); closeModal(); render(); toast(editId ? 'Saved' : `Added ${name} · ${fmtDate(fields.date)}`);
}

// Done: a class is checked in; strength, cardio and mobility are logged; a rest day is just marked.
function completeItem(e) {
  if (isClass(e)) {
    S.agenda = S.agenda.filter(a => !(e.alt && a.alt === e.alt && a.status === 'alt')); // the other options are no longer needed
    return checkIn(e);
  }
  if (e.kind === 'rest') { e.status = 'done'; save(); closeModal(); render(); return toast('Rest day ✓ Recovery is part of training.'); }
  if (e.kind === 'strength' && (e.session || e.items?.length)) return openTracker(e.id);
  if (e.kind === 'strength' && typeById(e.type)) return logActivity(e, e.type);
  if (e.kind === 'strength') return modal(`<h3>${h(e.name)}</h3><p class="muted small">Which kind of workout was it?</p>
    <div class="typegrid">${['upper', 'lower', 'full'].map(t => `<button class="typebtn" data-act="act-done" data-id="${e.id}" data-type="${t}"><span>${typeById(t).ico}</span>${typeById(t).short}</button>`).join('')}</div>
    <div class="actions"><button class="btn plain block" data-act="tr-open" data-id="${e.id}">🏋️ Log sets in the tracker instead</button></div>`);
  logActivity(e, typeById(e.type) ? e.type : KINDS[e.kind]?.type || 'other');
}
function logActivity(e, type) {
  e.status = 'done';
  const l = logWorkout({ date: e.date, ...(e.start ? { start: e.start } : {}), name: e.name, type, studio: '', studioName: '',
    friends: e.friends || [], activityId: e.id, ...(e.minutes ? { minutes: e.minutes } : {}) });
  closeModal(); render();
  toast(`Logged ${e.name} · ${typeById(type).label}`, [{ label: 'Edit', act: 'log-edit', id: l.id }]);
  checkNewBadges();
}

function setStatus(e, status) {
  e.status = status; save(); closeModal(); render();
  if (status === 'missed' && proposeReplan(e)) return;
  // Skipped or cancelled a class with an alternative still ahead: offer it (never moved without asking).
  const alt = status !== 'planned' && altGroup(e).find(a => a.status === 'alt' && !hasEnded(a));
  toast(`${e.name}: ${STATUS_LABEL[status].toLowerCase()}`, alt ? [{ label: `Use ${fmtDate(alt.date)} ${alt.start}`, act: 'alt-pick', id: alt.id }] : []);
}
function removePlan(e) {
  const next = e.status === 'planned' && altGroup(e).find(a => a.status === 'alt');
  if (next) next.status = 'planned';
  S.agenda = S.agenda.filter(a => a.id !== e.id); S.activities = S.activities.filter(a => a.id !== e.id);
  save(); closeModal(); render(); toast(next ? `Removed · ${fmtDate(next.date)} ${next.start} is now planned` : 'Removed');
}

// ---------- body map: muscle load drawn on a simple front and back figure ----------
// Shapes per muscle group: [muscle, 'front'|'back', ellipses as [cx, cy, rx, ry]].
const BODY = [
  ['shoulders', 'front', [[30, 40, 8, 7], [70, 40, 8, 7]]], ['chest', 'front', [[42, 49, 8, 7], [58, 49, 8, 7]]],
  ['biceps', 'front', [[23, 58, 5, 10], [77, 58, 5, 10]]], ['forearms', 'front', [[19, 82, 4.5, 11], [81, 82, 4.5, 11]]],
  ['abs', 'front', [[50, 72, 6, 15]]], ['obliques', 'front', [[39, 74, 4, 12], [61, 74, 4, 12]]],
  ['quads', 'front', [[42, 120, 7.5, 20], [58, 120, 7.5, 20]]],
  ['traps', 'back', [[50, 33, 13, 6]]], ['shoulders', 'back', [[30, 40, 8, 7], [70, 40, 8, 7]]],
  ['lats', 'back', [[41, 55, 9, 13], [59, 55, 9, 13]]], ['triceps', 'back', [[23, 58, 5, 10], [77, 58, 5, 10]]],
  ['forearms', 'back', [[19, 82, 4.5, 11], [81, 82, 4.5, 11]]], ['lowerback', 'back', [[50, 78, 7, 9]]],
  ['glutes', 'back', [[43, 97, 8, 8], [57, 97, 8, 8]]], ['hamstrings', 'back', [[42, 124, 7, 17], [58, 124, 7, 17]]],
  ['calves', 'back', [[42, 160, 5.5, 13], [58, 160, 5.5, 13]]],
];
const NEUTRAL = { front: [[50, 14, 9, 10], [42, 160, 5, 14], [58, 160, 5, 14], [17, 97, 3.5, 4], [83, 97, 3.5, 4]], back: [[50, 14, 9, 10], [17, 97, 3.5, 4], [83, 97, 3.5, 4]] };
const LEVEL_NAME = ['none', 'light', 'moderate', 'high'];
const ell = ([cx, cy, rx, ry], cls, title = '') => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" class="${cls}">${title}</ellipse>`;
function bodyMap(load, { small = false, caption = '', floor = 6, bare = false } = {}) {
  const lv = muscleLevels(load, floor);
  const fig = side => `<svg viewBox="0 0 100 178" class="fig" role="img" aria-label="${side} view">
    ${NEUTRAL[side].map(e => ell(e, 'mz')).join('')}
    ${BODY.filter(b => b[1] === side).map(([m, , shapes]) => shapes.map(e => ell(e, `mz l${lv[m] || 0}`, `<title>${muscleLabel(m)}: ${LEVEL_NAME[lv[m] || 0]}</title>`)).join('')).join('')}
    <text x="50" y="176" text-anchor="middle">${side === 'front' ? 'Front' : 'Back'}</text></svg>`;
  if (bare) return `<div class="bodymap small"><div class="figs">${fig('front')}${fig('back')}<i class="mapkey" aria-hidden="true"></i></div></div>`;
  const top = Object.entries(load).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, small ? 3 : 4).map(([m]) => muscleLabel(m));
  return `<div class="bodymap ${small ? 'small' : ''}"><div class="figs">${fig('front')}${fig('back')}<i class="mapkey" aria-hidden="true"></i></div>
    <div class="bm-side">${caption}<div class="small">${top.length ? `Most: <b>${top.join(', ')}</b>` : '<span class="muted">No muscle load yet</span>'}</div>
      <div class="legend small muted"><i class="mz l1"></i>light <i class="mz l2"></i>moderate <i class="mz l3"></i>high</div>
      <div class="tiny muted">Indicative, not a medical assessment.</div></div></div>`;
}

// A class's muscle profile (from class info), for planned and logged classes.
const profileOf = e => {
  if (!e.classId) return null;
  const ci = classInfo(schedule.classes.find(x => x.id === e.classId) || { name: e.name, brand: '', tags: [] });
  return ci ? { muscles: ci.muscles, intensity: ci.intensity, type: ci.type } : null;
};
// One planned item's load, by the same rules as the week map.
const itemPlanLoad = e => weekLoad({ days: [e.date], profileOf, ...(e.kind ? { activities: [{ ...e, status: 'planned' }] } : { agenda: [{ ...e, status: 'planned' }] }) }).planned;

// ---------- recovery: sessions for js/training.js (done ones from the log, planned ones from the planner) ----------
const STRENGTH_TYPES = ['upper', 'lower', 'full'];
function logSession(l) {
  const load = weekLoad({ log: [l], days: [l.date], profileOf }).done, p = profileOf(l), ex = !!l.exercises?.length;
  return { id: l.id, name: l.name, date: l.date, start: l.start, load, done: true, cls: !!l.classId,
    aero: aerobicMinutes({ type: p?.type || l.type, intensity: p?.intensity || 3, minutes: l.minutes || (l.classId ? 50 : 0), cls: !!l.classId }),
    effort: effortOf({ type: l.type, intensity: ex ? null : p?.intensity, load, exercises: ex }), strength: ex || STRENGTH_TYPES.includes(l.type) };
}
function planSession(e) {
  const load = itemPlanLoad(e), cls = isClass(e), p = cls ? profileOf(e) : null;
  return { id: e.id, name: e.name, date: e.date, start: e.start, load, done: false, kind: e.kind, cls,
    aero: aerobicMinutes({ type: cls ? p?.type : e.kind === 'cardio' ? 'cardio' : e.type, intensity: cls ? p?.intensity || 3 : 3, minutes: e.minutes || (e.end ? mins(e.end) - mins(e.start) : 45), cls }),
    effort: effortOf({ kind: e.kind, intensity: cls ? p?.intensity || 3 : null, load, exercises: !!e.items?.length }),
    strength: e.kind === 'strength' || (cls && STRENGTH_TYPES.includes(p?.type)) };
}
// Logged workouts from 3 days before `from` (they still need recovering from), plus everything planned in [from, to].
const sessionsBetween = (from, to) => [
  ...S.log.filter(l => l.date >= shiftYmd(from, -3) && l.date <= to).map(logSession),
  ...[...S.agenda, ...S.activities].filter(e => e.status === 'planned' && e.date >= from && e.date <= to).map(planSession),
];
const weekIssues = days => assess(sessionsBetween(days[0], days[6]), { from: days[0], to: days[6], readiness: S.readiness });

// ---------- "Suggest plan" (js/suggest.js): previewed until Save, never stored before ----------
let suggestion = null; // { from, items, notes, state, checks }
const OWN = { full: 'Full body', upper: 'Upper body', lower: 'Lower body' };
// A saved template whose exercises are mostly this kind (upper / lower / full), so the Tracker opens ready.
const templateFor = type => S.templates.find(t => t.exercises?.length && dominantType(workoutLoad(t.exercises)) === type);
function ownPlan(kind, type, date) {
  if (kind === 'strength') {
    const t = templateFor(type);
    return { kind, type, name: t ? t.name : OWN[type], date, minutes: 60, ...(t ? { items: JSON.parse(JSON.stringify(t.exercises)) } : {}) };
  }
  return kind === 'cardio' ? { kind, name: 'Cardio', date, minutes: 45 } : { kind: 'mobility', name: 'Mobility', date, minutes: 30 };
}
function suggestCandidates(days) {
  const tr = S.prefs.train, allowed = new Set(tr.suggest.classes.map(n => n.toUpperCase())), studios = shownStudios(), now = nowHm(), today = todayYmd();
  const out = [];
  for (const date of days) {
    const day = isoDay(parseYmd(date)), av = availability(day, tr);
    if (av.off) continue; // unavailable: becomes a rest day
    const occ = schedule.classes.filter(c => c.day === day && allowed.has(c.name.toUpperCase()) && (!studios.length || studios.includes(c.studio)) && (date > today || c.start > now)).map(c => ({ c, date }));
    for (const r of rankClasses(occ, tr).filter(r => r.fits)) {
      const ci = classInfo(r.c) || {}, slot = ['full', 'upper', 'lower'].includes(ci.type) && ci.intensity >= 3 ? ci.type : ci.type === 'cardio' ? 'cardio' : 'light';
      const e = { id: `sg-${r.c.id}-${date}`, classId: r.c.id, name: fullName(r.c), date, start: r.c.start, end: r.c.end };
      out.push({ date, slot, label: `${fullName(r.c)} ${r.c.start}`, pref: 1 + (r.reasons.some(x => x.startsWith('preferred')) ? 2 : 0), session: planSession(e), option: { c: r.c } });
    }
    const own = (slot, kind, type, pref) => { const a = { id: `sg-${slot}-${date}`, ...ownPlan(kind, type, date) }; out.push({ date, slot, label: a.name, pref, session: planSession(a), option: { act: a } }); };
    if (date === today && now >= (av.to || '20:00')) continue; // too late today for your own workout
    for (const t of ['full', 'upper', 'lower']) own(t, 'strength', t, 2);
    own('cardio', 'cardio', null, 0);
    own('light', 'mobility', null, 0);
  }
  return out;
}
function runSuggest() {
  const today = todayYmd(), week = weekDays(plannerWeek || today), days = week.filter(d => d >= today), mon = week[0];
  const past = sessionsBetween(shiftYmd(mon, -14), shiftYmd(mon, -1));
  const r = suggestWeek({ week, days, context: sessionsBetween(shiftYmd(mon, -7), week[6]), candidates: suggestCandidates(days),
    intense: S.prefs.train.suggest.intense, readiness: S.readiness, today, restedWeeks: wellRested(past, shiftYmd(mon, -14)) && wellRested(past, shiftYmd(mon, -7)) });
  if (!r.items.length) return toast('Nothing to suggest: every day left this week already has a plan.');
  suggestion = { from: mon, ...r };
  renderAgenda();
  document.querySelector('.sugbar')?.scrollIntoView({ block: 'nearest' });
}
// Planner entries for the suggestions; `preview` marks them for display only.
function suggestionEntries(preview = true) {
  const agenda = [], activities = [], mark = it => (preview ? { _sugg: it.why } : {});
  for (const it of suggestion?.items || []) {
    if (it.option?.c) agenda.push({ ...classEntry(it.option.c, it.date), ...mark(it) });
    else if (it.slot === 'rest') activities.push({ id: uid(), kind: 'rest', name: 'Rest day', date: it.date, status: 'planned', friends: [], ...mark(it) });
    else { const { id, ...a } = it.option.act; activities.push({ id: uid(), ...JSON.parse(JSON.stringify(a)), status: 'planned', friends: [], ...mark(it) }); }
  }
  return { agenda, activities };
}
function saveSuggestion() {
  const { agenda, activities } = suggestionEntries(false), n = agenda.length + activities.length;
  S.agenda.push(...agenda); S.activities.push(...activities); save();
  suggestion = null; render(); toast(`Saved ${n} suggestion${n > 1 ? 's' : ''} to your planner`);
}
function suggestBarHtml() {
  const { after, minRest } = suggestion.checks, g = after.hits, groups = Object.keys(g).filter(k => g[k] >= 2).length;
  return `<div class="sugbar card">
    <div class="sug-checks small"><span>${groups === 3 ? '✅' : '◻️'} Muscles 2×: ${groups}/3</span><span>${after.aero >= CARDIO_TARGET ? '✅' : '◻️'} Cardio ${Math.round(after.aero)}/${CARDIO_TARGET} min</span><span>${after.rest >= minRest ? '✅' : '◻️'} Rest days ${after.rest}</span></div>
    <div class="row"><button class="btn grow" data-act="sugg-save">Save all</button><button class="btn plain grow" data-act="sugg-clear">Clear all</button>
      <button class="btn plain sug-info" data-act="sugg-info" aria-label="Notes and how suggestions work">ⓘ${suggestion.notes.length ? ` ${suggestion.notes.length}` : ''}</button></div></div>`;
}
function suggestInfoSheet() {
  const tr = S.prefs.train.suggest;
  const notes = suggestion?.notes || [];
  modal(`${notes.length ? `<h3>This week</h3><ul class="bal-list small">${notes.map(n => `<li>${h(n)}</li>`).join('')}</ul>` : ''}
    <h3>How suggestions work</h3>
    <p class="small">The week is filled from simple rules based on published guidelines, looking at this week and the one before:</p>
    <ul class="bal-list small">
      <li><b>Strength ${tr.intense}× a week</b>, split so ${Object.values(GROUP_LABEL).join(', ')} each get at least 2 sessions (ACSM 2026, WHO 2020, Schoenfeld 2016). BODYPUMP is used for full-body sessions when it fits your times.</li>
      <li><b>48 h</b> before the same muscles work hard again (24 h after a moderate session). Last week's final days count.</li>
      <li><b>About ${CARDIO_TARGET} cardio minutes</b> a week, at most 2 suggested sessions; vigorous classes count double, BODYPUMP half (WHO 2020; Willis 2012: cardio for body fat, strength for muscle).</li>
      <li><b>Cardio on non-strength days</b>, never a second session on a strength day (concurrent-training meta-analysis 2021).</li>
      <li><b>Rest:</b> at least 1 full rest day (2 with 4+ strength sessions or when your check-ins show low energy or very sore muscles). Free days stay rest days; one light extra only when your check-ins look good or your last two weeks were well rested.</li>
    </ul>
    <p class="tiny muted">General rules for healthy adults; the app doesn't know your age or health. Not medical advice. Sources: acsm.org resistance-training guidelines update (2026); WHO guidelines on physical activity (2020); Schoenfeld et al., Sports Med 2016; Willis et al., J Appl Physiol 2012; Schumann et al., Sports Med 2021.</p>`);
}

// Ranking hook (plan.js rankClasses): recent work on the same muscles lowers a class; untrained muscles this week raise it.
// Small weights on purpose: your times and priority class come first.
function recoveryAdjust(from, to) {
  const ctx = sessionsBetween(from, to), wk = weekLoad({ agenda: S.agenda, activities: S.activities, log: S.log, days: weekDays(from), profileOf });
  const trained = sumLoads([wk.done, wk.planned]);
  return ({ c, date }) => {
    const s = planSession({ id: 'cand', classId: c.id, name: fullName(c), date, start: c.start, end: c.end });
    const tired = [...new Set(ctx.flatMap(o => [...overlap(o, s), ...overlap(s, o)]))];
    if (tired.length) return { score: -30, reason: `${tired.slice(0, 2).map(muscleLabel).join(', ').toLowerCase()} worked around then` };
    if (Object.keys(s.load).some(m => s.load[m] >= 4 && !trained[m])) return { score: 15, reason: 'balances your week' };
    return null;
  };
}

// Daily readiness: once a day, skippable. Showing it counts as asked; answering replaces the skip.
const ENERGY = { low: 'Low energy', normal: 'Normal energy', high: 'High energy' };
const SORE = { fresh: 'Fresh', slight: 'Slightly sore', very: 'Very sore' };
let rdForm = null;
function readinessSheet() {
  const today = todayYmd(), r = S.readiness[today];
  rdForm = { energy: r?.energy || 'normal', soreness: r?.soreness || 'fresh', note: r?.note || '' };
  if (!r) { S.readiness[today] = { skipped: true, at: new Date().toISOString() }; save(); }
  const seg = (k, v, l) => `<button class="seg ${rdForm[k] === v ? 'on' : ''}" aria-pressed="${rdForm[k] === v}" data-act="rd" data-k="${k}" data-id="${v}">${l}</button>`;
  modal(`<h3>How do you feel today?</h3>
    <p class="small muted">Optional. It tunes today’s advice in the planner.</p>
    <label>Energy</label><div class="segrow">${seg('energy', 'low', 'Low')}${seg('energy', 'normal', 'Normal')}${seg('energy', 'high', 'High')}</div>
    <label>Muscles</label><div class="segrow">${seg('soreness', 'fresh', 'Fresh')}${seg('soreness', 'slight', 'Slightly sore')}${seg('soreness', 'very', 'Very sore')}</div>
    ${rdForm.note ? '' : `<button class="more" style="text-align:left" data-act="rd-note">＋ Add a note</button>`}
    <textarea id="rd-note" rows="2" maxlength="200" placeholder="Anything else?" ${rdForm.note ? '' : 'hidden'}>${h(rdForm.note)}</textarea>
    <div class="actions"><button class="btn grow" data-act="rd-save">Save</button><button class="btn plain grow" data-act="rd-skip">Skip</button></div>`);
}
function maybeAskReadiness() {
  if (!S.readiness[todayYmd()] && !$('#modal').open && !document.querySelector('.celebrate')) readinessSheet();
}

// Re-plan after a skipped workout: original week vs a proposal; nothing changes until Accept.
let replanState = null;
function proposeReplan(e) {
  const today = todayYmd(), days = weekDays(today), rest = days.filter(d => d >= today), now = nowHm();
  if (e.kind === 'rest' || !days.includes(e.date)) return false; // only re-plan the current week
  const future = (date, start) => date > today || (date === today && (!start || start > now));
  const sessions = sessionsBetween(days[0], days[6]).filter(x => x.id !== e.id);
  let options;
  if (isClass(e)) {
    const ranked = rankClasses(classOccurrences(e, rest), S.prefs.train).filter(r => future(r.date, r.c.start) && !r.reasons.includes('you’re unavailable that day'));
    options = ranked.map(r => {
      const alt = altGroup(e).find(a => a.status === 'alt' && a.classId === r.c.id && a.date === r.date);
      return { ...planSession({ id: 'new', classId: r.c.id, name: e.name, date: r.date, start: r.c.start, end: r.c.end }), id: 'new', c: r.c, altId: alt?.id,
        label: `${e.name} on ${fmtDate(r.date)} ${r.c.start} at ${studioById(r.c.studio).name}${alt ? ', your alternative' : ''}`,
        why: r.fits ? 'fits your times' : 'outside your times', rank: (r.fits ? 0.3 : 0) + (alt ? 0.5 : 0) + (r.reasons.some(x => x.startsWith('preferred')) ? 0.2 : 0) };
    });
  } else {
    options = rest.filter(d => d !== e.date && future(d, e.start) && !availability(isoDay(parseYmd(d)), S.prefs.train).off)
      .map(d => ({ ...planSession({ ...e, date: d }), id: 'new', label: `${e.name} on ${fmtDate(d)}${e.start ? ' ' + e.start : ''}`, rank: 0 }));
  }
  const moves = {};
  for (const x of [...S.agenda, ...S.activities].filter(x => x.status === 'planned' && x.id !== e.id && x.kind !== 'rest' && rest.includes(x.date) && future(x.date, x.start)))
    moves[x.id] = isClass(x)
      ? classOccurrences(x, rest).filter(o => !(o.c.id === x.classId && o.date === x.date)).map(o => ({ date: o.date, start: o.c.start, classId: o.c.id, label: `${fmtDate(o.date)} ${o.c.start}` }))
      : rest.filter(d => d !== x.date && future(d, x.start)).map(d => ({ date: d, start: x.start, label: fmtDate(d) }));
  if (!options.length) return false;
  const p = replan({ sessions, options, moves, range: { from: days[0], to: days[6], readiness: S.readiness } });
  replanState = { e, p };
  replanSheet(e, p, rest);
  return true;
}

function replanSheet(e, p, dates) {
  const items = d => [...S.log.filter(l => l.date === d).map(l => ({ ...l, status: 'done' })),
    ...[...S.agenda, ...S.activities].filter(x => x.date === d && (x.status === 'planned' || x.id === e.id))].sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  const add = p.changes?.[0]?.option, mv = p.changes?.[1];
  const line = (x, cls = '') => `<div class="rp ${cls}">${x.start ? `<b>${x.start}</b> ` : ''}${h(x.name)}</div>`;
  const col = (d, proposed) => items(d).map(x => {
    if (x.id === e.id) return line(x, 'gone');
    if (mv && x.id === mv.id) return proposed ? '' : line(x, 'moving');
    return line(x);
  }).join('') + (proposed && add?.date === d ? line({ name: e.name, start: add.start }, 'new') : '')
    + (proposed && mv?.to.date === d ? line({ name: mv.name, start: mv.to.start }, 'new') : '');
  const rows = dates.map(d => {
    const o = col(d, false), n = col(d, true);
    return o || n ? `<div class="rp-day">${fmtDate(d)}</div><div>${o || '<div class="rp muted">–</div>'}</div><div>${n || '<div class="rp muted">–</div>'}</div>` : '';
  }).join('');
  modal(`<h3>Re-plan your week</h3>
    <p class="small muted">You skipped ${h(e.name)} (${fmtDate(e.date)}). ${p.skip ? '' : 'Here’s a suggestion. Nothing changes until you accept.'}</p>
    ${p.skip ? '' : `<div class="rp-grid"><div></div><b class="small">Original</b><b class="small">Proposed</b>${rows}</div>`}
    <h4>${p.skip ? 'Suggestion: skip it this week' : 'Why'}</h4>
    <ul class="small">${p.reasons.map(r => `<li>${h(r)}</li>`).join('')}</ul>
    <p class="tiny muted">Rules of thumb about recovery, not medical advice.</p>
    <div class="actions">${p.skip ? `<button class="btn block" data-act="close">OK</button>`
      : `<button class="btn grow" data-act="replan-accept">Accept</button><button class="btn plain grow" data-act="close">Keep my plan</button>`}</div>`);
}

function applyReplan() {
  const { e, p } = replanState;
  for (const ch of p.changes) {
    if (ch.type === 'add') {
      const o = ch.option;
      if (o.altId) pickAlt(agendaEntry(o.altId));
      else if (isClass(e)) S.agenda.push(classEntry(o.c, o.date, { friends: [...(e.friends || [])] }));
      else { const { id, status, session, ...copy } = e; S.activities.push({ ...copy, id: uid(), date: o.date, status: 'planned', friends: [...(e.friends || [])] }); }
    } else {
      const x = planEntry(ch.id);
      if (isClass(x)) Object.assign(x, { ...classEntry(schedule.classes.find(c => c.id === ch.to.classId), ch.to.date), id: x.id, friends: x.friends, status: x.status, ...(x.alt ? { alt: x.alt } : {}) });
      else x.date = ch.to.date;
    }
  }
  replanState = null; save(); closeModal(); render(); toast('Week updated');
}

let mapMode = 'week'; // 'week' = done + still planned, 'done' = done only
function weekMapHtml(days) {
  const w = weekLoad({ agenda: S.agenda, activities: S.activities, log: S.log, days, profileOf });
  const load = mapMode === 'done' ? w.done : sumLoads([w.done, w.planned]);
  const seg = (v, l) => `<button class="seg ${mapMode === v ? 'on' : ''}" aria-pressed="${mapMode === v}" data-act="map-mode" data-id="${v}">${l}</button>`;
  return `<div class="card">${bodyMap(load, { floor: 12, caption: `<div class="segrow">${seg('week', 'Whole week')}${seg('done', 'Done so far')}</div>` })}</div>`;
}

// ---------- tracker: set up, then log a strength workout (inside the Planner) ----------
let tracker = null; // { id: activity id, picker: { q, eq } }
let trTimer = null;
const EQUIPMENT = ['dumbbell', 'barbell', 'machine', 'cable', 'bench', 'bodyweight'];
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const allExercises = () => [...S.customExercises, ...library];
const toItem = x => ({ exId: x.id || x.exId, name: x.name, equipment: x.equipment, primary: [...(x.primary || [])], secondary: [...(x.secondary || [])],
  impact: x.impact || 1, sets: typeof x.sets === 'number' ? x.sets : 3, reps: x.reps || '8–12', rest: x.rest || 90 });
const trAct = () => S.activities.find(a => a.id === tracker?.id);
const mmss = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function openTracker(id) { tracker = { id }; tab = 'agenda'; closeModal(); render(); window.scrollTo(0, 0); }
function newWorkout() {
  const a = { id: uid(), kind: 'strength', name: 'Strength workout', date: todayYmd(), start: nowHm(), status: 'planned', friends: [], items: [] };
  S.activities.push(a); save(); openTracker(a.id);
}

function renderTracker() {
  const a = trAct();
  if (!a) { tracker = null; return renderAgenda(); }
  a.items = a.items || [];
  clearInterval(trTimer);
  const head = `<div class="weeknav"><button class="btn sm plain" data-act="tr-back">‹ Planner</button>
    <div class="grow"><b>${h(a.name)}</b><span class="small muted">${fmtDate(a.date)}${a.start ? ' ' + a.start : ''}${a.minutes ? ` · ${a.minutes} min` : ''}</span></div>
    ${a.session ? `<b id="tr-clock" class="clockface">0:00</b>` : '<span style="width:40px"></span>'}</div>`;
  if (a.session) return renderRun(a, head);
  $('#view').innerHTML = `${head}
    <div class="card">${bodyMap(workoutLoad(a.items), { caption: '<b class="small">This workout</b>' })}</div>
    ${a.items.map((it, i) => `<div class="card ex">
      <div class="row"><div class="grow"><div class="name">${h(it.name)}</div><div class="small muted">${h(cap(it.equipment || ''))} · ${it.primary.map(muscleLabel).join(', ')}</div></div>
        <button class="btn sm plain" data-act="tr-up" data-id="${i}" aria-label="Move up" ${i ? '' : 'disabled'}>↑</button>
        <button class="btn sm plain" data-act="tr-down" data-id="${i}" aria-label="Move down" ${i < a.items.length - 1 ? '' : 'disabled'}>↓</button>
        <button class="btn sm plain" data-act="tr-del" data-id="${i}" aria-label="Remove ${h(it.name)}">✕</button></div>
      <div class="exrow"><span>Sets</span><button class="btn sm plain" data-act="tr-sets" data-id="${i}" data-d="-1" aria-label="Fewer sets">−</button><b>${it.sets}</b><button class="btn sm plain" data-act="tr-sets" data-id="${i}" data-d="1" aria-label="More sets">＋</button>
        <span>Reps</span><input data-trreps="${i}" value="${h(it.reps)}" aria-label="Reps" maxlength="7">
        <select data-trrest="${i}" aria-label="Rest">${[30, 45, 60, 90, 120, 180].map(r => `<option value="${r}" ${r === +it.rest ? 'selected' : ''}>${r}s rest</option>`).join('')}</select></div>
    </div>`).join('') || `<div class="empty">Add exercises, or start from a template.</div>`}
    <div class="actions"><button class="btn ghost grow" data-act="tr-pick">＋ Exercise</button><button class="btn plain grow" data-act="tr-templates">Templates</button></div>
    ${a.items.length ? `<div class="actions"><button class="btn plain grow" data-act="tr-save-tpl">Save as template</button></div>
      <div class="actions"><button class="btn block" data-act="tr-start">▶ Start workout</button></div>` : ''}`;
}

// Prefill a set: your last logged values for this exercise, else the low end of the target reps.
function lastSets(name) {
  const l = [...S.log].filter(x => x.exercises?.some(e => e.name === name)).sort((x, y) => byTime(y, x))[0];
  return l?.exercises.find(e => e.name === name).sets.filter(s => s.done) || [];
}
function startWorkout(a) {
  a.session = { startedAt: new Date().toISOString(), sets: a.items.map(it => {
    const prev = lastSets(it.name), reps = parseInt(it.reps, 10) || '';
    return Array.from({ length: it.sets }, (_, i) => ({ kg: (prev[i] || prev.at(-1))?.kg ?? '', reps: (prev[i] || prev.at(-1))?.reps ?? reps, done: false }));
  }) };
  save(); renderTracker();
}

let restUntil = 0;
function renderRun(a, head) {
  const ss = a.session.sets;
  $('#view').innerHTML = `${head}
    <div id="tr-rest" class="restbar" hidden></div>
    ${a.items.map((it, i) => `<div class="card ex">
      <div class="row between"><div class="name">${h(it.name)}</div><span class="small muted">${it.sets} × ${h(it.reps)}</span></div>
      ${(ss[i] || []).map((st, j) => `<div class="setrow ${st.done ? 'done' : ''}"><span class="muted">${j + 1}</span>
        <input data-set="${i}.${j}" data-f="kg" type="number" inputmode="decimal" step="0.5" min="0" value="${st.kg}" aria-label="Set ${j + 1} kg"><span class="muted">kg ×</span>
        <input data-set="${i}.${j}" data-f="reps" type="number" inputmode="numeric" min="0" value="${st.reps}" aria-label="Set ${j + 1} reps">
        <button class="tick" data-act="set-done" data-id="${i}.${j}" aria-pressed="${st.done}" aria-label="Set ${j + 1} done">✓</button></div>`).join('')}
      <div class="actions"><button class="btn sm plain" data-act="set-add" data-id="${i}">＋ Set</button>${(ss[i] || []).length ? `<button class="btn sm plain" data-act="set-del" data-id="${i}">− Set</button>` : ''}</div>
    </div>`).join('')}
    <div class="actions"><button class="btn block" data-act="tr-finish">Finish workout</button></div>
    <div class="actions"><button class="btn plain block" data-act="tr-discard">Discard workout</button></div>`;
  const tick = () => {
    const c = $('#tr-clock'), r = $('#tr-rest');
    if (!c) return clearInterval(trTimer);
    c.textContent = mmss((Date.now() - Date.parse(a.session.startedAt)) / 1000);
    const left = (restUntil - Date.now()) / 1000;
    r.hidden = left <= 0;
    if (left > 0) r.innerHTML = `Rest <b>${mmss(left)}</b> <button class="btn sm plain" data-act="rest-skip">Skip</button>`;
  };
  tick(); trTimer = setInterval(tick, 1000);
}

function finishSheet(a) {
  const min = Math.max(1, Math.round((Date.now() - Date.parse(a.session.startedAt)) / 60000));
  modal(`<h3>Finish ${h(a.name)}</h3>
    <label>Duration (minutes)</label><input id="fin-min" type="number" inputmode="numeric" min="1" max="600" value="${Math.min(min, 600)}">
    <label>Note (optional)</label><textarea id="fin-note" rows="2" maxlength="300" placeholder="How did it go?"></textarea>
    <div class="actions"><button class="btn block" data-act="tr-save">Save workout</button></div>`);
}
function saveWorkout(a) {
  // The log entry is a snapshot: exercise names, muscles and sets as done today.
  const exercises = a.items.map((it, i) => ({ exId: it.exId, name: it.name, equipment: it.equipment, primary: it.primary, secondary: it.secondary, impact: it.impact,
    sets: (a.session.sets[i] || []).map(s => ({ kg: s.kg === '' ? null : +s.kg, reps: s.reps === '' ? null : +s.reps, done: !!s.done })) }));
  const minutes = +$('#fin-min').value || null, note = $('#fin-note').value.trim();
  const date = a.date > todayYmd() ? todayYmd() : a.date, start = a.start || new Date(a.session.startedAt).toTimeString().slice(0, 5);
  const type = dominantType(workoutLoad(exercises));
  a.status = 'done'; a.date = date; delete a.session;
  const l = logWorkout({ date, start, name: a.name, type, studio: '', studioName: '', friends: a.friends || [], activityId: a.id,
    ...(minutes ? { minutes } : {}), exercises, ...(note ? { note } : {}) });
  tracker = null; clearInterval(trTimer); closeModal(); render();
  const done = exercises.reduce((n, e) => n + e.sets.filter(s => s.done).length, 0);
  toast(`Logged ${a.name} · ${done} sets · ${typeById(type).label}`, [{ label: 'Edit', act: 'log-edit', id: l.id }]);
  checkNewBadges();
}

// Library picker: search + equipment filter; tap to add (the sheet stays open to add more).
function pickerSheet() {
  const pk = tracker.picker || (tracker.picker = { q: '', eq: '' }), a = trAct(), q = pk.q.toLowerCase();
  const list = allExercises().filter(x => (!pk.eq || (pk.eq === 'mine' ? x.custom : x.equipment === pk.eq))
    && (!q || x.name.toLowerCase().includes(q) || [...x.primary, ...x.secondary].some(m => muscleLabel(m).toLowerCase().includes(q))));
  const added = new Set(a.items.map(i => i.exId));
  const chip = (v, l) => `<button class="chip ${pk.eq === v ? 'on' : ''}" data-act="pk-eq" data-id="${v}">${l}</button>`;
  modal(`<h3>Add exercise</h3>
    <input id="pk-q" type="search" placeholder="Search, e.g. press, chest, legs" value="${h(pk.q)}" autocomplete="off">
    <div class="chips" style="margin-top:8px">${chip('', 'All')}${EQUIPMENT.map(e => chip(e, cap(e))).join('')}${S.customExercises.length ? chip('mine', 'Mine') : ''}</div>
    <div id="pk-list">${list.map(x => `<button class="prow pick act" data-act="pk-add" data-id="${h(x.id)}">
      <span class="t">${added.has(x.id) ? '✓' : '＋'}</span><span class="n">${h(x.name)}</span><span class="st"></span>
      <span class="m">${h(cap(x.equipment))} · ${x.primary.map(muscleLabel).join(', ')}${x.secondary.length ? ` (+ ${x.secondary.map(muscleLabel).join(', ')})` : ''}</span></button>`).join('') || `<div class="empty">No match.</div>`}</div>
    <div class="actions"><button class="btn ghost block" data-act="cx-new">＋ New exercise</button></div>`, () => {
    const inp = $('#pk-q'); inp.oninput = () => { pk.q = inp.value; const pos = inp.selectionStart; pickerSheet(); const n = $('#pk-q'); n.focus(); n.setSelectionRange(pos, pos); };
  });
}

// Custom exercise: name, equipment, muscles (needed for the body map and recovery), impact.
let cxForm = null;
function customSheet() {
  cxForm = cxForm || { primary: [], secondary: [], impact: 2, equipment: 'dumbbell' };
  const f = cxForm, chips = (key) => MUSCLES.map(m => `<button class="chip ${f[key].includes(m.id) ? 'on' : ''}" data-act="cx-m" data-id="${m.id}" data-k="${key}">${m.label}</button>`).join('');
  modal(`<h3>New exercise</h3>
    <label>Name</label><input id="cx-name" maxlength="50" value="${h(f.name || '')}" placeholder="e.g. Cable kickback">
    <label>Equipment</label><select id="cx-eq">${[...EQUIPMENT, 'band', 'kettlebell', 'other'].map(e => `<option value="${e}" ${e === f.equipment ? 'selected' : ''}>${cap(e)}</option>`).join('')}</select>
    <label>Main muscles</label><div class="chipwrap">${chips('primary')}</div>
    <label>Also works (optional)</label><div class="chipwrap">${chips('secondary')}</div>
    <label>Effort per set</label><div class="segrow">${[[1, 'Light'], [2, 'Medium'], [3, 'Heavy']].map(([v, l]) => `<button class="seg ${f.impact === v ? 'on' : ''}" data-act="cx-imp" data-id="${v}">${l}</button>`).join('')}</div>
    <div class="actions"><button class="btn block" data-act="cx-save">Save and add</button></div>`);
}
const keepCx = () => { if ($('#cx-name')) { cxForm.name = $('#cx-name').value; cxForm.equipment = $('#cx-eq').value; } };

function templatesSheet() {
  modal(`<h3>Templates</h3>
    ${S.templates.length ? S.templates.map(t => `<div class="alt-row"><span class="grow"><b>${h(t.name)}</b><br><span class="small muted">${t.exercises.length} exercises · ${h(t.exercises.slice(0, 3).map(e => e.name).join(', '))}</span></span>
      <button class="btn sm" data-act="tpl-use" data-id="${t.id}">Use</button>
      <button class="btn sm plain" data-act="tpl-rename" data-id="${t.id}" aria-label="Rename ${h(t.name)}">✎</button>
      <button class="btn sm plain" data-act="tpl-copy" data-id="${t.id}" aria-label="Duplicate ${h(t.name)}">⧉</button>
      <button class="btn sm plain" data-act="tpl-del" data-id="${t.id}" aria-label="Delete ${h(t.name)}">✕</button></div>`).join('')
      : `<p class="muted">No templates yet. Set up a workout and tap “Save as template”.</p>`}
    <p class="small muted">Using a template copies it into this workout, so changes here don’t touch the template. To update a template, save again under the same name.</p>`);
}

// Sets of a logged workout, read-only (shown when editing it).
const setsSummaryHtml = l => `<div class="card small">${l.exercises.map(e => `<div><b>${h(e.name)}</b> <span class="muted">${(e.sets || []).filter(s => s.done).map(s => `${s.kg ?? '–'}×${s.reps ?? '–'}`).join(', ') || 'no sets ticked'}</span></div>`).join('')}
  ${l.note ? `<div class="muted" style="margin-top:4px">“${h(l.note)}”</div>` : ''}</div>`;

function calendarSheet(e) {
  const emails = e.friends.map(id => S.friends.find(f => f.id === id)?.email).filter(Boolean);
  modal(`<h3>Add to calendar</h3>
    <p class="small muted">${h(e.name)} · ${fmtDate(e.date)} ${e.start}</p>
    <div class="actions" style="flex-direction:column">
      <a class="btn" href="${h(gcalUrl(e, emails))}" target="_blank" rel="noopener">Google Calendar${emails.length ? ` (invites ${emails.length} friend${emails.length > 1 ? 's' : ''})` : ''}</a>
      <button class="btn ghost" data-act="ics" data-id="${e.id}">Download .ics (any calendar app)</button>
    </div>
    <p class="small muted">${emails.length ? 'Saving the Google Calendar event sends real invites to your friends’ email addresses.' : 'Add friends with an email address to send calendar invites.'}</p>`);
}

function inviteSheet(e) {
  if (!S.me.name && !S.me.asked) return modal(`<h3>Your name</h3>
    <p class="small muted">Shown to friends when they open your invite link, so the class is added with you as their friend.</p>
    <label>Name</label><input id="me-name" placeholder="Chris" maxlength="40">
    <label>Phone (optional, so they can message you)</label><input id="me-phone" type="tel" placeholder="0151 2345678">
    <div class="actions"><button class="btn block" data-act="me-save" data-id="${e.id}">Continue</button></div>`);
  modal(`<h3>Invite friends</h3>
    <p class="small muted">${h(e.name)} · ${fmtDate(e.date)} ${e.start} · ${h(e.studioName)}</p>
    ${S.friends.length ? S.friends.map(f => `<label class="check"><input type="checkbox" data-friend="${f.id}" ${e.friends.includes(f.id) ? 'checked' : ''}> <span class="grow">${h(f.name)}</span>
      <span class="row">
        ${f.phone ? `<a class="btn sm plain" target="_blank" rel="noopener" href="https://wa.me/${waPhone(f.phone)}?text=${encodeURIComponent(inviteText(e))}" data-act="mark-invited" data-id="${e.id}" data-friend="${f.id}">WhatsApp</a>
                     <a class="btn sm plain" href="sms:${h(f.phone)}?body=${encodeURIComponent(inviteText(e))}" data-act="mark-invited" data-id="${e.id}" data-friend="${f.id}">SMS</a>` : ''}
        ${f.email ? `<a class="btn sm plain" href="mailto:${h(f.email)}?subject=${encodeURIComponent('Workout: ' + e.name)}&body=${encodeURIComponent(inviteText(e))}" data-act="mark-invited" data-id="${e.id}" data-friend="${f.id}">Email</a>` : ''}
      </span></label>`).join('')
      : `<p class="muted">Who are you inviting?</p>`}
    <div class="lf-friends">${quickFriendHtml()}</div>
    <div class="actions" style="flex-direction:column">
      <button class="btn" data-act="share" data-id="${e.id}">Share via… (any app)</button>
      <button class="btn ghost" data-act="cal" data-id="${e.id}">Send calendar invite</button>
    </div>`, () => {
    document.querySelectorAll('#modal-body input[data-friend]').forEach(cb => cb.addEventListener('change', () => {
      e.friends = cb.checked ? [...new Set([...e.friends, cb.dataset.friend])] : e.friends.filter(id => id !== cb.dataset.friend);
      save();
    }));
    addFriendTo = fid => { e.friends.push(fid); save(); inviteSheet(e); };
  });
}

// Inline "＋ Friend" (name only, saved to the Friends list); addFriendTo(id) ticks them where they were added.
let addFriendTo = null;
const quickFriendHtml = () => `<button class="chip" data-act="qf-open">＋ Friend</button>
  <span id="qf" class="qf" hidden><input id="qf-name" placeholder="Name" maxlength="40" aria-label="Friend's name"><button class="chip on" data-act="qf-add">Add</button></span>`;
function quickAddFriend() {
  const name = $('#qf-name').value.trim();
  if (!name) return $('#qf-name').focus();
  const f = { id: uid(), name, phone: '', email: '' };
  S.friends.push(f); save(); addFriendTo?.(f.id);
}

function renderFriends() {
  $('#view').innerHTML = `
    <div class="card">
      <b>Add a friend</b>
      <label>Name</label><input id="fr-name" placeholder="Alex">
      <label>Phone (for WhatsApp / SMS)</label><input id="fr-phone" type="tel" placeholder="0151 2345678">
      <label>Email (for calendar invites)</label><input id="fr-email" type="email" placeholder="alex@example.com">
      <div class="actions">
        <button class="btn" data-act="friend-add">Add</button>
      </div>
    </div>
    <h2>Your friends</h2>
    ${S.friends.length ? S.friends.map(f => {
      const n = S.log.filter(l => (l.friends || []).includes(f.id)).length;
      return `<div class="card row"><div class="grow"><div class="name">${h(f.name)}</div>
        <div class="muted small">${h([f.phone, f.email].filter(Boolean).join(' · ') || 'no contact info')}${n ? ` · ${n} workout${n > 1 ? 's' : ''} together` : ''}</div></div>
        <button class="btn sm plain" data-act="friend-edit" data-id="${f.id}">Edit</button>
        <button class="btn sm plain" data-act="friend-del" data-id="${f.id}" aria-label="Remove ${h(f.name)}">✕</button></div>`;
    }).join('') : `<div class="empty">No friends yet.</div>`}`;
}
function friendSheet(f) {
  modal(`<h3>Edit friend</h3>
    <label>Name</label><input id="fe-name" value="${h(f.name)}">
    <label>Phone (for WhatsApp / SMS)</label><input id="fe-phone" type="tel" value="${h(f.phone)}" placeholder="0151 2345678">
    <label>Email (for calendar invites)</label><input id="fe-email" type="email" value="${h(f.email)}" placeholder="alex@example.com">
    <div class="actions"><button class="btn block" data-act="friend-save" data-id="${f.id}">Save</button></div>`);
}

// ---------- gamification ----------
function weekKey(s) {
  const d = parseYmd(s); d.setDate(d.getDate() + 4 - isoDay(d)); // Thursday of ISO week
  const y = d.getFullYear(), start = new Date(y, 0, 1);
  return `${y}-W${String(Math.ceil(((d - start) / 864e5 + 1) / 7)).padStart(2, '0')}`;
}
const WORKOUT_TYPES = [
  { id: 'upper', ico: '💪', label: 'Upper body', short: 'Upper' },
  { id: 'lower', ico: '🦵', label: 'Lower body', short: 'Lower' },
  { id: 'full', ico: '🏋️', label: 'Full body', short: 'Full' },
  { id: 'cardio', ico: '🫀', label: 'Cardio', short: 'Cardio' },
  { id: 'yoga', ico: '🧘', label: 'Yoga', short: 'Yoga' },
  { id: 'other', ico: '✨', label: 'Other', short: 'Other' },
];
const typeById = id => WORKOUT_TYPES.find(t => t.id === id);
const TYPE_STEP = 5; // a type level every 5 workouts of that type
const frac = (have, need, unit) => `${have}/${need}${unit ? ' ' + unit : ''}`;
const isTypeBadge = b => b.id.startsWith('type-');
const hmMinutes = (a, b) => { const m = s => +s.slice(0, 2) * 60 + +s.slice(3, 5); return a && b ? m(b) - m(a) : null; };

// Cached until the log, plans, goal or day change: it scores every past week.
let statsCache = { key: '', value: null };
function stats() {
  const key = JSON.stringify([S.log, S.agenda, S.activities, S.prefs.weeklyGoal, S.lastSync, todayYmd()]);
  if (statsCache.key !== key) statsCache = { key, value: computeStats() };
  return statsCache.value;
}
function computeStats() {
  const log = [...S.log].sort((a, b) => a.date.localeCompare(b.date));
  const goal = S.prefs.weeklyGoal;
  const perWeek = {};
  for (const l of log) perWeek[weekKey(l.date)] = (perWeek[weekKey(l.date)] || 0) + 1;
  const thisWeek = perWeek[weekKey(todayYmd())] || 0;
  // Streak of weeks that met the goal, counting back from this week (or last week if this one isn't done yet).
  let streak = 0;
  const d = new Date();
  if (thisWeek < goal) d.setDate(d.getDate() - 7);
  while ((perWeek[weekKey(ymd(d))] || 0) >= goal) { streak++; d.setDate(d.getDate() - 7); }
  // Longest run of goal-meeting weeks, from the first logged week to this one.
  let longestStreak = 0, run = 0;
  if (log.length) {
    const w = parseYmd(log[0].date), end = weekKey(todayYmd());
    for (let guard = 0; guard < 600; guard++, w.setDate(w.getDate() + 7)) {
      run = (perWeek[weekKey(ymd(w))] || 0) >= goal ? run + 1 : 0;
      longestStreak = Math.max(longestStreak, run);
      if (weekKey(ymd(w)) === end) break;
    }
  }
  longestStreak = Math.max(longestStreak, streak);
  // Consistency: the longest run of weeks with at least 2 logged workouts.
  let steady = 0;
  if (log.length) for (let w = weekDays(log[0].date)[0], run2 = 0; w <= todayYmd(); w = shiftYmd(w, 7)) {
    run2 = (perWeek[weekKey(w)] || 0) >= 2 ? run2 + 1 : 0; steady = Math.max(steady, run2);
  }
  // Finished weeks (before this one) with workouts, scored on what was actually done.
  const sess = log.map(logSession), plans = [...S.agenda, ...S.activities], weekly = [];
  if (log.length) for (let from = weekDays(log[0].date)[0]; from < weekDays(todayYmd())[0]; from = shiftYmd(from, 7)) {
    const to = shiftYmd(from, 6), ss = sess.filter(x => x.date >= shiftYmd(from, -3) && x.date <= to), n = ss.filter(x => x.date >= from).length;
    if (n) weekly.push({ n, b: balance({ sessions: ss, from, to, plan: followThrough(plans, from, to), goal }) });
  }
  const balancedWeeks = weekly.filter(w => w.b.total >= 80).length;
  const restfulWeeks = weekly.filter(w => w.n >= goal && w.b.parts.find(p => p.id === 'recovery').points === 20).length;
  const strengthDone = sess.filter(x => x.strength).length, pumps = log.filter(l => /^BODYPUMP/i.test(l.name || '')).length;
  const pbs = strengthHistory(log).filter(x => x.improved).length;
  const seen = new Set();
  let points = 0;
  for (const l of log) {
    points += 10;
    if ((l.friends || []).length) points += 5;
    const t = (l.name || '').toUpperCase();
    if (t && !seen.has(t)) { seen.add(t); points += 15; }
  }
  points += streak * 20;
  const studios = new Set(log.map(l => l.studio).filter(Boolean));
  const LEVELS = ['Rookie', 'Regular', 'Committed', 'Athlete', 'Machine', 'Legend'];
  const level = Math.floor(points / 150);
  const weekends = new Set(), satWeeks = new Set(log.filter(l => isoDay(parseYmd(l.date)) === 6).map(l => weekKey(l.date)));
  log.filter(l => isoDay(parseYmd(l.date)) === 7 && satWeeks.has(weekKey(l.date))).forEach(l => weekends.add(weekKey(l.date)));
  const total = log.length;
  // Workout types: counts per type, and the most different types in any one week / calendar month.
  const typed = log.filter(l => typeById(l.type));
  const perType = Object.fromEntries(WORKOUT_TYPES.map(t => [t.id, typed.filter(l => l.type === t.id).length]));
  const mostTypes = keyOf => {
    const groups = {};
    for (const l of typed) (groups[keyOf(l.date)] ||= new Set()).add(l.type);
    return Math.max(0, ...Object.values(groups).map(g => g.size));
  };
  const weekTypes = mostTypes(weekKey), monthTypes = mostTypes(s => s.slice(0, 7));
  // Workout length (only entries with a logged duration count). "Hour-long" = 50+ min: a standard Superfit class slot.
  const timed = log.filter(l => l.minutes > 0), HOUR = 50;
  const totalMin = timed.reduce((a, l) => a + l.minutes, 0);
  const longest = Math.max(0, ...timed.map(l => l.minutes));
  const hourLong = timed.filter(l => l.minutes >= HOUR);
  const bestWeek = list => { const w = {}; for (const l of list) w[weekKey(l.date)] = (w[weekKey(l.date)] || 0) + (l.minutes || 1); return Math.max(0, ...Object.values(w)); };
  const bestWeekMin = bestWeek(timed), bestWeekHours = bestWeek(hourLong.map(l => ({ date: l.date, minutes: 1 })));
  const quick = timed.filter(l => l.minutes <= 30).length;
  const hours = Math.floor(totalMin / 60);

  // Badge: { id, ico, name, how, earned, prog: [have, need] | null, family }. Ids are stable: they key
  // "already celebrated" in storage. Streak badges use the best streak so an earned badge is never lost.
  const count = (id, ico, name, how, have, need, family, unit) => ({ id, ico, name, how, earned: have >= need, prog: [Math.min(have, need), need], family, unit });
  // A level tile: level n at n * step (each level is one badge).
  const levels = (id, ico, name, how, have, step, unit) => { const lvl = Math.floor(have / step); return { id, ico, name, how, level: lvl, earned: lvl > 0, prog: [have, (lvl + 1) * step], family: id, unit }; };
  const timeHint = ' Add a duration with ⏱ when you log; classes you check in to count their length.';
  const flag = (id, ico, name, how, earned) => ({ id, ico, name, how, earned, prog: null, family: id });
  // A tiered tile: level n when `have` reaches steps[n - 1].
  const tiers = (id, ico, name, how, have, steps, unit) => {
    const lvl = steps.filter(x => have >= x).length;
    return { id, ico, name, how: `${how} Levels at ${steps.slice(0, -1).join(', ')} and ${steps.at(-1)}.`, level: lvl, earned: lvl > 0, prog: [have, steps[lvl] ?? steps.at(-1)], family: id, unit, max: lvl === steps.length };
  };
  const workouts = n => `Log ${n} workout${n > 1 ? 's' : ''}: classes you check in to or workouts you log yourself.`;
  const badges = [
    count('hour-1', '🕐', 'First hour', `Do a workout of about an hour (${HOUR} minutes or more, so a standard Superfit class counts).` + timeHint, longest, HOUR, 'hour-1', 'min'),
    levels('hour-club', '💯', 'Hour club', `Every 5 hour-long workouts (${HOUR}+ minutes) earns the next level.` + timeHint, hourLong.length, 5),
    count('hour-week-3', '🔁', 'Hour habit', `Do 3 hour-long workouts (${HOUR}+ minutes) in one week (Mon–Sun).` + timeHint, bestWeekHours, 3, 'hour-week'),
    count('workouts-1', '🌱', 'First workout', workouts(1), total, 1, 'workouts'),
    count('workouts-5', '🔥', '5 workouts', workouts(5), total, 5, 'workouts'),
    count('workouts-10', '🎖️', '10 workouts', workouts(10), total, 10, 'workouts'),
    count('workouts-25', '🏅', '25 workouts', workouts(25), total, 25, 'workouts'),
    count('workouts-50', '🏆', '50 workouts', workouts(50), total, 50, 'workouts'),
    count('workouts-100', '👑', '100 workouts', workouts(100), total, 100, 'workouts'),
    count('streak-3', '📆', '3-week streak', 'Meet your weekly goal 3 weeks in a row.', longestStreak, 3, 'streak'),
    count('streak-8', '⚡', '8-week streak', 'Meet your weekly goal 8 weeks in a row.', longestStreak, 8, 'streak'),
    levels('time-trained', '⏱️', 'Time trained', 'Every 10 hours of logged workout time earns the next level.' + timeHint, hours, 10, 'h'),
    count('long-90', '🏃', 'Long haul', 'Do one workout of 90 minutes or more.' + timeHint, longest, 90, 'long-90', 'min'),
    count('week-300', '📈', 'Big week', 'Log 5 hours of workouts in one week (Mon–Sun).' + timeHint, Math.floor(bestWeekMin / 6) / 10, 5, 'week-300', 'h'),
    count('quick-5', '💨', 'Quick hit', 'Log 5 short workouts of 30 minutes or less.' + timeHint, quick, 5, 'quick-5'),
    flag('friend', '🤝', 'Brought a friend', 'Log a workout with a friend: tap ＋ Friend when you log it (or Edit a logged workout), or invite a friend to a planned class and check in.', log.some(l => (l.friends || []).length)),
    count('classes-5', '🎨', '5 class types', 'Do 5 different classes or workouts (by name).', seen.size, 5, 'classes'),
    count('studios-2', '🧭', '2 studios', 'Work out at 2 different Superfit studios.', studios.size, 2, 'studios'),
    count('mixed-week', '🌈', 'Mixed week', 'Log 3 different workout types in one week (Mon–Sun).', weekTypes, 3, 'mixed-week'),
    count('allround-month', '🗺️', 'All-rounder month', 'Log 5 different workout types in one calendar month.', monthTypes, 5, 'allround-month'),
    flag('early', '🌅', 'Early bird', 'Log a workout that starts before 09:00.', log.some(l => l.start && l.start < '09:00')),
    flag('night', '🦉', 'Night owl', 'Log a workout that starts at 20:00 or later.', log.some(l => l.start && l.start >= '20:00')),
    flag('weekend', '🎯', 'Weekend warrior', 'Work out on both Saturday and Sunday of the same weekend.', weekends.size > 0),
    tiers('consistency', '🗓️', 'Consistency', 'Log at least 2 workouts a week, several weeks in a row (Mon–Sun).', steady, [4, 8, 16, 26, 52], 'wk'),
    tiers('strength-builder', '🏗️', 'Strength builder', 'Log strength workouts: Tracker workouts, upper/lower/full body workouts or strength classes.', strengthDone, [10, 25, 50, 100, 200]),
    tiers('personal-best', '📈', 'Personal best', 'Beat your first logged session of an exercise in the Tracker (more kg, or more reps at the same kg). One per exercise.', pbs, [1, 3, 5, 10]),
    tiers('balanced-week', '⚖️', 'Balanced week', 'Finish a week with a balance score of 80 or more, counting what you logged.', balancedWeeks, [1, 4, 12, 26, 52]),
    tiers('recovery-champ', '🛌', 'Recovery champion', 'Finish a week that met your weekly goal, with at least one rest or easy day and no recovery cautions.', restfulWeeks, [1, 4, 12, 26, 52]),
    tiers('bodypump', '🏋️', 'BODYPUMP regular', 'Log BODYPUMP or BODYPUMP HEAVY classes.', pumps, [10, 25, 50, 100, 200]),
    // One tile per workout type; every TYPE_STEP workouts of that type is the next level (each level is a badge).
    ...WORKOUT_TYPES.map(t => {
      const n = perType[t.id], lvl = Math.floor(n / TYPE_STEP), next = (lvl + 1) * TYPE_STEP;
      return { id: `type-${t.id}`, ico: t.ico, name: t.label, level: lvl, earned: lvl > 0, prog: [n, next], family: `type-${t.id}`,
        how: `Every ${TYPE_STEP} ${t.label.toLowerCase()} workouts earns the next level. Pick “${t.short}” when you log, or check in to a ${t.label.toLowerCase()} class.` };
    }),
  ];
  // Earned badge ids; a type tile contributes one id per level reached.
  const earnedIds = badges.flatMap(b => (b.level !== undefined ? Array.from({ length: b.level }, (_, i) => `${b.id}-${i + 1}`) : b.earned ? [b.id] : []));

  // Badges in progress: the nearest unfinished badge of each kind, closest to done first, at most 3.
  // Only kinds with some progress are shown; with none at all, the single nearest badge is.
  const nearest = {};
  for (const b of badges) {
    if (!b.prog || (b.earned && b.level === undefined) || b.max) continue;
    const [have, need] = b.prog;
    const name = b.level !== undefined ? `${b.name} level ${b.level + 1}` : b.name;
    if (!nearest[b.family] || need < nearest[b.family].need) nearest[b.family] = { id: b.id, ico: b.ico, name, have, need, unit: b.unit };
  }
  const byRatio = (a, b) => b.have / b.need - a.have / a.need || a.need - b.need;
  const open = Object.values(nearest).sort(byRatio);
  const nextBadges = open.some(b => b.have > 0) ? open.filter(b => b.have > 0).slice(0, 3) : open.filter(b => b.id === 'workouts-1').slice(0, 1);
  const nextBadge = nextBadges[0] || null;
  return { total, thisWeek, goal, streak, longestStreak, nextBadge, nextBadges, points, hours, level: LEVELS[Math.min(level, LEVELS.length - 1)], levelProgress: (points % 150) / 150, badges, earnedIds, types: seen.size };
}

// Display info for an earned id (type levels are "type-cardio-2").
function badgeView(id, s = stats()) {
  const exact = s.badges.find(x => x.id === id);
  if (exact) return { ...exact, title: exact.name };
  const m = id.match(/^(.+)-(\d+)$/), b = m && s.badges.find(x => x.id === m[1] && x.level !== undefined);
  return b && { ...b, title: `${b.name} · level ${m[2]}` };
}

// ---------- celebrations ----------
const celebrations = [];
function celebrate(ico, title, sub, { big = false, onDone } = {}) {
  celebrations.push({ ico, title, sub, big, onDone });
  if (celebrations.length === 1) showCelebration();
}
function showCelebration() {
  const c = celebrations[0];
  if (!c) return setTimeout(maybeAskReadiness, 300); // the daily check waits until celebrations end
  const el = document.createElement('div');
  el.className = `celebrate ${c.big ? 'big' : ''}`;
  el.setAttribute('role', 'alert');
  const dots = Array.from({ length: c.big ? 20 : 12 }, (_, i) => `<i style="--a:${(360 / (c.big ? 20 : 12)) * i}deg;--d:${i % 3}"></i>`).join('');
  el.innerHTML = `<div class="cel-card"><div class="cel-burst" aria-hidden="true">${dots}</div><div class="cel-ico">${c.ico}</div>
    <div class="cel-title">${h(c.title)}</div>${c.sub ? `<div class="cel-sub">${h(c.sub)}</div>` : ''}<div class="cel-hint">Tap to continue</div></div>`;
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    el.classList.add('out');
    setTimeout(() => { el.remove(); celebrations.shift(); c.onDone?.(); showCelebration(); }, 200);
  };
  el.addEventListener('click', close);
  setTimeout(close, c.big ? 4000 : 2600);
  document.body.append(el);
}

// Celebrates badges earned since last time. The first run after an upgrade only records what was
// already earned, so existing users don't get a flood of pop-ups.
// Rewards every 5 badges, three at a time (js/progress.js); adds the current tiers, never removes any.
function syncRewards(earned) {
  const r = addRewardTiers(S.rewards, earned);
  if (r.added) S.rewards = r.rewards;
  return r.added > 0;
}

function checkNewBadges() {
  const s = stats();
  if (syncRewards(s.earnedIds.length)) save();
  if (!Array.isArray(S.badgesSeen)) { S.badgesSeen = s.earnedIds; save(); return; }
  const fresh = s.earnedIds.filter(id => !S.badgesSeen.includes(id));
  if (!fresh.length) return;
  S.badgesSeen = [...S.badgesSeen, ...fresh];
  save();
  for (const id of fresh) { const v = badgeView(id, s); if (v) celebrate(v.ico, 'Badge earned!', v.title); }
}

function badgeSheet(id) {
  const b = stats().badges.find(x => x.id === id);
  if (!b) return;
  const isLevel = b.level !== undefined;
  const [have, need] = b.prog || [];
  const status = isLevel
    ? (b.max ? `Top level ${b.level} reached ✓` : b.level ? `Level ${b.level} reached · ${frac(have, need, b.unit)} to level ${b.level + 1}` : `${frac(have, need, b.unit)} to level 1`)
    : b.earned ? 'Earned ✓' : b.prog ? frac(have, need, b.unit) : 'Locked';
  modal(`<div class="badge-detail ${b.earned ? '' : 'locked'}">
      <div class="bd-ico">${b.ico}</div><h3>${h(isTypeBadge(b) ? `${b.name} workouts` : b.name)}</h3>
      <p>${h(b.how)}</p>
      ${b.prog ? `<div class="bar"><div style="width:${Math.min(100, (have / need) * 100)}%"></div></div>` : ''}
      <p class="small ${b.earned ? '' : 'muted'}"><b>${status}</b></p>
    </div>`);
}

const workoutLine = l => `${fmtDate(l.date)}${l.start ? ' ' + l.start : ''}${l.minutes ? ` · ${l.minutes} min` : ''}${l.studioName ? ' · ' + h(l.studioName) : ''}${(l.friends || []).length ? ' · 👥 ' + l.friends.length : ''}`;
const workoutIcon = l => typeById(l.type)?.ico || '✓';

// ---------- progress: balance, trends, muscles over time, strength (js/progress.js) ----------
// This week counts what's done plus what's still planned; other weeks only what was logged.
function weekScore(from, projected) {
  const to = shiftYmd(from, 6);
  const sessions = projected ? sessionsBetween(from, to) : S.log.filter(l => l.date >= shiftYmd(from, -3) && l.date <= to).map(logSession);
  return balance({ sessions, from, to, plan: followThrough([...S.agenda, ...S.activities], from, to), goal: S.prefs.weeklyGoal, projected, readiness: S.readiness });
}
const partBars = b => b.parts.map(p => `<div class="bal-part"><span>${p.label}</span><div class="bar"><div style="width:${(p.points / p.max) * 100}%"></div></div><b>${p.points}</b></div>`).join('');
function balanceHtml() {
  const mon = weekDays(todayYmd())[0], cur = weekScore(mon, true), last = weekScore(shiftYmd(mon, -7), false);
  return `<button class="card balance" data-act="balance">
    <div class="row between"><b>Weekly balance</b><span class="small muted">Last week ${last.total}</span></div>
    <div class="bal-total"><b>${cur.total}</b><span class="muted">/ 100 with your plan</span></div>
    ${partBars(cur)}
    <span class="tiny muted">Tap to see how it’s worked out.</span></button>`;
}
function balanceSheet() {
  const mon = weekDays(todayYmd())[0], cur = weekScore(mon, true), last = weekScore(shiftYmd(mon, -7), false);
  const rows = b => b.parts.map(p => `<li><b>${p.label} ${p.points}/${p.max}</b><br><span class="small muted">${h(p.text)}</span></li>`).join('');
  modal(`<h3>Weekly balance: ${cur.total}/100</h3>
    <p class="small muted">This week, counting what you’ve done and what’s still planned. Five parts, each with a cap, so more training doesn’t always score more and rest never costs points.</p>
    <ul class="bal-list">${rows(cur)}</ul>
    <h4>Last week: ${last.total}/100</h4><ul class="bal-list">${rows(last)}</ul>
    <p class="tiny muted">Strength: 2–4 sessions score full, 5 or more a bit less. Classes: 2 score full. Muscle spread: chest, back, shoulders, arms, core, glutes & hips and legs, each worked at least lightly. Recovery: a rest or easy day, and no recovery cautions. Follow-through: planned items done (alternatives count once); with nothing planned, workouts against your weekly goal. A rule-of-thumb summary, not a fitness or health score.</p>`);
}
const wkLabel = from => `${+from.slice(8)}.${+from.slice(5, 7)}.`;
function trendHtml() {
  const ws = weekStats(8, { log: S.log, agenda: S.agenda, activities: S.activities, today: todayYmd() }), goal = S.prefs.weeklyGoal;
  const top = Math.max(goal, ...ws.map(w => Math.max(w.done, w.planned)), 1), pct = n => (n / top) * 100;
  return `<div class="card"><div class="row between"><b>Last 8 weeks</b>
      <span class="legend small muted"><i class="lg-done"></i>done <i class="lg-plan"></i>planned <i class="lg-goal"></i>goal</span></div>
    <div class="trend" style="--goal:${pct(goal)}%">${ws.map((w, i) => `<button class="tcol" data-act="trend-week" data-id="${i}" aria-label="Week of ${wkLabel(w.from)}: ${w.done} done, ${w.planned} planned">
      <span class="tbars">${w.planned ? `<i class="tplan" style="height:${pct(w.planned)}%"></i>` : ''}<i class="tdone" style="height:${pct(w.done)}%"></i></span>
      <span class="tlab">${wkLabel(w.from)}</span></button>`).join('')}</div></div>`;
}
function trendWeek(i) {
  const w = weekStats(8, { log: S.log, agenda: S.agenda, activities: S.activities, today: todayYmd() })[+i];
  toast(`Week of ${wkLabel(w.from)}: ${w.done} done${w.planned ? ` · ${w.kept} of ${w.planned} planned` : ''}${w.minutes ? ` · ${w.minutes} min` : ''}`);
}
function muscleTimeHtml() {
  const starts = weekStats(8, { today: todayYmd() }).map(w => w.from);
  const rows = muscleWeeks(starts, days => weekLoad({ log: S.log, days, profileOf }).done);
  return `<div class="card"><b>Muscles over time</b>
    <table class="mgrid"><thead><tr><th></th>${starts.map((f, i) => `<th>${i % 2 ? '' : wkLabel(f)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr><th>${r.label}</th>${r.cells.map((c, i) => `<td><i class="mz l${c}" title="${r.label}, week of ${wkLabel(starts[i])}: ${LEVEL_NAME[c]}"></i></td>`).join('')}</tr>`).join('')}</tbody></table>
    <div class="legend small muted"><i class="mz l1"></i>light <i class="mz l2"></i>moderate <i class="mz l3"></i>high</div>
    <p class="tiny muted">Logged workouts only; planned muscles are in the Planner’s week map. Indicative only.</p></div>`;
}
const topSet = x => (x.kg ? `${x.kg} kg × ${x.reps}` : `${x.reps} reps`);
const gain = x => { const d = x.last.kg - x.first.kg, r = x.last.reps - x.first.reps; return x.sessions.length < 2 ? 'first session' : d ? `${d > 0 ? '+' : ''}${+d.toFixed(1)} kg` : r ? `${r > 0 ? '+' : ''}${r} reps` : 'same as first'; };
function spark(x) {
  const v = x.sessions.map(s => s.kg || s.reps);
  if (v.length < 2) return '';
  const lo = Math.min(...v), hi = Math.max(...v), y = n => (hi === lo ? 10 : 18 - ((n - lo) / (hi - lo)) * 16);
  return `<svg class="spark" viewBox="0 0 60 20" aria-hidden="true"><polyline points="${v.map((n, i) => `${((i / (v.length - 1)) * 56 + 2).toFixed(1)},${y(n).toFixed(1)}`).join(' ')}"/></svg>`;
}
function strengthHtml() {
  const list = strengthHistory(S.log);
  return `<h2>Strength</h2>${list.length ? list.map(x => `<button class="card row exrow" data-act="ex-hist" data-id="${h(x.key)}">
      <span class="grow"><span class="name">${h(x.name)}</span><span class="muted small">${topSet(x.last)} · ${gain(x)}</span></span>${spark(x)}</button>`).join('')
    : `<div class="empty">Log a workout in the Tracker to see your progress per exercise.</div>`}`;
}
function exerciseSheet(key) {
  const x = strengthHistory(S.log).find(e => e.key === key);
  if (!x) return;
  modal(`<h3>${h(x.name)}</h3><p class="small muted">Top set per workout (ticked sets only). Best: ${topSet(x.best)}.</p>
    <ul class="ex-hist">${[...x.sessions].reverse().map(s => `<li><span>${fmtDate(s.date)}</span><b>${topSet(s)}${s === x.best ? ' ★' : ''}</b><span class="muted small">${s.sets} set${s.sets > 1 ? 's' : ''}</span></li>`).join('')}</ul>`);
}

function renderProgress() {
  const s = stats(), earned = s.earnedIds.length;
  if (syncRewards(earned)) save();
  const tiers = rewardWindow(earned), past = S.rewards.filter(r => r.at < tiers[0] && (r.text || r.receivedAt));
  const recent = [...S.log].sort((a, b) => (b.date + (b.start || '')).localeCompare(a.date + (a.start || ''))).slice(0, 15);
  const tile = b => {
    const sub = b.level !== undefined ? `<span class="prog">${b.level ? `Level ${b.level} · ` : ''}${b.max ? 'top level' : frac(b.prog[0], b.prog[1], b.unit)}</span>`
      : !b.earned && b.prog ? `<span class="prog">${frac(b.prog[0], b.prog[1], b.unit)}</span>` : '';
    return `<button class="badge-tile ${b.earned ? '' : 'locked'}" data-act="badge" data-id="${b.id}" aria-label="${h(b.name)}${b.earned ? ', earned' : ''}"><span class="ico">${b.ico}</span>${h(b.name)}${sub}</button>`;
  };
  const reward = r => {
    const state = r.receivedAt ? 'received' : earned >= r.at ? 'ready' : 'locked';
    return `<div class="reward ${state}">
      <div class="rw-at">🎁 <b>${r.at}</b><span class="small muted">badges</span></div>
      <input data-reward="${r.at}" value="${h(r.text)}" placeholder="Your reward, e.g. new gym bag" maxlength="80" ${r.receivedAt ? 'disabled' : ''}>
      ${state === 'received' ? `<span class="rw-state small">✓ ${fmtDate(r.receivedAt.slice(0, 10))}</span>`
        : state === 'ready' ? `<button class="btn sm" data-act="reward-claim" data-id="${r.at}">Mark received</button>`
        : `<span class="rw-state small muted">${r.at - earned} more</span>`}
    </div>`;
  };
  $('#view').innerHTML = `
    <div class="card">
      <div class="row between"><b>This week</b><span>${s.thisWeek} / ${s.goal}</span></div>
      <div class="bar"><div style="width:${Math.min(100, (s.thisWeek / s.goal) * 100)}%"></div></div>
      <p class="small muted">${s.thisWeek >= s.goal ? 'Weekly goal reached 🎉' : `${s.goal - s.thisWeek} more to hit your weekly goal`}</p>
    </div>
    <div class="card stat-grid">
      <div class="stat"><b>${s.streak}</b><span class="small muted">week streak · best ${s.longestStreak}</span></div>
      <div class="stat"><b>${s.total}</b><span class="small muted">workouts</span></div>
      <div class="stat"><b>${earned}</b><span class="small muted">badges</span></div>
    </div>
    <div class="card"><div class="row between"><b>Level: ${s.level}</b><span class="small muted">${s.points} points · ${s.hours} h trained</span></div>
      <div class="bar"><div style="width:${s.levelProgress * 100}%"></div></div></div>
    ${balanceHtml()}
    ${trendHtml()}
    ${muscleTimeHtml()}
    ${strengthHtml()}
    <h2>Rewards</h2>
    <div class="card rewards"><p class="small muted">A reward every 5 badges. Mark it received once you have that many; after the third, the next three appear with the same rewards (edit them any time).</p>
      ${tiers.map(at => reward(S.rewards.find(r => r.at === at) || { at, text: '', receivedAt: null })).join('')}</div>
    <h2>Workout types</h2>
    <div class="badges">${s.badges.filter(isTypeBadge).map(tile).join('')}</div>
    <h2>Badges</h2>
    <div class="badges">${s.badges.filter(b => !isTypeBadge(b)).map(tile).join('')}</div>
    ${past.length ? `<h2>Reward history</h2><div class="card rewards">${past.map(r => `<div class="rw-hist"><span>🎁 <b>${r.at}</b> badges</span>
      <span class="grow">${h(r.text || 'No reward set')}</span>${r.receivedAt ? `<span class="small">✓ ${fmtDate(r.receivedAt.slice(0, 10))}</span>`
        : `<button class="btn sm" data-act="reward-claim" data-id="${r.at}">Mark received</button>`}</div>`).join('')}</div>` : ''}
    <h2>Recent workouts</h2>
    ${recent.length ? recent.map(l => `<div class="card row"><div class="grow"><div class="name">${workoutIcon(l)} ${h(l.name)}</div>
      <div class="muted small">${workoutLine(l)}</div></div>
      <button class="btn sm plain" data-act="log-edit" data-id="${l.id}" aria-label="Edit workout">✎</button>
      <button class="btn sm plain" data-act="log-del" data-id="${l.id}" aria-label="Delete workout">✕</button></div>`).join('') : `<div class="empty">Mark planned classes as done to start tracking.</div>`}
    <div class="actions"><button class="btn plain block" data-act="log-manual">＋ Log a workout</button></div>
    <p class="small muted">Points: 10 per workout, +5 with a friend, +15 for a new class or workout, +20 per streak week. Tap a badge to see how to earn it.</p>`;
}

function logWorkout(entry) {
  const e = { id: uid(), ...entry };
  S.log.push(e);
  save();
  return e;
}

// ---------- log form (minimal: type + Save; everything else optional) ----------
let logForm = null;
function openLogForm(existing) {
  logForm = existing
    ? { editId: existing.id, type: existing.type || '', note: existing.typeNote || '', friends: [...(existing.friends || [])], minutes: existing.minutes || null, showTime: !!existing.minutes }
    : { editId: null, type: '', note: '', friends: [], minutes: null, showTime: false };
  const l = existing || {};
  modal(`<h3>${existing ? 'Edit workout' : 'Log a workout'}</h3>
    ${existing?.classId || existing?.exercises ? `<p class="small muted">${h(existing.name)}</p>` : ''}
    ${existing?.exercises?.length ? setsSummaryHtml(existing) : ''}
    <div id="lf-map"></div>
    <div class="typegrid" role="radiogroup" aria-label="Workout type">${WORKOUT_TYPES.map(t => `<button class="typebtn" role="radio" aria-checked="false" data-act="lf-type" data-id="${t.id}"><span>${t.ico}</span>${t.short}</button>`).join('')}</div>
    <div id="lf-other" hidden><input id="lf-note" placeholder="What was it? (optional)" maxlength="60" value="${h(logForm.note)}"></div>
    <div class="lf-row">
      <input id="lf-date" type="date" value="${l.date || todayYmd()}" aria-label="Date">
      <select id="lf-studio" aria-label="Studio"><option value="">No studio</option>${schedule.studios.map(s => `<option value="${h(s.id)}" ${s.id === l.studio ? 'selected' : ''}>${h(s.name)}</option>`).join('')}</select>
      <button class="clock" data-act="lf-time" aria-label="Add duration" aria-expanded="false">⏱</button>
    </div>
    <div id="lf-times" class="segrow" hidden>${[30, 45, 60, 90].map(m => `<button class="seg" data-act="lf-min" data-id="${m}">${m} min</button>`).join('')}<input id="lf-min" type="number" min="1" max="600" inputmode="numeric" placeholder="min" aria-label="Minutes"></div>
    <div class="lf-friends" aria-label="Friends who came">${lfFriendsHtml()}</div>
    <div class="actions"><button class="btn block" data-act="log-save">Save</button></div>`, syncLogForm);
  addFriendTo = fid => { logForm.friends.push(fid); $('.lf-friends').innerHTML = lfFriendsHtml(); syncLogForm(); };
}
const lfFriendsHtml = () => `👥 ${S.friends.map(f => `<button class="chip" data-act="lf-friend" data-id="${f.id}">${h(f.name)}</button>`).join('')}${quickFriendHtml()}`;
function syncLogForm() {
  const f = logForm;
  document.querySelectorAll('.typebtn').forEach(b => { const on = b.dataset.id === f.type; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  $('#lf-other').hidden = f.type !== 'other';
  $('#lf-times').hidden = !f.showTime;
  document.querySelector('.clock')?.setAttribute('aria-expanded', f.showTime);
  document.querySelector('.clock')?.classList.toggle('on', f.showTime || !!f.minutes);
  document.querySelectorAll('[data-act=lf-min]').forEach(b => b.classList.toggle('on', +b.dataset.id === f.minutes));
  const custom = $('#lf-min');
  if (custom && document.activeElement !== custom) custom.value = f.minutes && ![30, 45, 60, 90].includes(f.minutes) ? f.minutes : '';
  document.querySelectorAll('[data-act=lf-friend]').forEach(b => b.classList.toggle('on', f.friends.includes(b.dataset.id)));
  // Muscle map of this workout: its sets, else its class profile, else the chosen type and length.
  const ex = f.editId ? S.log.find(l => l.id === f.editId) : null, date = ex?.date || todayYmd();
  const entry = { ...ex, date, type: f.type || ex?.type, minutes: f.minutes || ex?.minutes };
  const map = $('#lf-map');
  if (map) map.innerHTML = entry.type || entry.classId || entry.exercises?.length ? bodyMap(weekLoad({ log: [entry], days: [date], profileOf }).done, { small: true }) : '';
}
function saveLogForm() {
  const f = logForm;
  if (!f.type) { toast('Pick a workout type'); document.querySelector('.typegrid')?.classList.add('shake'); setTimeout(() => document.querySelector('.typegrid')?.classList.remove('shake'), 400); return; }
  if ($('#qf-name')?.value.trim()) quickAddFriend(); // typed a name but tapped Save, not Add
  const t = typeById(f.type), note = ($('#lf-note')?.value || '').trim();
  const sid = $('#lf-studio').value, date = $('#lf-date').value || todayYmd();
  const fields = { type: f.type, date, studio: sid, studioName: sid ? studioById(sid).name : '', friends: f.friends,
    ...(f.minutes ? { minutes: f.minutes } : {}), ...(f.type === 'other' && note ? { typeNote: note } : {}) };
  if (f.editId) {
    const e = S.log.find(l => l.id === f.editId);
    if (!e.classId) e.name = f.type === 'other' && note ? note : t.label;
    Object.assign(e, fields);
    if (!f.minutes) delete e.minutes; // the user cleared it in this edit
    if (f.type !== 'other') delete e.typeNote;
    save(); closeModal(); render(); toast('Workout updated');
  } else {
    logWorkout({ name: f.type === 'other' && note ? note : t.label, ...fields });
    closeModal(); render();
    const s = stats(); toast(`+ ${t.label} logged · ${s.thisWeek}/${s.goal} this week`);
  }
  checkNewBadges();
}

// One-tap check-in for a planned class: type from the class, minutes from its length, friends from the invite.
function checkIn(ent) {
  ent.status = 'done';
  logClass(ent);
}
// Logs a class snapshot (an agenda entry, or a past class picked on the Classes screen).
function logClass(ent) {
  const c = schedule.classes.find(x => x.id === ent.classId) || { name: ent.name, brand: '', tags: [] };
  const type = classInfo(c)?.type || 'other', minutes = hmMinutes(ent.start, ent.end);
  const e = logWorkout({ date: ent.date, start: ent.start, name: ent.name, studio: ent.studio, studioName: ent.studioName, classId: ent.classId,
    friends: ent.friends || [], type, ...(minutes > 0 ? { minutes } : {}) });
  render();
  toast(`Logged ${ent.name} · ${typeById(type).label}${minutes > 0 ? ` · ${minutes} min` : ''}${ent.friends?.length ? '' : ' · Came with a friend?'}`, [{ label: 'Edit', act: 'log-edit', id: e.id }]);
  checkNewBadges();
}

// ---------- settings & sync ----------
function renderSettings() {
  const plans = schedule.studios.map(st => `<div class="small">${h(st.name)}: ${Object.entries(st.plans || {}).map(([k, p]) => `${PLAN_LABEL[k]} ${p.validFrom ? 'from ' + p.validFrom.split('-').reverse().join('.') : ''}${p.unknownGlyphs ? ' ⚠️' : ''}`).join(', ') || 'no plans'}</div>`).join('');
  const unknownNames = [...new Set(schedule.classes.filter(c => c.name.includes('?')).map(c => c.name))];
  $('#view').innerHTML = `
    <div class="card">
      <b>Schedules</b>
      <p class="small muted">${schedule.studios.length} studios · ${schedule.classes.length} classes${S.lastSync ? ` · last checked ${new Date(S.lastSync).toLocaleString()}` : ''}</p>
      ${plans}
      <div class="actions">
        <button class="btn" data-act="sync">🔄 Check superfit.club for changes</button>
        <label class="btn ghost" style="margin:0;color:var(--accent)">📄 Import plan PDFs<input id="pdf-input" type="file" accept="application/pdf" multiple hidden></label>
      </div>
      <div id="sync-status" class="small" style="margin-top:8px"></div>
    </div>
    ${unknownNames.length ? `<div class="card"><b>Fix unreadable class names</b>
      <p class="small muted">These names contain letters the PDF reader doesn't know yet. Type the correct name and it will be remembered.</p>
      ${unknownNames.map(n => `<label>${h(n)}</label><input data-fix="${h(n)}" placeholder="Correct name">`).join('')}
      <div class="actions"><button class="btn" data-act="save-fixes">Save names</button></div></div>` : ''}
    <div class="card">
      <b>You</b>
      <p class="small muted">Sent in your invite links so friends see who invited them.</p>
      <label>Name</label><input id="set-me-name" value="${h(S.me.name)}" placeholder="Chris" maxlength="40">
      <label>Phone (optional)</label><input id="set-me-phone" type="tel" value="${h(S.me.phone)}" placeholder="0151 2345678">
    </div>
    ${trainingCardHtml()}
    <div class="card">
      <b>Weekly goal</b>
      <select id="goal">${[1, 2, 3, 4, 5, 6, 7].map(n => `<option ${n === S.prefs.weeklyGoal ? 'selected' : ''}>${n}</option>`).join('')}</select>
    </div>
    <div class="card">
      <b>Backup</b>
      <p class="small muted">Everything is stored on this device only. Export a backup to move to a new phone.</p>
      <div class="actions">
        <button class="btn plain" data-act="export">Export backup</button>
        <label class="btn plain" style="margin:0;color:var(--text)">Import backup<input id="backup-input" type="file" accept="application/json" hidden></label>
      </div>
    </div>
    <div class="card">
      <b>Share SF Planner</b>
      <p class="small muted">Send the app link to friends. Their planner and log stay on their own phone.</p>
      <div class="actions"><button class="btn plain" data-act="share-app">📤 Share app link</button></div>
      <p class="small muted" style="user-select:all;margin-top:8px">${h(appUrl().replace(/^https?:\/\/|\/$/g, ''))}</p>
    </div>`;
}

// Training times: preferred time of day, usual free window, per-day exceptions, priority class.
function trainingCardHtml() {
  const tr = S.prefs.train, seg = (v, label) => `<button class="seg ${tr.tod === v ? 'on' : ''}" aria-pressed="${tr.tod === v}" data-act="tr-tod" data-id="${v}">${label}</button>`;
  const dayRow = i => {
    const o = tr.days[i], v = !o ? 'usual' : o.off ? 'off' : o.any ? 'any' : 'custom';
    return `<div class="trday"><span>${DAYS[i - 1]}</span>
      <select data-trday="${i}" aria-label="${DAYS_LONG[i - 1]}">${[['usual', 'Usual'], ['custom', 'Custom'], ['off', 'Unavailable'], ['any', 'Flexible']].map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${v === 'custom' ? `<input type="time" data-trfrom="${i}" value="${o.from}" aria-label="From"><input type="time" data-trto="${i}" value="${o.to}" aria-label="To">` : '<span class="grow"></span>'}</div>`;
  };
  return `<div class="card" id="training">
    <b>Training times</b>
    <p class="small muted">Used to rank suggested classes. Every class stays visible.</p>
    <label>I prefer</label>
    <div class="segrow">${seg('day', 'Daytime')}${seg('evening', 'Evening')}${seg('any', 'No preference')}</div>
    <label>Usually free</label>
    <div class="lf-row"><input id="tr-from" type="time" value="${tr.from}" aria-label="Free from"><span>–</span><input id="tr-to" type="time" value="${tr.to}" aria-label="Free until"></div>
    <details ${Object.keys(tr.days).length ? 'open' : ''}><summary class="small">Different on some days</summary>${[1, 2, 3, 4, 5, 6, 7].map(dayRow).join('')}</details>
    <label>Priority class and its best start times</label>
    <div class="lf-row"><input id="tr-pname" value="${h(tr.priority.name)}" placeholder="BODYPUMP" aria-label="Priority class">
      <input id="tr-ptimes" value="${h(tr.priority.times.join(', '))}" placeholder="10:00, 11:00" aria-label="Best start times, best first"></div>
    <label>Plan suggestions: strength workouts per week</label>
    <select id="tr-intense">${[1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${n === tr.suggest.intense ? 'selected' : ''}>${n}${n === 3 ? ' (default)' : ''}</option>`).join('')}</select>
    <details><summary class="small">Classes it may suggest: ${h(tr.suggest.classes.join(', ') || 'none')}</summary>
      <div class="chips">${suggestableClasses().map(n => `<button class="chip ${tr.suggest.classes.includes(n) ? 'on' : ''}" aria-pressed="${tr.suggest.classes.includes(n)}" data-act="sg-class" data-id="${h(n)}">${h(n)}</button>`).join('')}</div></details>
    <p class="tiny muted">“Suggest plan” in the Planner fills a week from your times, these settings and guideline-based rules (tap “How suggestions work” there).</p>
  </div>`;
}
// Class names at your studios, most frequent first, plus any chosen ones not on the timetable now.
function suggestableClasses() {
  const studios = shownStudios(), n = {};
  for (const c of schedule.classes) if (!studios.length || studios.includes(c.studio)) n[c.name.toUpperCase()] = (n[c.name.toUpperCase()] || 0) + 1;
  return [...new Set([...S.prefs.train.suggest.classes, ...Object.keys(n).sort((a, b) => n[b] - n[a])])];
}
const parseTimes = v => v.split(/[,\s]+/).map(t => (/^\d{1,2}$/.test(t) ? `${t.padStart(2, '0')}:00` : /^\d{1,2}:\d{2}$/.test(t) ? t.padStart(5, '0') : null)).filter(Boolean);

let pdfjsP;
async function getParser() {
  pdfjsP ||= (async () => {
    const [pdfjs, { parseSchedulePdf }, glyphs] = await Promise.all([
      import('./vendor/pdf.min.mjs'), import('./js/pdfparse.js'), fetch('data/glyphs.json').then(r => r.json()),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', location.href).href;
    return data => parseSchedulePdf(pdfjs, data, glyphs.glyphs);
  })();
  return pdfjsP;
}

function applySchedule(next, changes) {
  schedule = next; S.schedule = next; S.lastSync = new Date().toISOString(); save();
  const lines = changes.map(c => {
    if (c.kind === 'error') return `⚠️ ${h(c.studio)}: ${h(c.msg)}`;
    if (c.kind === 'removed') return `➖ ${h(c.studio)} ${PLAN_LABEL[c.plan]}: plan no longer listed`;
    const diff = c.kind === 'new' ? `${c.added.length} classes` : `+${c.added.length} / −${c.removed.length} classes`;
    return `${c.kind === 'new' ? '🆕' : '✏️'} ${h(c.studio)} ${PLAN_LABEL[c.plan]}${c.validFrom ? ` (from ${c.validFrom.split('-').reverse().join('.')})` : ''}: ${diff}${c.unknown ? ' ⚠️ some names unreadable' : ''}`;
  });
  return lines.length ? lines.join('<br>') : 'No changes, you are up to date ✓';
}

// In the Android (Capacitor) build, native HTTP can read superfit.club directly.
const isNative = () => !!window.Capacitor?.isNativePlatform?.();

async function runSync() {
  const status = $('#sync-status');
  try {
    if (!isNative()) throw new TypeError('browser: use the published feed');
    const parsePdf = await getParser();
    const r = await syncSchedule({
      fetchText: async u => { const res = await fetch(u); if (!res.ok) throw new Error(res.status); return res.text(); },
      fetchBytes: async u => { const res = await fetch(u); if (!res.ok) throw new Error(res.status); return new Uint8Array(await res.arrayBuffer()); },
      parsePdf, previous: schedule, nameFixes: S.nameFixes, onProgress: m => (status.textContent = m),
    });
    const msg = applySchedule(r.schedule, r.changes);
    renderSettings(); $('#sync-status').innerHTML = msg;
  } catch (e) {
    if (!(e instanceof TypeError)) { status.innerHTML = `Update failed: ${h(e.message)}`; return; }
    // Browsers can't read superfit.club pages (CORS), so use the schedule feed published
    // next to this app (refreshed daily by the GitHub Action).
    status.textContent = 'Checking the published schedule…';
    try {
      const feed = await fetch('data/schedule.json', { cache: 'no-store' }).then(r => r.json());
      if ((feed.generated || '') <= (schedule.generated || '')) { S.lastSync = new Date().toISOString(); save(); renderSettings(); $('#sync-status').innerHTML = `Up to date ✓ (schedule last changed ${new Date(feed.generated).toLocaleString()}; refreshed daily)`; return; }
      const msg = applySchedule(feed, diffSchedules(schedule, feed));
      renderSettings(); $('#sync-status').innerHTML = `${msg}<br><span class="muted">Source: published schedule from ${new Date(feed.generated).toLocaleString()}</span>`;
    } catch {
      status.innerHTML = `Couldn't check for updates (offline?). You can also download plan PDFs from <a href="https://superfit.club/studios-ubersicht" target="_blank" rel="noopener">superfit.club</a> and use “Import plan PDFs”.`;
    }
  }
}

async function importPdfs(files) {
  const status = $('#sync-status');
  const parsePdf = await getParser();
  let next = { ...schedule, studios: [...schedule.studios], classes: [...schedule.classes], generated: new Date().toISOString() };
  const changes = [];
  for (const f of files) {
    status.textContent = `Reading ${f.name}…`;
    try {
      const parsed = await parsePdf(new Uint8Array(await f.arrayBuffer()));
      const id = parsed.studioName.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
      let st = next.studios.find(s => s.id === id);
      if (!st) { st = { id, name: parsed.studioName[0] + parsed.studioName.slice(1).toLowerCase(), url: `https://superfit.club/studios/${id}`, address: '', plans: {} }; next.studios.push(st); }
      const fresh = toClasses(id, parsed, S.nameFixes);
      const key = c => `${c.day} ${c.start} ${c.name}`;
      const before = next.classes.filter(c => c.studio === id && c.plan === parsed.plan);
      next.classes = next.classes.filter(c => !(c.studio === id && c.plan === parsed.plan)).concat(fresh);
      // A manual import has no site URL, so a later site check will re-read this plan once.
      st.plans = { ...st.plans, [parsed.plan]: { pdf: `file:${f.name}`, validFrom: parsed.validFrom, unknownGlyphs: parsed.unknownGlyphs } };
      changes.push({ studio: st.name, plan: parsed.plan, kind: before.length ? 'updated' : 'new', validFrom: parsed.validFrom,
        added: fresh.filter(c => !before.some(b => key(b) === key(c))), removed: before.filter(b => !fresh.some(c => key(b) === key(c))), unknown: parsed.unknownGlyphs });
    } catch (e) { changes.push({ studio: f.name, kind: 'error', msg: e.message }); }
  }
  const msg = applySchedule(next, changes);
  renderSettings(); $('#sync-status').innerHTML = msg;
}

// ---------- modal ----------
function modal(html, after) {
  $('#modal-body').innerHTML = html + `<div class="actions"><button class="btn plain block" data-act="close">Close</button></div>`;
  const d = $('#modal');
  if (!d.open) d.showModal();
  after?.();
}
const closeModal = () => $('#modal').open && $('#modal').close();
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

// ---------- events ----------
document.querySelector('.tabbar').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (b) { tab = b.dataset.tab; render(); window.scrollTo(0, 0); }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'q') { S.prefs.q = t.value; save(); renderResults(); }
  else if (t.dataset.set) {
    // Typing a weight or reps also fills the later sets of this exercise that aren't ticked yet.
    const [i, j] = t.dataset.set.split('.').map(Number), f = t.dataset.f, sets = trAct().session.sets[i];
    sets[j][f] = t.value;
    sets.forEach((x, k) => { if (k > j && !x.done) { x[f] = t.value; const inp = document.querySelector(`[data-set="${i}.${k}"][data-f="${f}"]`); if (inp) inp.value = t.value; } });
    save();
  }
  else if (t.dataset.trreps) { trAct().items[t.dataset.trreps].reps = t.value.trim(); save(); }
  else if (t.id === 'lf-min' && logForm) { const m = parseInt(t.value, 10); logForm.minutes = m > 0 ? m : null; syncLogForm(); }
  else if (t.dataset.reward) { const r = S.rewards.find(x => x.at === +t.dataset.reward); if (r && !r.receivedAt) { r.text = t.value; save(); } }
});

document.addEventListener('change', e => {
  const t = e.target;
  const tr = S.prefs.train;
  if (t.dataset.trrest) { trAct().items[t.dataset.trrest].rest = +t.value; save(); }
  else if (t.id === 'goal') { S.prefs.weeklyGoal = +t.value; save(); toast('Goal saved'); }
  else if ((t.id === 'tr-from' || t.id === 'tr-to') && t.value) { tr[t.id === 'tr-from' ? 'from' : 'to'] = t.value; save(); toast('Saved'); }
  else if (t.dataset.trday) {
    const d = t.dataset.trday;
    if (t.value === 'usual') delete tr.days[d];
    else tr.days[d] = t.value === 'custom' ? { from: tr.from, to: tr.to } : { [t.value]: true };
    save(); renderSettings(); document.querySelector('#training details').open = true;
  }
  else if ((t.dataset.trfrom || t.dataset.trto) && t.value) { const d = t.dataset.trfrom || t.dataset.trto; tr.days[d][t.dataset.trfrom ? 'from' : 'to'] = t.value; save(); toast('Saved'); }
  else if (t.id === 'tr-intense') { tr.suggest.intense = +t.value; save(); toast('Saved'); }
  else if (t.id === 'tr-pname') { tr.priority.name = t.value.trim().toUpperCase(); save(); toast('Saved'); }
  else if (t.id === 'tr-ptimes') { tr.priority.times = parseTimes(t.value); t.value = tr.priority.times.join(', '); save(); toast('Saved'); }
  else if (t.id === 'past-date') {
    const ok = t.value >= pastMin() && t.value <= todayYmd();
    if (t.value && !ok) toast('Pick a day in the last 14 days');
    pastDate = ok ? t.value : null; renderSearch();
  }
  else if (t.id === 'set-me-name' || t.id === 'set-me-phone') { S.me = { ...S.me, [t.id === 'set-me-name' ? 'name' : 'phone']: t.value.trim(), asked: true }; save(); toast('Saved'); }
  else if (t.id === 'pdf-input') { if (t.files.length) importPdfs([...t.files]); }
  else if (t.id === 'backup-input') importBackup(t.files[0]);
});

const agendaEntry = id => S.agenda.find(a => a.id === id);

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  const p = S.prefs;
  switch (act) {
    case 'close': closeModal(); break;
    case 'studio-all': p.allStudios = true; save(); renderSearch(); break;
    case 'studio-mine': p.allStudios = false; save(); renderSearch(); break;
    case 'studio': {
      // Newly selected studios go to the front of the row; deselected ones drop back into place.
      const cur = myStudios();
      p.studios = cur.includes(id) ? cur.filter(x => x !== id) : [id, ...cur];
      p.allStudios = !p.studios.length;
      save(); renderSearch(); break;
    }
    case 'toggle-day': p.days = toggle(p.days, Number(id)); save(); renderSearch(); break;
    case 'toggle-tod': p.tods = toggle(p.tods, id); save(); renderSearch(); break;
    case 'toggle-plan': p.plans = toggle(p.plans, id); save(); renderSearch(); break;
    case 'expand-day': {
      const closing = expandedDays.has(id);
      closing ? expandedDays.delete(id) : expandedDays.add(id);
      renderResults();
      if (closing) document.querySelector(`.daycard[data-day="${id}"]`)?.scrollIntoView({ block: 'nearest' });
      break;
    }
    case 'goto': e.preventDefault(); closeModal(); tab = id; render(); window.scrollTo(0, 0); break;
    case 'quick-plan': {
      closeModal();
      const ent = addToAgenda(id, el.dataset.date);
      render();
      toast(`Planned ${ent.name} · ${fmtDate(ent.date)} ${ent.start}`, [{ label: 'Undo', act: 'undo-plan', id: ent.id }, { label: 'Invite', act: 'invite', id: ent.id }]);
      break;
    }
    case 'undo-plan': S.agenda = S.agenda.filter(a => a.id !== id); save(); render(); toast('Removed from planner'); break;
    case 'open-class': openClass(id, el.dataset.date); break;
    case 'past-clear': pastDate = null; renderSearch(); break;
    case 'log-class': {
      // A class still planned for that date is checked in (keeps its friends); otherwise log a snapshot.
      const c = schedule.classes.find(x => x.id === id), date = el.dataset.date;
      const ent = S.agenda.find(a => a.classId === id && a.date === date && a.status === 'planned');
      closeModal();
      if (ent) checkIn(ent);
      else logClass({ date, start: c.start, end: c.end, name: fullName(c), studio: c.studio, studioName: studioById(c.studio).name, classId: id });
      break;
    }
    case 'goto-settings': tab = 'settings'; render(); break;
    case 'add-agenda': { const d = $('#class-date')?.value; if (!d) return toast('No upcoming date'); addToAgenda(id, d); closeModal(); if (tab === 'search') renderSearch(); break; }
    case 'add-invite': { const d = $('#class-date')?.value; if (!d) return toast('No upcoming date'); const ent = addToAgenda(id, d); inviteSheet(ent); break; }
    case 'invite': inviteSheet(agendaEntry(id)); break;
    case 'me-save': S.me = { ...S.me, name: $('#me-name').value.trim(), phone: $('#me-phone').value.trim(), asked: true }; save(); inviteSheet(agendaEntry(id)); break;
    case 'join-add': acceptJoin(pendingJoin); break;
    case 'join-copy': await navigator.clipboard?.writeText(`${location.origin}${location.pathname}#join=${b64u(JSON.stringify(pendingJoin))}`); toast('Invite copied. Now open SF Planner from your Home Screen.'); break;
    case 'join-paste': {
      let j = null;
      try { j = readJoin(await navigator.clipboard.readText()); } catch { /* no clipboard access */ }
      if (j) joinSheet(j);
      else modal(`<h3>Paste invite</h3><input id="join-text" placeholder="Paste the invite link"><div class="actions"><button class="btn block" data-act="join-read">Continue</button></div>`);
      break;
    }
    case 'join-read': { const j = readJoin($('#join-text').value); if (j) joinSheet(j); else toast('That isn’t an SF Planner invite link'); break; }
    case 'cal': calendarSheet(agendaEntry(id)); break;
    case 'ics': downloadIcs(agendaEntry(id)); break;
    case 'mark-invited': { const ent = agendaEntry(id); if (!ent.friends.includes(el.dataset.friend)) { ent.friends.push(el.dataset.friend); save(); } break; }
    case 'share': {
      const ent = agendaEntry(id), text = inviteText(ent);
      if (navigator.share) { try { await navigator.share({ title: ent.name, text }); } catch { /* cancelled */ } }
      else { await navigator.clipboard?.writeText(text); toast('Invite copied to clipboard'); }
      break;
    }
    case 'share-app': {
      const url = appUrl();
      if (navigator.share) { try { await navigator.share({ title: 'SF Planner', text: 'Plan Superfit classes with me:', url }); } catch { /* cancelled */ } }
      else { try { await navigator.clipboard.writeText(url); toast('App link copied'); } catch { toast(url); } }
      break;
    }
    case 'remove': removePlan(planEntry(id)); break;
    case 'done': closeModal(); completeItem(planEntry(id)); break;
    case 'missed': setStatus(planEntry(id), 'missed'); break;
    case 'cancel': setStatus(planEntry(id), 'cancelled'); break;
    case 'restore': setStatus(planEntry(id), 'planned'); break;
    case 'act-done': logActivity(planEntry(id), el.dataset.type); break;
    case 'readiness': readinessSheet(); break;
    case 'rd': rdForm[el.dataset.k] = id; el.parentElement.querySelectorAll('.seg').forEach(b => { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', b === el); }); break;
    case 'rd-note': el.remove(); $('#rd-note').hidden = false; $('#rd-note').focus(); break;
    case 'rd-save': {
      const note = $('#rd-note').value.trim();
      S.readiness[todayYmd()] = { energy: rdForm.energy, soreness: rdForm.soreness, ...(note ? { note } : {}), at: new Date().toISOString() };
      save(); closeModal(); render(); toast('Thanks, today’s advice uses this'); break;
    }
    case 'rd-skip': closeModal(); render(); break;
    case 'replan-accept': applyReplan(); break;
    case 'warn': {
      const d = el.dataset.date, list = weekIssues(weekDays(d)).filter(i => i.date === d && i.rule !== 'strength');
      modal(`<h3>${fmtDate(d)}: recovery</h3>${list.map(i => `<p class="small advice ${i.level}"><b>${h(i.text)}</b><br>${h(i.why)}</p>`).join('')}
        <p class="tiny muted">Rules of thumb, not medical advice. Nothing is blocked; it’s your call.</p>`);
      break;
    }
    case 'map-mode': mapMode = id; renderAgenda(); break;
    case 'new-workout': newWorkout(); break;
    case 'tr-open': openTracker(id); break;
    case 'tr-back': tracker = null; clearInterval(trTimer); renderAgenda(); window.scrollTo(0, 0); break;
    case 'tr-up': case 'tr-down': { const it = trAct().items, i = +id, j = act === 'tr-up' ? i - 1 : i + 1; [it[i], it[j]] = [it[j], it[i]]; save(); renderTracker(); break; }
    case 'tr-del': trAct().items.splice(+id, 1); save(); renderTracker(); break;
    case 'tr-sets': { const it = trAct().items[+id]; it.sets = Math.min(10, Math.max(1, it.sets + +el.dataset.d)); save(); renderTracker(); break; }
    case 'tr-pick': pickerSheet(); break;
    case 'pk-eq': tracker.picker.eq = id; pickerSheet(); break;
    case 'pk-add': { const x = allExercises().find(e => e.id === id); trAct().items.push(toItem(x)); save(); renderTracker(); pickerSheet(); toast(`Added ${x.name}`); break; }
    case 'cx-new': cxForm = null; customSheet(); break;
    case 'cx-m': { keepCx(); const k = el.dataset.k; cxForm[k] = toggle(cxForm[k], id); customSheet(); break; }
    case 'cx-imp': keepCx(); cxForm.impact = +id; customSheet(); break;
    case 'cx-save': {
      keepCx(); const f = cxForm;
      if (!f.name?.trim()) return toast('Give it a name');
      if (!f.primary.length) return toast('Pick at least one main muscle');
      const x = { id: 'c' + uid(), name: f.name.trim(), equipment: f.equipment, primary: f.primary, secondary: f.secondary.filter(m => !f.primary.includes(m)), sets: 3, reps: '8–12', rest: 90, impact: f.impact, custom: true };
      S.customExercises.push(x); trAct().items.push(toItem(x)); save(); cxForm = null; closeModal(); renderTracker(); toast(`Added ${x.name}`); break;
    }
    case 'tr-templates': templatesSheet(); break;
    case 'tpl-use': {
      const t = S.templates.find(x => x.id === id), a = trAct();
      a.items = t.exercises.map(toItem); if (a.name === 'Strength workout') a.name = t.name;
      save(); closeModal(); renderTracker(); toast(`Loaded ${t.name}`); break;
    }
    case 'tpl-rename': { const t = S.templates.find(x => x.id === id), n = prompt('Template name', t.name)?.trim(); if (n) { t.name = n; save(); templatesSheet(); } break; }
    case 'tpl-copy': { const t = S.templates.find(x => x.id === id); S.templates.push({ id: uid(), name: `${t.name} (copy)`, exercises: t.exercises.map(toItem) }); save(); templatesSheet(); break; }
    case 'tpl-del': { const t = S.templates.find(x => x.id === id); if (confirm(`Delete template “${t.name}”? Logged workouts are not affected.`)) { S.templates = S.templates.filter(x => x.id !== id); save(); templatesSheet(); } break; }
    case 'tr-save-tpl': {
      const a = trAct(), n = prompt('Template name', a.name === 'Strength workout' ? '' : a.name)?.trim();
      if (!n) break;
      const same = S.templates.find(t => t.name.toLowerCase() === n.toLowerCase());
      if (same && !confirm(`Replace template “${same.name}”?`)) break;
      if (same) same.exercises = a.items.map(toItem); else S.templates.push({ id: uid(), name: n, exercises: a.items.map(toItem) });
      if (a.name === 'Strength workout') a.name = n;
      save(); renderTracker(); toast(same ? `Template “${n}” updated` : `Saved template “${n}”`); break;
    }
    case 'tr-start': startWorkout(trAct()); break;
    case 'set-done': {
      const [i, j] = id.split('.'), a = trAct(), st = a.session.sets[i][j];
      st.done = !st.done; save();
      if (st.done) restUntil = Date.now() + (a.items[i].rest || 0) * 1000;
      el.setAttribute('aria-pressed', st.done); el.closest('.setrow').classList.toggle('done', st.done); break;
    }
    case 'set-add': { const ss = trAct().session.sets[+id], last = ss.at(-1); ss.push({ kg: last?.kg ?? '', reps: last?.reps ?? '', done: false }); save(); renderTracker(); break; }
    case 'set-del': trAct().session.sets[+id].pop(); save(); renderTracker(); break;
    case 'rest-skip': restUntil = 0; $('#tr-rest').hidden = true; break;
    case 'tr-finish': {
      const a = trAct(), done = a.session.sets.flat().filter(s => s.done).length;
      if (!done && !confirm('No sets ticked yet. Finish anyway?')) break;
      finishSheet(a); break;
    }
    case 'tr-save': saveWorkout(trAct()); break;
    case 'tr-discard': { const a = trAct(); if (confirm('Discard the sets logged in this workout? The planned workout stays.')) { delete a.session; save(); renderTracker(); } break; }
    case 'sg-class': {
      const sg = S.prefs.train.suggest;
      sg.classes = sg.classes.includes(id) ? sg.classes.filter(x => x !== id) : [...sg.classes, id];
      save(); renderSettings(); document.querySelector('#training details:last-of-type').open = true; break;
    }
    case 'suggest': runSuggest(); break;
    case 'sugg-save': saveSuggestion(); break;
    case 'sugg-clear': suggestion = null; renderAgenda(); toast('Suggestions cleared'); break;
    case 'sugg-info': suggestInfoSheet(); break;
    case 'week': { const d = parseYmd(weekDays(plannerWeek || todayYmd())[0]); d.setDate(d.getDate() + +id); plannerWeek = id === '0' ? null : ymd(d); suggestion = null; renderAgenda(); break; }
    case 'plan-open': planSheet(planEntry(id)); break;
    case 'plan-add': showAllClasses = false; addSheet(el.dataset.date); break;
    case 'add-kind': { // a typed name is kept; a default name follows the type
      showAllClasses = false;
      const typed = $('#af-name')?.value.trim(), own = typed && !isDefaultName(typed);
      addSheet(addFor.date, id, addFor.editId, own ? typed : id === 'class' ? null : pickName(id), true);
      break;
    }
    case 'all-classes': showAllClasses = true; addSheet(addFor.date, 'class'); break;
    case 'act-edit': { const a = planEntry(id); addSheet(a.date, pickOf(a), a.id); break; }
    case 'act-save': saveActivity(); break;
    case 'alt-pick': { const a = agendaEntry(id); if (a) { pickAlt(a); closeModal(); render(); toast(`Chosen: ${fmtDate(a.date)} ${a.start}`); } break; }
    case 'alt-add': case 'plan-move': {
      const ent = agendaEntry(id), c = schedule.classes.find(x => x.id === el.dataset.class), date = el.dataset.date;
      if (act === 'plan-move') { Object.assign(ent, { ...classEntry(c, date), id: ent.id, friends: ent.friends, status: ent.status, ...(ent.alt ? { alt: ent.alt } : {}) }); toast(`Moved to ${fmtDate(date)} ${c.start}`); }
      else { ent.alt = ent.alt || ent.id; S.agenda.push(classEntry(c, date, { status: 'alt', alt: ent.alt })); toast(`Alternative added: ${fmtDate(date)} ${c.start}`); }
      save(); render(); planSheet(ent); break;
    }
    case 'tr-tod': {
      const tr = p.train, was = TOD_WINDOWS[tr.tod];
      if (was && tr.from === was[0] && tr.to === was[1]) [tr.from, tr.to] = TOD_WINDOWS[id]; // still the old preset: follow the new one
      tr.tod = id; save(); renderSettings(); break;
    }
    case 'log-manual': openLogForm(); break;
    case 'log-edit': { const e = S.log.find(l => l.id === id); if (e) { $('#toast').hidden = true; openLogForm(e); } break; }
    case 'lf-type': logForm.type = id; syncLogForm(); if (id === 'other') $('#lf-note')?.focus(); break;
    case 'lf-time': logForm.showTime = !logForm.showTime; syncLogForm(); break;
    case 'lf-min': logForm.minutes = logForm.minutes === +id ? null : +id; syncLogForm(); break;
    case 'qf-open': { const q = $('#qf'), inp = $('#qf-name'); q.hidden = false; el.hidden = true; inp.onkeydown = ev => ev.key === 'Enter' && quickAddFriend(); inp.focus(); break; }
    case 'qf-add': quickAddFriend(); break;
    case 'lf-friend': logForm.friends = toggle(logForm.friends, id); syncLogForm(); break;
    case 'log-save': saveLogForm(); break;
    case 'balance': balanceSheet(); break;
    case 'trend-week': trendWeek(id); break;
    case 'ex-hist': exerciseSheet(id); break;
    case 'badge': {
      const v = stats().badges.find(b => b.id === id);
      if (v?.earned) celebrate(v.ico, v.level ? `${v.name} · level ${v.level}` : v.name, 'Badge earned ✓', { onDone: () => badgeSheet(id) });
      else badgeSheet(id);
      break;
    }
    case 'reward-claim': {
      const r = S.rewards.find(x => x.at === +id), earned = stats().earnedIds.length;
      if (!r || earned < r.at) return toast(`You need ${r.at} badges for this reward`);
      const input = document.querySelector(`[data-reward="${r.at}"]`);
      if (input) r.text = input.value.trim();
      r.receivedAt = new Date().toISOString(); save(); renderProgress();
      celebrate('🎁', 'Reward unlocked!', r.text || `${r.at} badges reached`, { big: true });
      break;
    }
    case 'log-del': S.log = S.log.filter(l => l.id !== id); save(); render(); break;
    case 'show-all-done': showAllDone = true; renderAgenda(); break;
    case 'friend-add': {
      const name = $('#fr-name').value.trim(); if (!name) return toast('Enter a name');
      S.friends.push({ id: uid(), name, phone: $('#fr-phone').value.trim(), email: $('#fr-email').value.trim() }); save(); renderFriends(); break;
    }
    case 'friend-edit': friendSheet(S.friends.find(f => f.id === id)); break;
    case 'friend-save': {
      const name = $('#fe-name').value.trim(); if (!name) return toast('Enter a name');
      Object.assign(S.friends.find(f => f.id === id), { name, phone: $('#fe-phone').value.trim(), email: $('#fe-email').value.trim() });
      save(); closeModal(); renderFriends(); toast('Friend updated'); break;
    }
    case 'friend-del': S.friends = S.friends.filter(f => f.id !== id); save(); renderFriends(); break;
    case 'sync': runSync(); break;
    case 'save-fixes': {
      document.querySelectorAll('[data-fix]').forEach(i => { if (i.value.trim()) S.nameFixes[i.dataset.fix] = i.value.trim().toUpperCase(); });
      for (const c of schedule.classes) if (S.nameFixes[c.name]) c.name = S.nameFixes[c.name];
      S.schedule = schedule; save(); renderSettings(); toast('Names saved'); break;
    }
    case 'export': {
      const { schedule: _, ...rest } = S;
      const blob = new Blob([JSON.stringify(rest, null, 1)], { type: 'application/json' });
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `superfit-planner-backup-${todayYmd()}.json` });
      document.body.append(a); a.click(); a.remove(); break;
    }
  }
});

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.agenda) || !Array.isArray(data.friends)) throw new Error('Not a Superfit Planner backup');
    // Backups from any app version are upgraded the same way as stored data.
    S = store.migrate({ ...S, ...data }).state; save(); toast('Backup restored'); render();
  } catch (e) { toast(e.message); }
}

// ---------- boot ----------
await loadData();
render();
openJoinFromHash();
addEventListener('hashchange', openJoinFromHash);
checkNewBadges(); // first run after an upgrade records already-earned badges without pop-ups
setTimeout(maybeAskReadiness, 600); // once a day; also when the app comes back on a new day
document.addEventListener('visibilitychange', () => { if (!document.hidden) { maybeAskReadiness(); if (tab === 'search') render(); } });
if (loaded.corrupt) toast('Saved data could not be read; a copy was kept. Restore a backup in Settings.');
else if (loaded.newer) toast('This data is from a newer app version. Reload to update the app.');
// Ask the browser not to evict our local data (matters most on iPhone).
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
