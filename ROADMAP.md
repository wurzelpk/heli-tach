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
- Aircraft profile selector (R44 / R22), persisted.
- R22 constants researched Dec 28, 2026, to verify against N7190J
  documents before use: at 100% main 510 rpm, engine 2550 rpm,
  tail 3265 rpm.
- Verify tail constant and all ranges against POH, same as R44 tail
  (2379 rpm @100%, derived, empirically supported, not yet
  document-verified).

## 4. Robinson-style tachometer view
- Dual-arc E/R gauge like the installed Robinson tach (see app icon),
  needles married in the green when governed.
- Yellow/green/red ranges specific to the selected aircraft
  (R44 vs R22) — verify exact ranges from each POH before drawing;
  do not guess.
- Keep the huge-numerals knee-readable view; tach view is an
  alternative display, not a replacement.

## Suggested order
1 (estimator core done synthetically; needs real autorotation data) → 4 (display, needs POH
ranges) → 3 (profile + ranges) → 2 (small, any time after 1).
