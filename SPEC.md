# Heli Tach — spec / prep notes (2026-12-28)

Goal (wurzel): three gauges — engine RPM, main rotor RPM, tail rotor RPM —
all derived from microphone sound. Get it into TestFlight to test in the
helicopter today (2026-12-28). Existing code is on wurzel's local machine,
not yet shared with Marge.

## Key fact: one unknown, not three
With clutch engaged / in flight, engine, main rotor, and tail rotor are
gear-locked at fixed ratios. So the estimator fits ONE parameter
(percent RPM) to the acoustic spectrum, and all three gauges derive from it.
(Caveat: during start/clutch engagement and freewheel/autorotation, engine
and rotor decouple — gauges should flag low confidence / decoupling there
rather than pretend all three are measured independently.)

## Nominal RPM at 100% (verify against N129ES / N7190J POH before relying)
- R44: main 400 (101% = 404, 102% = 408), engine 2665 (102% = 2718),
  tail 2379 (derived: 614 fps tip speed, 4 ft 10 in diameter, at 102%
  => 2427; also driveline 2114 at 102% x 31/27 tail box => 2427).
- R22: main 510 (104% = 530), engine 2550 (104% = 2652),
  tail 3265 (104% = 3396).

## Acoustic combs at 100%
- R44 (IO-540, 6-cyl): main blade-pass 13.3 Hz (2 blades), tail blade-pass
  79.3 Hz, engine firing 133.2 Hz (3 firings/rev), engine rotation 44.4 Hz.
- R22 (O-360/O-320, 4-cyl): main blade-pass 17.0 Hz, tail blade-pass
  108.8 Hz, engine firing 85.0 Hz (2 firings/rev), engine rotation 42.5 Hz.
Phone mics attenuate the low blade-pass fundamentals; harmonics carry it.

## Estimator approach
- Mic PCM at 16 kHz mono if available (Expo SDK 58 expo-audio has
  useAudioStream raw PCM; first-party, no extra native dependency).
- Window ~2 s (FFT 32768 @16k, or decimate to 4 kHz + FFT 8192), hop ~0.25 s.
- Score candidate percent RPM (search ~55-115%, track continuity) by
  harmonic-sum over all three combs jointly (main BPF, tail BPF, engine
  firing), with per-harmonic weights decaying with frequency and a
  noise-floor-normalized spectrum. Joint scoring resolves comb ambiguities
  that any single comb has.
- Display: three big gauges (RPM + %), confidence indicator, spectrum debug
  strip, R22/R44 selector. Passive in flight: start it on the ground,
  no interaction needed while instructing. Not a substitute for the
  installed tach.

## TestFlight path (depends on what the local code is)
- Expo: new app needs EAS project + Apple app record + signing on wurzel's
  Mac (interactive Apple/Expo credentials Marge does not hold):
  eas build --platform ios --profile production, then eas submit.
  Build queue + Apple processing make "before the 10am Muir R44 flight"
  unlikely; later today is realistic if the code is close.
- Native Swift/Xcode: archive + upload from Xcode, same Apple processing lag.
- Fallback for today's flight: same algorithm as a single-file web page
  (Safari getUserMedia + Web Audio FFT) — no build, validates the spectrum
  and estimator in the real cabin; TestFlight build follows.
