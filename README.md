# Heli Tach — R44 / R22 Beta II backup tachometer from microphone sound

Experimental backup tach for the R44 and R22 Beta II: three gauges
(engine, main rotor, tail rotor RPM) derived entirely from the sound
the phone microphone hears. Pick the aircraft with the big
**R44 | R22 Beta II** selector before START — the title always names
the selected aircraft, and the selector locks while running (STOP to
switch). Wrong selection = wrong numbers (reading an R22 signal with
the R44 profile gives a grey low-confidence nonsense value, and vice
versa — verified synthetically).

**Not a substitute for the installed tachometer.** First real-flight
validation, 2026-12-28: in the R44 at governed RPM it read **101.78%**
while the installed tach showed **102%** (needle resolution) — see
`FLIGHT-DATA-2026-12-28.md`. Estimator v2, tuned from that spectrum,
reads 101.80% on the same data with higher confidence (0.64 vs 0.53).

## What was built

- `web/index.html` — single self-contained web page. No build, no install.
  **Proven runnable surface: the in-chat Muse widget** — that is where it
  got microphone access and produced the first flight spectrum. A
  file-storage link to the HTML is NOT runnable: Safari downloads it
  instead of rendering. Served over real HTTPS it should also run in
  Safari, but that path is untested.
- `app/` — Expo (SDK 58) iOS app for **TestFlight**, same estimator and
  same knee-glanceable UI. Bundle ID `com.thekeirs.helitach`.
- `app/src/estimator.ts` — the estimator, pure TypeScript, unit-tested.
  The web page mirrors this logic in plain JS (marked ESTIMATOR-BEGIN/END).
- `app/test/estimator.test.ts` — synthetic-signal tests (see below).
- `SPEC.md` — original prep notes and constants.

Both UIs are designed for a phone resting on a knee in bright cabin light:
black background, very large numerals, high contrast, screen stays awake,
fully passive after START — no tap targets needed in flight.

**Placement:** screen up, iPhone bottom-edge microphone unobstructed and
not pressed into clothing or leg, phone secured so it cannot slide toward
the cyclic. Start it on the ground before engine start if you want the
spool-up in the log.

## How the estimator works (plain language)

With the clutch engaged, engine, main rotor, and tail rotor are gear-locked
at fixed ratios. So there is only **one** unknown: percent RPM. The app
fits that single number to the microphone spectrum:

1. Take a ~2-second window of sound, FFT it (32768 points).
2. Subtract a local median noise floor (in log-frequency bands), so
   broadband cabin noise mostly cancels and tonal peaks stand out.
3. For each candidate percent from 55% to 115%, score how well the
   harmonic combs of all four sound sources line up with spectrum peaks,
   jointly:
   - main-rotor blade-pass, 13.33 Hz at 100% (2 blades × 400 rpm)
   - engine rotation, 44.42 Hz (2665 rpm)
   - tail-rotor blade-pass, 79.3 Hz (2 blades × 2379 rpm)
   - engine firing, 133.25 Hz (IO-540, 6-cyl, 3 firings/rev)
   Harmonics are weighted down as frequency rises, so the fit does not
   depend on high harmonics — on a knee, clothing and body shadowing damp
   those first, and the low/mid harmonics carry the estimate.
4. Refine the winner to ~0.01%, compute a confidence from peak prominence
   plus margin over the best far-away alternative, and derive all three
   gauges from the one fitted percent:
   engine = 2665 × %, main = 400 × %, tail = 2379 × % (at 100%).

Caveats built into that design: during start/clutch engagement and
autorotation the engine and rotor decouple, so a single-percent fit is not
valid then. The confidence label (LOCKED / WEAK / LOW CONFIDENCE) is part
of the instrument; a grey reading is the app saying "don't trust me right
now."

### v3: split engine/rotor fit (autorotation)

Estimator v3 (2026-12-28) additionally fits rotor % and engine %
separately — rotor from the main + tail blade-pass combs, engine from the
rotation + firing combs — and decides married-vs-split from the data:

- Candidate peaks are taken from each subsystem's score curve (several,
  not just the winner: each curve contains alias peaks where its combs
  land on the other system's peaks, e.g. an engine fit at
  0.595 × rotor% puts the firing comb exactly on the tail comb).
- Candidate pairs are scored jointly with "explaining away": a harmonic
  that coincides with a harmonic of the other system is discounted
  (weighted by relative harmonic weight), so an alias fit that merely
  re-explains the other system's peaks gains ~nothing. Subsystem scores
  are log-compressed; hard clipping saturates on clean spectra and lets
  aliases win.
- Split is declared only when the fits diverge by >3 points AND the
  joint score beats the married point by a material margin AND each
  subsystem explains something real. Otherwise the married fit is
  reported, unchanged from v2.
- The big number is always **rotor %**. When split, a yellow
  `SPLIT · E …% · R …%` banner shows both, the engine gauge turns
  yellow, and log entries gain `rotorPercent` / `enginePercent` /
  `split` fields (CSV header updated; old fields kept).

**Status: synthetic-validated only.** Synthetic autorotations
(rotor 102/engine 70, 95/65, 108/75, plus knee-damped and quiet-engine
variants) recover rotor within ~0.03 points and engine within ~0.01 —
but synthetic combs are far cleaner than a real cabin in autorotation,
where the idling engine is quieter, rotor/airflow noise is different,
and RPM is moving during entry/flare. Real autorotation data (log +
spectrum snapshots mid-auto) is still needed before trusting the split
reading. Known degenerate case: rotor 100% / engine 60% puts the firing
comb almost exactly on the tail comb; the split may not be declared
there, though rotor still reads correctly.

### Constants and their provenance

- Main 400 rpm and engine 2665 rpm at 100%: from POH limits
  (101% = 404 main, 102% = 408 main / 2718 engine). Solid.
- **Tail 2379 rpm at 100%: derived** (614 fps tip speed at 102% over a
  4 ft 10 in rotor ⇒ 2427 at 102%; driveline × 31/27 tail gearbox
  agrees), and now corroborated by the 2026-12-28 spectrum: tail-comb
  peaks independently gave 101.6–101.9% against the engine comb's
  101.8%. Still worth verifying against the N129ES POH/maintenance
  manual when convenient.

### R22 Beta II profile (added 2026-12-31, synthetic-validated only)

Numbers from the Robinson R22 POH sections 1–2, revised 22 Feb 2024
([section 1](https://robinsonstage.blob.core.windows.net/uploads/assets/r22_poh_1_f2700c9508.pdf),
[section 2](https://robinsonstage.blob.core.windows.net/uploads/assets/r22_poh_2_a730a7b2f8.pdf)):

- 100% = **engine 2550 rpm, main rotor 510 rpm** (POH performance
  definitions). Governed/takeoff 102–104%, warm-up 70–75%, low rotor
  horn 97%, power-on rotor limits 101–104%, power-off 90–110%.
- Engine Lycoming O-360-J2A, **four cylinder ⇒ 2 firings/rev** (R44
  IO-540 is 6-cyl, 3/rev). Combs at 100%: main blade-pass 17.0 Hz,
  tail blade-pass ~108.8 Hz, engine rotation 42.5 Hz, engine firing
  **85.0 Hz** — note firing sits *below* tail blade-pass on the R22,
  above it on the R44, so the aliasing geometry differs (degenerate
  case near rotor 100% / engine 64%, where firing = tail/2; rotor
  still reads correctly there in synthetics).
- **Tail 3265 rpm at 100%: derived** (3 ft 6 in diameter, 599 fps tip
  speed at 100%: 599×60/(π×3.5) = 3265), same status as the R44 tail
  constant.
- Beta II tach markings encoded for gauge coloring: green 101–104%
  both E and R; rotor yellow 90–101 and 104–110, red below 90 / above
  110, yellow 60–70 (tail resonance); engine red arcs 90–101 and
  104–110, yellow 60–70. (R44 full tach markings are not encoded —
  only its documented governed band; its green display band is the
  100.5–102.5% the UI has always used.)
- Comb weights/caps are the R44-tuned v2 values, **assumed** to
  transfer. Real Beta II cabin amplitudes are unmeasured.
- Selector persistence: web/widget remembers the selection (widget
  state + localStorage, guarded). The Expo app does **not** persist it
  (no storage dependency; adding a native dep wasn't worth it) — it
  defaults to R44 every launch, so check the selector every time.
- Log entries, CSV, and spectrum snapshots carry an `aircraft` field
  (`r44` / `r22-beta2`).

**Capture checklist for the first R22 flight:** select **R22 Beta II**
before START and confirm the title says so; at stable governed
102–104% note the installed tach reading + clock time; tap **Copy
spectrum** at governed RPM; after shutdown STOP, then **Copy log
CSV** and paste both to Marge. A spectrum at warm-up 70–75% is a
bonus. Until that data exists, treat R22 readings as unvalidated.

## Tests

In `app/`: `npm test` (27 tests, all passing) and `npm run typecheck`.
Verified with Node v24.22.1 / npm 10.9.4.

Synthetic cabin audio (harmonic combs + broadband noise) at 70%, 90%,
101.5%, and 108% is recovered within 0.3 percentage points, including
**knee-damped cases** where harmonics above 400 Hz are attenuated 30 dB,
and a noise-only case correctly reports low confidence. The web estimator
was separately checked against synthetic 48 kHz spectra (recovered within
~0.01 points; damped case within 0.08). Estimator compute is ~7 ms per
window in Node, so a 4×/second update rate is comfortable.

The 10th test is a regression test on the real 2026-12-28 in-flight
spectrum (`app/test/fixtures/r44-2026-12-28-1140.json`, the exact
snapshot pasted from the widget): estimator must read 101.5–102.1%
with confidence ≥ 0.60. v2 weights (engine firing 1.15→1.6, tail
1.0→1.2, main blade-pass 0.55→0.25, engine rotation 0.5→0.25) were
tuned from that spectrum — firing fundamental/2nd harmonic and tail
harmonics dominate in reality; main/rotation are weak — without
discarding the weak combs entirely, and synthetic amplitudes in the
tests are fixed independently of estimator weights so tuning cannot
move the goalposts.

v3 added 9 tests: three synthetic autorotation splits (rotor within
0.5 points, engine within 1.0 asserted; actual errors ≤0.03), split
under knee damping and with a quiet (×0.4) idling engine, married
101.8/72/98% not declaring split, the degenerate rotor-100/engine-60
case still reading rotor correctly, and the real fixture asserting
married. The web mirror was verified in Node against the fixture and
synthetic splits — identical output to the TypeScript estimator.

R22 tests (8, added 2026-12-31): profile constants/comb fundamentals,
married governed 103% and idle 72%, autorotation splits rotor
102/engine 70 and rotor 97/engine 65, knee-damped governed, the
degenerate rotor-100/engine-64 case, and tach-range colors. Actual
synthetic errors ≤0.03 points. Known synthetic limit: an R22
autorotation with a quiet (×0.4) engine does not declare split
(joint gain 0.79 vs the 0.9 threshold) though rotor still reads
correctly — the threshold was left as calibrated rather than loosened
on synthetic evidence alone.

What tests still cannot tell us: real autorotation acoustics (see v3
status above), real R22 cabin acoustics at all, spool-up/clutch
transients, other placements, and the Expo native audio stream on a
real device.

## Using the web version (in-chat widget)

1. Open the Heli Tach widget card Marge sends in chat. (A file-storage
   link to the HTML will only download in Safari — not runnable.)
2. Select the aircraft (**R44** or **R22 Beta II**) and confirm the
   title matches the helicopter. Then, on the ground, tap **START**
   and allow microphone access. The selector locks while running.
3. Phone on knee: screen up, bottom-edge mic clear of clothing/leg,
   secured against sliding toward the cyclic. Leave it alone in flight.
4. After shutdown, tap **STOP**, then **Copy log CSV** and paste it to
   Marge in chat. Do NOT look for it in iPhone Downloads — blob
   downloads are silently swallowed by the widget webview; the Copy
   buttons (clipboard) are the export path. The widget also persists
   the log through the Muse widget state bridge every ~5 s and on
   STOP, so Marge can read it back even if a paste fails. **Copy
   spectrum** at stable RPM is still gold for tuning.

**Data to capture for comparison:**
- At a stable governed 101–102% (ground and/or cruise), note what the
  installed tach shows and roughly when (clock time), so the log can be
  lined up against truth.
- Note phone placement (which knee, mic direction, case on/off).
- If the reading ever looks wrong in flight, note the time and what the
  real tach said — do not fiddle with the phone in flight to fix it.

## Getting the Expo app into TestFlight (on your Mac)

Your Mac holds the Apple/Expo credentials, so these steps run there.
You did this same dance for the neti app on Dec 23, so `eas` is probably
already installed and logged in. Prerequisites: Node (verified here with
v24.22.1 / npm 10.9.4 — check `node --version` first; the test script
needs a Node with TypeScript type-stripping, i.e. recent v22+/v24) and
network access for `npm install`, which recreates `node_modules` from
`package-lock.json` (the zip deliberately excludes it). `eas-cli` is run
via `npx`, so no global install is assumed. These steps are untested on
a fresh Mac — they mirror the proven neti-app flow. Detailed version:

1. **Get the code onto the Mac.** Copy the `heli-tach/app` folder over
   (however Marge sends it — zip, AirDrop, git). You do not need the
   `node_modules` folder inside it; step 3 recreates it.

2. **Open Terminal and go to the folder**, e.g.:
   ```sh
   cd ~/Downloads/heli-tach/app
   ```
   (adjust the path to wherever you put it)

3. **Install dependencies:**
   ```sh
   npm install
   ```
   Takes a minute or two. Warnings are fine; errors are not — send Marge
   a screenshot/photo of any error.

4. **(Optional sanity check)** `npm test` — should say 27 pass.

5. **Log in to Expo** (skip if already logged in from neti):
   ```sh
   npx eas-cli whoami
   ```
   If that says "Not logged in": `npx eas-cli login` and enter your Expo
   username/password. (Using `npx eas-cli` means you don't need eas
   installed globally; plain `eas` also works if you installed it before.)

6. **Link this app to an EAS project:**
   ```sh
   npx eas-cli init
   ```
   It will ask to create a new project named `heli-tach` under your
   account — say yes. This writes a project ID into `app.json`.

7. **Build the production iOS app on Expo's servers:**
   ```sh
   npx eas-cli build --platform ios --profile production
   ```
   First time for a new app, it will interactively ask for your Apple ID
   login (with 2FA code from your phone) and offer to create the bundle
   ID `com.thekeirs.helitach`, a distribution certificate, and a
   provisioning profile — **say yes to all of those**. It may also ask
   about version/build numbers (remote version source): accept the
   defaults (version 1.0.0, build 1). The build then queues and runs in
   the cloud, typically 10–30 minutes. You can close the terminal; check
   progress at expo.dev under your account, or rerun with
   `npx eas-cli build:list`.

8. **Submit the finished build to Apple/TestFlight:**
   ```sh
   npx eas-cli submit --platform ios --profile production --latest
   ```
   It will ask for your Apple ID again (possibly an app-specific
   password — it explains how to make one if needed) and offer to create
   the App Store Connect app record for "Heli Tach" — say yes. Upload
   takes a few minutes.

9. **Wait for Apple processing.** Apple emails you when the build is
   processed and available in TestFlight. This can take 15 minutes to a
   few hours; it is the step most likely to push "today" into "tonight."
   A first build for a new app sometimes also needs export-compliance /
   test-information answers in App Store Connect (appstoreconnect.apple.com
   → My Apps → Heli Tach → TestFlight). For internal testing with just
   yourself: add yourself under Internal Testing if you are not already
   listed, and answer "no" to encryption questions if asked (the app
   uses no non-exempt encryption; it makes no network calls at all).

10. **Install via the TestFlight app** on your iPhone, open Heli Tach,
    allow microphone access, tap START on the ground, phone on knee.

If any step errors, copy the exact error text to Marge — EAS errors are
usually one missing yes/no or an expired Apple session.

### Built-in mic pinning (native module, Dec 31, 2026)

The Dec 31 R22 flight took audio from the Bluetooth headset (16 kHz
HFP route) until Bluetooth was disabled on the iPhone. The native app
now pins the iPhone's own microphone via a local Expo module,
`app/modules/built-in-mic/` (Swift `AVAudioSession.setPreferredInput`
+ route-change re-pinning; expo-audio has no input selection). On
START the status line names the actual input, e.g.
"Input: iPhone Microphone · 48000 Hz"; a Bluetooth input shows a loud
warning. Log entries and spectrum snapshots record the input port.
This is a native change: it only takes effect in a new EAS build.

Rebuild on the Mac (from the repo root):

```sh
git pull
cd app
npm install
npm test
npx eas-cli build --platform ios --profile production
npx eas-cli submit --platform ios --profile production --latest
```

(If `git pull` complains about local changes to `app/app.json` from
`eas init`, keep your local version — it holds the EAS project ID.
Before building, make sure `app/assets/icon.png` is the real PNG, not
the base64-text placeholder in the repo: run
`python3 ../tools/make-icon.py` or copy the real icon over it.)

Device test checklist (ground, engine off is fine):

1. Headset on, connected to the iPhone by Bluetooth (do NOT disable
   Bluetooth — that's the point of the test).
2. Install the new build from TestFlight, open Heli Tach, tap START.
3. Status should read "Input: iPhone Microphone" (sample rate
   44100/48000, not 16000). Talk/tap near the phone's bottom edge —
   readings should respond to the phone mic, not the headset.
4. While running, power the headset off and back on; let it
   reconnect. The app should stay on / return to the iPhone mic
   (route-change re-pin). STOP, then START again and re-check step 3.
5. If status instead warns about a Bluetooth input, copy the exact
   status text to Marge — pinning failed and the disable-Bluetooth
   workaround still applies.

### Later iterations

- JS-only changes (estimator tuning, UI): after the first TestFlight
  build exists, `npx eas-cli update` can push JS updates without a new
  build **only if** expo-updates is added — it is not in v1, deliberately,
  to keep the first build simple. Ask Marge to add it once v1 is flying.
- Any native change (new library, permission, icon): bump `version` in
  `app.json`, rerun steps 7–8. Build number auto-increments.

## Unverified assumptions (honest list)

- Tail rotor 2379 rpm at 100% is derived, not read from N129ES documents
  (corroborated by the first flight spectrum, see above).
- The web/widget version HAS run on the real iPhone in the real R44
  (2026-12-28, 101.78% vs installed 102%). The Expo app's native audio
  path has not run on a device yet.
- expo-audio's `useAudioStream` API was verified against the installed
  package's TypeScript types (58.0.12) and the JS bundles/typechecks, but
  the native stream has not run on a device. If it misbehaves, the web
  version is the fallback and the estimator core is unaffected.
- Confidence is calibrated on synthetics plus one real governed-RPM
  spectrum. The v3 split fit is synthetic-validated only; real
  autorotation behavior is unproven until flight data says otherwise.
- R22 Beta II support is synthetic-validated only (2026-12-31): tail
  constant derived, comb weights assumed from R44 tuning, no R22
  flight data yet. First-flight capture checklist is in the R22
  section above.
