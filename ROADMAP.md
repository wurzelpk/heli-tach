# Heli Tach roadmap

Recorded Dec 28, 2026 after first flight (validated 101.78% acoustic vs
102% installed; see FLIGHT-DATA-2026-12-28.md).

## 1. Autorotation: split engine / rotor RPM
In autorotation the engine and rotor decouple, so the current
single-fitted-% estimator is invalid. Rotor RPM is the one that matters
most; engine RPM second.

**Status (2026-12-28): estimator v3 built, synthetic-validated.**
Separate rotor/engine fits with explaining-away joint scoring and a
married/split decision (see README "v3" section); SPLIT banner in both
UIs; log fields added. Synthetic autorotations recover rotor ≤0.03 /
engine ≤0.01 points. **Still needed: real autorotation flight data**
(log + spectrum snapshots mid-auto) to validate against real cabin
acoustics, plus a deliberate governor-override dip spectrum. Known
degenerate case rotor 100 / engine 60 (firing comb on tail comb):
split may not declare, rotor still correct.

Design: two-parameter fit.
- Rotor % from main blade-pass + tail blade-pass combs (tail is strong;
  main is weak/bin-limited).
- Engine % from engine rotation + engine firing combs (firing is the
  strongest signal in the cabin).
- When married (clutch engaged, governed), the two fits should agree;
  use agreement as a confidence signal and a soft prior pulling them
  together, released when the data clearly splits.
- UI: show E and R separately (dual-tach view, item 3); flag SPLIT
  when they diverge beyond a threshold.
- Tests: synthetic autorotation spectra (e.g. rotor 102%, engine ~70%),
  plus real autorotation flight data with spectrum snapshots.
- Also covers start/clutch engagement and the governor-override dip
  (Dec 28: confidence collapsed instead of tracking ~98%).

## 2. Min/max RPM tracking
- Arm automatically when RPM stays in the governed range (~100%+;
  exact band TBD, e.g. 100–103%) continuously for >20 s.
- Once armed, track min and max %RPM (rotor and engine separately
  once item 1 lands) for the rest of the flight.
- Reset button to clear/re-arm.
- Purpose: catch droop/overspeed excursions after the fact.

## 3. R22 support
**Status (2026-12-31): built, synthetic-validated, for a probable
R22 flight that day.** Clean `AircraftProfile` abstraction (id, label,
rpm@100, firings/rev, combs, E/R tach ranges, governed band, search
bounds); big R44 | R22 Beta II selector in both UIs, locked while
running; range coloring per profile; `aircraft` field in log/CSV/
spectrum snapshot. Web persists selection (widget state +
localStorage); Expo does not (no storage dep — defaults to R44).
- R22 Beta II constants from R22 POH sections 1–2 rev 22 Feb 2024:
  at 100% main 510 rpm, engine 2550 rpm, O-360-J2A 4-cyl (2 firings/
  rev, firing comb 85 Hz); tail 3265 rpm DERIVED (599 fps, 3 ft 6 in).
  Beta II tach markings encoded (green 101–104 both; see README).
- Synthetic R22 tests pass (governed 103, idle 72, autos 102/70 and
  97/65, knee-damped, degenerate 100/64 rotor-correct, range colors);
  R44 fixture unchanged at 101.80% / conf 0.64.
- **Still needed: first R22 flight data** (installed-tach comparison,
  governed spectrum snapshot, log) to validate tail constant and
  assumed R44 comb weights. Known synthetic limit: quiet-engine
  (×0.4) R22 autorotation doesn't declare split; rotor still correct.

## 4. Robinson-style tachometer view
- Dual-arc E/R gauge like the installed Robinson tach (see app icon),
  needles married in the green when governed.
- Yellow/green/red ranges specific to the selected aircraft
  (R44 vs R22) — verify exact ranges from each POH before drawing;
  do not guess.
- Keep the huge-numerals knee-readable view; tach view is an
  alternative display, not a replacement.

## Suggested order
1 (estimator core done synthetically; needs real autorotation data) → 3 (done
synthetically 2026-12-31; needs first R22 flight data) → 4 (display; R22 ranges
now encoded, R44 ranges still to verify from POH) → 2 (small, any time).

## Bluetooth headset mic (learned Dec 31, 2026 R22 flight)
Widget in Muse app took audio from the BT headset (16 kHz HFP route);
readings improved after disabling Bluetooth on the iPhone. Both
surfaces now warn when input sample rate is <=16 kHz.
- expo-audio AudioMode has no input/Bluetooth selection (checked
  SDK 58 docs Dec 31, 2026).
- Native fix for Expo app: small local Expo module (Swift) calling
  AVAudioSession.setPreferredInput(builtInMic) after
  setAudioModeAsync, re-pinning on route-change notifications, and
  reporting currentRoute input port type to JS for display. Needs a
  new EAS build; verify on device with headset connected.
- Widget/web cannot force input device; warning + disable-BT is the
  workaround there.
