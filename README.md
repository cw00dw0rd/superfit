# SF Planner (Superfit class planner)

A local-only app to search Superfit classes across studios, plan an agenda, invite friends and
track workouts. There's no backend: all data lives on the device.

## Features

- **Dashboard (Classes tab)**: a snapshot (next planned class, week streak and best, weekly goal, next badge, "Did you go?" check-ins), quick actions (log a workout; one-tap plan of your usual class, else the next BODYPUMP, with Undo), and a grid of day cards for the next 7 days.
- **Class search**: text search, studio chips ("My studios" from your picks or history, or all), multi-select day, time-of-day and Kurs/Team buttons. Each day card shows 6 classes with "+N more"; Today hides finished classes.
- **Class details**: what the class is (Les Mills programs and common class types), intensity, what to bring, and a Google Maps route.
- **Planner** (was Agenda): a Mon–Sun week with ‹ › navigation. Add a class from the real timetable (ranked by your training times), or a strength, cardio, mobility or rest activity. Planned items can be skipped, cancelled, moved to another session or given alternative sessions (only the chosen one counts). Pending items ask "Did you go?"; all workouts are listed below, newest first.
- **Tracker** (inside the Planner): open a Strength item, or "Start a workout now". Set it up from the exercise library (43 exercises, search and equipment filter) or your own exercises, reorder, set sets/reps/rest, save and reuse templates. Then log kg × reps per set with a rest timer; progress is saved as you go. Finishing logs one workout with a snapshot of its sets, so later template edits never change history.
- **Body map**: front/back muscle heatmap for the week (whole week or done so far), for each planned item and for the workout you're setting up. Muscle data lives in `www/data/exercises.json` and `classinfo.json` (`muscles`); the calculation is `www/js/muscles.js`, tested by `tools/test-muscles.mjs`. Indicative only.
- **Recovery** (rules of thumb, never blocking): flags a muscle worked again within 48 h of a hard session (24 h after a moderate one), three hard days in a row, six days without an easy day, and fewer than 2 or more than 5 strength sessions a week. Workouts you already logged count; the log is only read. Home shows a recovery line with this week's mini map; the Planner marks days with a caution and lists advice in each item's sheet; suggestions favour muscles you haven't trained this week. Logic: `www/js/training.js`, tested by `tools/test-training.mjs`.
- **Daily check** (optional): once a day the app asks for energy and soreness (Skip is fine; change it from Home). Very sore or low energy tones the advice down.
- **Re-plan after a skip**: skipping a workout in the current week shows the original and a proposed rest of the week side by side: the skipped item somewhere that fits (preferring your alternative), at most one other planned item moved, or "skip it this week" when nothing fits. Nothing changes until you tap Accept.
- **Progress**: a weekly balance score (0–100, this week counts what's still planned) made of five capped parts you can tap to see: strength sessions (2–4 score full), classes, muscle spread over 7 groups, recovery (a rest or easy day, no cautions) and follow-through on your plans. It's a rule-of-thumb summary, not a fitness or health score. Also: done vs planned for the last 8 weeks, a muscles × weeks grid, and per-exercise strength progression from Tracker workouts. Badges such as Consistency, Strength builder, Personal best, Balanced week, Recovery champion and BODYPUMP regular come from logged workouts only and never reward skipping rest. Logic: `www/js/progress.js`, tested by `tools/test-progress.mjs`; nothing new is stored.
- **Suggest plan** (Planner): fills the open days of the week you're looking at, using that week and the one before. Nothing is stored until you tap Save all (or Clear all). Hard-coded rules from published guidelines: each muscle group (push, pull, legs) trained at least twice a week (ACSM 2026, WHO 2020, Schoenfeld 2016); 48 h before the same muscles work hard again; about 150 cardio minutes a week, with vigorous counted double (WHO 2020, Willis 2012); cardio on non-strength days; at least one full rest day. Free days stay rest days unless your daily check-ins look good or your last two weeks were well rested, which allows one light extra. Settings → Training times sets the strength sessions per week (default 3) and which classes it may suggest (default BODYPUMP, YOGA, ZUMBA). Own workouts use a matching template when you have one. Logic: `www/js/suggest.js`, tested by `tools/test-suggest.mjs`.
- **Rewards**: a reward every 5 badges, three at a time; once you reach the third, the next three appear with the same reward texts. Earlier rewards are listed under Reward history.
- **Training times** (Settings): daytime / evening / no preference, your usual free window, per-day exceptions and a priority class with its best start times (default BODYPUMP at 10, 11, 12, 13). They rank suggestions only; every class stays visible. Ranking lives in `www/js/plan.js` and is tested by `tools/test-plan.mjs`.
- **Invites**: per-friend WhatsApp, SMS or email, plus the system share sheet. Calendar invites go through
  a Google Calendar link with your friends' emails pre-filled as guests (saving it sends real invites), or an `.ics` file.
- **Friends**: added by hand (Friends tab) or by name while logging or inviting; editable.
- **Workout tracking and gamification**: log a workout in two taps (type: Upper, Lower, Full body, Cardio, Yoga, Other; optional date, studio, friends, duration behind ⏱), or check in to a planned class in one tap (type, duration and friends filled in, with Edit). Weekly goal, week streak (current and best), points, levels.
- **Badges and rewards**: badges pop with an animation when earned and replay when tapped; every badge shows how to earn it. Workout-type tiles level up every 5 workouts; variety badges (Mixed week, All-rounder month); workout-length badges (First hour, Hour club levels every 5 hour-long workouts of 50+ min, Hour habit, Time trained levels every 10 h, Long haul, Big week, Quick hit). Set your own rewards for 2, 5 and 10 badges and mark them received once earned.
- **Schedule updates**: "Check superfit.club for changes" crawls the studio overview, finds each studio's plan PDFs,
  and re-parses only those whose URL changed (Webflow gives re-uploads a new URL). It then shows what was added or removed.
  "Import plan PDFs" parses PDFs you've downloaded yourself.
- **Backup**: export and import all local data as JSON.

## How the PDF reading works

In the Superfit plan PDFs, the times and weekday headers are real text, but the **class names are vector outlines**,
not text. `www/js/pdfparse.js` gets the drawing operations through pdf.js and finds each tile by its time text. It then
groups the glyph outlines above that text into rows (bottom row = class name, next row = brand) and matches every glyph
against the prototypes in `www/data/glyphs.json`. In effect it's a tiny OCR that runs entirely on the device.

It was trained on the Mitte plans from 01.10.2026 (99/99 classes correct) and now reads all 12 studios' plans (960 classes) with no unknown glyphs. Trained on the Kursplan alone, it also read the unseen
Teamtraining names. If a future plan uses a letter it has never seen, that name shows a `?`. You can fix it under
Settings (the fix is remembered), or retrain:

```sh
# add the PDF's contents to a labels file (see tools/labels-mitte-2026-10.json), then:
npm run glyphs:train -- tools/labels-<x>.json path/to/new.pdf
npm run glyphs:verify -- tools/labels-<x>.json path/to/new.pdf
```

## Running it

| Target | How |
| --- | --- |
| **Try locally** | `npm run serve`, then open http://localhost:8000 |
| **Web (Android + iPhone)** | Push to GitHub and enable Pages (Settings → Pages → Source: GitHub Actions). The *Publish web app* workflow deploys `www/`. Open the URL, then **Android (Chrome):** ⋮ → *Install app* / *Add to Home screen*. **iPhone (Safari):** Share → *Add to Home Screen*. |
| **Android app (APK, optional)** | Run the *Build Android APK* workflow manually (Actions tab). It uploads `app-debug.apk` as an artifact. Locally: `npm run android:sync && cd android && ./gradlew assembleDebug` (needs the Android SDK). |

### How "Check for updates" works

1. It tries to crawl superfit.club directly: read the studio overview and studio pages, and re-parse only PDFs whose URL changed.
   This works in the Android APK, where Capacitor's native HTTP is not subject to browser CORS rules.
2. Browsers can't read superfit.club pages (the site sends no CORS header), so the web/iPhone app falls back to the
   **schedule feed**: `data/schedule.json` published next to the app. The *Publish web app* workflow re-crawls superfit.club
   **every day** (04:17 UTC), commits the schedule if anything changed and redeploys. The app shows what was added or removed.
3. Manual fallback: "Import plan PDFs" parses PDFs you've downloaded.

The plan PDFs themselves live on Webflow's CDN, which *does* allow cross-origin reads. Only discovering new PDF links needs the crawl.

## Your data is safe across updates

Everything you record (planner, friends, workouts, settings) stays on your phone and survives app updates:

- Stored data carries a schema version; `www/js/store.js` upgrades older data step by step and never drops fields.
- Before an upgrade, the original is copied to a backup key on the device; unreadable data is set aside, never overwritten.
- `npm test` (`tools/test-storage.mjs`) upgrades saved data from every released version (`tools/fixtures/`) and fails if anything is lost. CI runs it on every push and before every deploy.
- Rules for contributors are in [`CLAUDE.md`](CLAUDE.md#data-compatibility-mandatory).

Keep the same address (https://cw00dw0rd.github.io/superfit/): browsers tie saved data to the site address. Settings → Export backup lets you move data to a new phone or browser.

## Seeding/refreshing the bundled schedule

```sh
npm run schedule:sync                                 # crawl superfit.club (behind a proxy: NODE_USE_ENV_PROXY=1)
npm run schedule:pdf -- mitte KP_MI.pdf TT_MI.pdf     # or add one studio from local PDFs
npm run test:sync -- KP.pdf TT.pdf                    # offline test of crawler + change detection
npm test                                              # storage compatibility tests (also in CI)
```

## Layout

```
www/                 the app (static: HTML/CSS/JS, no build step)
  app.js             UI, state, invites, calendar, gamification
  js/pdfparse.js     plan-PDF parser (shared by app and Node tools)
  js/sync.js         superfit.club crawler + change detection (shared)
  data/              schedule.json, classinfo.json (class descriptions), glyphs.json
  vendor/            pdf.js 4.10.38 (loaded only when parsing)
tools/               Node CLIs: build schedule, train/verify glyphs, sync test
capacitor.config.json  Android wrapper config
```

## Ideas for later

- Native share of `.ics` files and native contact picker on Android (Capacitor plugins).
- Recurring agenda entries ("every Tuesday BODYPUMP").
- Reminders via local notifications (`@capacitor/local-notifications`).
- More class descriptions in `www/data/classinfo.json` (keyword-matched, first match wins).
