import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from 'expo-audio';
import { useKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  PROFILES,
  decimate,
  estimateFromSpectrum,
  normalizeSpectrum,
  profileById,
  rangeColor,
  spectrumDbFromPcm,
  type Estimate,
} from './src/estimator';
import {
  describeInput,
  pinBuiltInMic,
  unpinBuiltInMic,
  type InputInfo,
} from './modules/built-in-mic/src';

const FFT_SIZE = 32768; // ~2 s window at 16 kHz
const HOP_SAMPLES = 4096; // estimate ~4x per second
const TARGET_RATE = 16000;

interface LogEntry {
  t: string;
  aircraft: string;
  /** Rotor percent (primary reading; kept as `percent` for compatibility). */
  percent: number;
  rotorPercent: number;
  enginePercent: number;
  split: boolean;
  engine: number;
  main: number;
  tail: number;
  confidence: number;
  scoreDb: number;
  /** Audio input port type at START, e.g. MicrophoneBuiltIn. */
  inputPort?: string;
}

function Gauge({
  label,
  rpm,
  color,
}: {
  label: string;
  rpm: number | null;
  color: string;
}) {
  return (
    <View style={styles.gauge}>
      <Text style={styles.gaugeLabel}>{label}</Text>
      <Text style={[styles.gaugeValue, { color }]}>
        {rpm === null ? '----' : Math.round(rpm).toLocaleString('en-US')}
        <Text style={styles.gaugeUnit}> rpm</Text>
      </Text>
    </View>
  );
}

export default function App() {
  useKeepAwake();
  const [running, setRunning] = useState(false);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [status, setStatus] = useState('Tap START on the ground. Then leave it alone.');
  const [bars, setBars] = useState<number[]>([]);
  const [logCount, setLogCount] = useState(0);
  // Aircraft selection. Not persisted: no storage dependency is in the
  // app, and adding a native dep for this is not worth it today. It
  // defaults to R44 on every launch — the selector is deliberately big
  // and the selected aircraft is in the title, because the wrong
  // profile means wrong numbers.
  const [profileId, setProfileId] = useState('r44');
  const profile = profileById(profileId);
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const ringRef = useRef(new Float32Array(FFT_SIZE));
  const writeRef = useRef(0);
  const filledRef = useRef(0);
  const sinceEstimateRef = useRef(0);
  const rateRef = useRef(TARGET_RATE);
  const prevRef = useRef<Estimate | null>(null);
  const logRef = useRef<LogEntry[]>([]);
  const spectrumRef = useRef<{ sampleRate: number; db: Float32Array } | null>(null);
  const btWarnedRef = useRef(false);
  const inputRef = useRef<InputInfo | null>(null);

  const onBuffer = useCallback((buffer: AudioStreamBuffer) => {
    const channels = Math.max(1, buffer.channels);
    const raw = new Float32Array(buffer.data);
    const frames = Math.floor(raw.length / channels);
    let mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) mono[i] = raw[i * channels];

    // 16 kHz is the Bluetooth HFP rate: headset mic, not phone mic.
    if (buffer.sampleRate <= 16000 && !btWarnedRef.current) {
      btWarnedRef.current = true;
      setStatus('WARNING: 16 kHz input — likely Bluetooth headset mic. Disable Bluetooth, then STOP/START.');
    }
    const factor = Math.max(1, Math.round(buffer.sampleRate / TARGET_RATE));
    if (factor > 1) mono = decimate(mono, factor);
    rateRef.current = buffer.sampleRate / factor;

    const ring = ringRef.current;
    for (let i = 0; i < mono.length; i++) {
      ring[writeRef.current] = mono[i];
      writeRef.current = (writeRef.current + 1) % FFT_SIZE;
    }
    filledRef.current = Math.min(FFT_SIZE, filledRef.current + mono.length);
    sinceEstimateRef.current += mono.length;

    if (filledRef.current < FFT_SIZE || sinceEstimateRef.current < HOP_SAMPLES) return;
    sinceEstimateRef.current = 0;

    const window = new Float32Array(FFT_SIZE);
    const start = writeRef.current;
    window.set(ring.subarray(start), 0);
    window.set(ring.subarray(0, start), FFT_SIZE - start);

    const db = spectrumDbFromPcm(window);
    const est = estimateFromSpectrum(db, rateRef.current, FFT_SIZE, {
      profile: profileRef.current,
      previousPercent: prevRef.current?.percent,
      previousConfidence: prevRef.current?.confidence,
      previousRotorPercent: prevRef.current?.rotorPercent,
      previousEnginePercent: prevRef.current?.enginePercent,
    });
    prevRef.current = est;
    spectrumRef.current = { sampleRate: rateRef.current, db };
    setEstimate(est);

    // Spectrum strip: 56 log-spaced bars, 25-1200 Hz, noise-normalized.
    const norm = normalizeSpectrum(db, rateRef.current, FFT_SIZE);
    const binHz = rateRef.current / FFT_SIZE;
    const next: number[] = [];
    for (let b = 0; b < 56; b++) {
      const f0 = 25 * Math.pow(1200 / 25, b / 56);
      const f1 = 25 * Math.pow(1200 / 25, (b + 1) / 56);
      let peak = 0;
      for (let i = Math.floor(f0 / binHz); i < Math.ceil(f1 / binHz) && i < norm.length; i++) {
        if (norm[i] > peak) peak = norm[i];
      }
      next.push(Math.max(0, Math.min(1, peak / 24)));
    }
    setBars(next);

    if (logRef.current.length < 40000) {
      logRef.current.push({
        t: new Date().toISOString(),
        aircraft: est.aircraftId,
        percent: est.percent,
        rotorPercent: est.rotorPercent,
        enginePercent: est.enginePercent,
        split: est.split,
        engine: est.engineRpm,
        main: est.mainRotorRpm,
        tail: est.tailRotorRpm,
        confidence: est.confidence,
        scoreDb: est.scoreDb,
        inputPort: inputRef.current?.portType,
      });
      setLogCount(logRef.current.length);
    }
  }, []);

  const { stream } = useAudioStream({
    sampleRate: TARGET_RATE,
    channels: 1,
    encoding: 'float32',
    onBuffer,
  });

  const start = useCallback(async () => {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setStatus('Microphone permission denied. Enable it in Settings > Heli Tach.');
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      // Pin the iPhone's own mic (never the Bluetooth headset — see
      // modules/built-in-mic). After setAudioModeAsync so expo-audio's
      // session config is in place; before stream.start().
      inputRef.current = await pinBuiltInMic();
      ringRef.current = new Float32Array(FFT_SIZE);
      writeRef.current = 0;
      filledRef.current = 0;
      sinceEstimateRef.current = 0;
      prevRef.current = null;
      btWarnedRef.current = false;
      await stream.start();
      setRunning(true);
      setStatus(
        `${describeInput(inputRef.current)} Listening… first reading in about 2 seconds.`,
      );
    } catch (e) {
      setStatus(`Could not start microphone: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [stream]);

  const stop = useCallback(() => {
    stream.stop();
    void unpinBuiltInMic();
    setRunning(false);
    setStatus('Stopped. Share the log below for post-flight analysis.');
  }, [stream]);

  const shareLog = useCallback(async () => {
    const rows = logRef.current.map(
      (e) =>
        `${e.t},${e.aircraft},${e.percent.toFixed(2)},${e.rotorPercent.toFixed(2)},${e.enginePercent.toFixed(2)},${e.split ? 1 : 0},${e.engine.toFixed(0)},${e.main.toFixed(0)},${e.tail.toFixed(0)},${e.confidence.toFixed(2)},${e.scoreDb.toFixed(1)}`,
    );
    await Share.share({
      title: 'Heli Tach log',
      message: [
        'time,aircraft,percent,rotor_percent,engine_percent,split,engine_rpm,main_rpm,tail_rpm,confidence,score_db',
        ...rows,
      ].join('\n'),
    });
  }, []);

  const shareSpectrum = useCallback(async () => {
    const snap = spectrumRef.current;
    if (!snap) return;
    const binHz = snap.sampleRate / FFT_SIZE;
    const points: [number, number][] = [];
    for (let i = 1; i < snap.db.length; i++) {
      const f = i * binHz;
      if (f >= 10 && f <= 1500) points.push([Math.round(f * 10) / 10, Math.round(snap.db[i] * 10) / 10]);
    }
    await Share.share({
      title: 'Heli Tach spectrum snapshot',
      message: JSON.stringify({
        capturedAt: new Date().toISOString(),
        aircraft: profileRef.current.id,
        input: inputRef.current,
        sampleRate: snap.sampleRate,
        fftSize: FFT_SIZE,
        estimate: prevRef.current,
        spectrumHzDb: points,
      }),
    });
  }, []);

  const conf = estimate?.confidence ?? 0;
  const pct = estimate?.percent ?? null;
  // Big numeral is rotor %: color by the profile's rotor tach ranges.
  const valueColor =
    pct === null ? '#8a8a8a' : rangeColor(pct, profile.ranges.rotor, conf);
  const engineColor = !estimate
    ? '#8a8a8a'
    : estimate.split
      ? '#ffd60a'
      : rangeColor(estimate.enginePercent, profile.ranges.engine, conf);
  const confLabel =
    pct === null ? 'NO READING' : conf > 0.65 ? 'LOCKED' : conf > 0.35 ? 'WEAK' : 'LOW CONFIDENCE';

  // Comb marker positions (log scale 25-1200 Hz): tail comb at rotor %,
  // engine firing comb at engine % (they separate when split).
  const markers: { left: number; color: string }[] = [];
  if (pct !== null && estimate) {
    for (const comb of profile.combs) {
      if (comb.label === 'main blade-pass' || comb.label === 'engine rotation') continue;
      const combPct = comb.system === 'rotor' ? estimate.rotorPercent : estimate.enginePercent;
      for (let k = 1; ; k++) {
        const f = comb.fundamentalHz * k * (combPct / 100);
        if (f > 1200) break;
        if (f < 25) continue;
        markers.push({
          left: (Math.log(f / 25) / Math.log(1200 / 25)) * 100,
          color: comb.label === 'engine firing' ? '#ffd60a' : '#32d7ff',
        });
      }
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <StatusBar style="light" />
      <Text style={styles.title}>HELI TACH · {profile.label.toUpperCase()}</Text>
      <Text style={styles.warning}>Experimental backup — not a substitute for the installed tach</Text>

      <View style={styles.selectorRow}>
        {PROFILES.map((p) => {
          const selected = p.id === profileId;
          return (
            <Pressable
              key={p.id}
              disabled={running}
              onPress={() => {
                setProfileId(p.id);
                setEstimate(null);
                prevRef.current = null;
      btWarnedRef.current = false;
                setStatus(
                  `${p.label} selected. Check this matches the helicopter before START.`,
                );
              }}
              style={[
                styles.selectorButton,
                selected ? styles.selectorSelected : styles.selectorUnselected,
                running && !selected ? styles.selectorDisabled : null,
              ]}
            >
              <Text
                style={[
                  styles.selectorText,
                  selected ? styles.selectorTextSelected : styles.selectorTextUnselected,
                ]}
              >
                {p.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.selectorHint}>
        {running
          ? `Aircraft locked to ${profile.label} while running — STOP to switch.`
          : `Aircraft: ${profile.label}. Wrong selection = wrong numbers.`}
      </Text>

      <View style={styles.percentRow}>
        <Text style={[styles.percent, { color: valueColor }]}>
          {pct === null ? '--.-' : pct.toFixed(1)}
          <Text style={styles.percentUnit}> %</Text>
        </Text>
        <View style={styles.confBox}>
          <Text style={[styles.confLabel, { color: valueColor }]}>{confLabel}</Text>
          <View style={styles.confTrack}>
            <View style={[styles.confFill, { width: `${Math.round(conf * 100)}%`, backgroundColor: valueColor }]} />
          </View>
          <Text style={styles.confText}>
            {estimate ? `${estimate.scoreDb.toFixed(1)} dB comb fit` : 'waiting for sound'}
          </Text>
        </View>
      </View>

      {estimate?.split ? (
        <Text style={styles.splitBanner}>
          SPLIT · E {estimate.enginePercent.toFixed(1)}% · R {estimate.rotorPercent.toFixed(1)}%
        </Text>
      ) : null}

      <Gauge
        label={estimate ? `ENGINE ${estimate.enginePercent.toFixed(1)}%` : 'ENGINE'}
        rpm={estimate?.engineRpm ?? null}
        color={engineColor}
      />
      <Gauge label="MAIN ROTOR" rpm={estimate?.mainRotorRpm ?? null} color={valueColor} />
      <Gauge label="TAIL ROTOR" rpm={estimate?.tailRotorRpm ?? null} color={valueColor} />

      <View style={styles.spectrum}>
        {bars.map((h, i) => (
          <View key={i} style={[styles.bar, { height: Math.max(2, h * 64) }]} />
        ))}
        {markers.map((m, i) => (
          <View key={`m${i}`} style={[styles.marker, { left: `${m.left}%`, backgroundColor: m.color }]} />
        ))}
      </View>
      <Text style={styles.spectrumCaption}>
        Spectrum 25–1200 Hz · yellow ticks = engine firing comb · blue = tail blade-pass
      </Text>

      <Pressable
        style={[styles.bigButton, running ? styles.stopButton : styles.startButton]}
        onPress={running ? stop : start}
      >
        <Text style={styles.bigButtonText}>{running ? 'STOP' : 'START'}</Text>
      </Pressable>
      <Text style={styles.status}>{status}</Text>

      <Text style={styles.hint}>
        On your knee: screen up, bottom-edge microphone unobstructed and not pressed into
        clothing or leg, phone secured so it cannot slide toward the cyclic. Start it on the
        ground — no touches needed in flight. Screen stays awake.
      </Text>

      <View style={styles.row}>
        <Pressable style={styles.smallButton} onPress={shareLog} disabled={logCount === 0}>
          <Text style={styles.smallButtonText}>Share log ({logCount})</Text>
        </Pressable>
        <Pressable style={styles.smallButton} onPress={shareSpectrum}>
          <Text style={styles.smallButtonText}>Share spectrum</Text>
        </Pressable>
      </View>
      <Text style={styles.footnote}>
        Big number is rotor %RPM, colored by the {profile.label} rotor tach ranges.
        Engine and rotor are fitted separately, so an autorotation split shows both
        (SPLIT banner). Audio is analyzed on the phone; nothing is recorded or sent
        anywhere.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000000' },
  content: { padding: 20, paddingTop: 56, paddingBottom: 40 },
  title: { color: '#ffffff', fontSize: 22, fontWeight: '800', letterSpacing: 2 },
  warning: { color: '#ffd60a', fontSize: 15, fontWeight: '700', marginTop: 4 },
  selectorRow: { flexDirection: 'row', gap: 12, marginTop: 16 },
  selectorButton: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 3,
    paddingVertical: 20,
    alignItems: 'center',
  },
  selectorSelected: { backgroundColor: '#ffffff', borderColor: '#ffffff' },
  selectorUnselected: { backgroundColor: '#1c1c1e', borderColor: '#555555' },
  selectorDisabled: { opacity: 0.35 },
  selectorText: { fontSize: 26, fontWeight: '900', letterSpacing: 1 },
  selectorTextSelected: { color: '#000000' },
  selectorTextUnselected: { color: '#aaaaaa' },
  selectorHint: { color: '#ffd60a', fontSize: 15, fontWeight: '700', marginTop: 8 },
  percentRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  percent: { fontSize: 96, fontWeight: '900', fontVariant: ['tabular-nums'] },
  percentUnit: { fontSize: 40, fontWeight: '800' },
  confBox: { flex: 1, marginLeft: 16 },
  confLabel: { fontSize: 20, fontWeight: '900', letterSpacing: 1 },
  confTrack: { height: 14, backgroundColor: '#2a2a2a', borderRadius: 7, marginTop: 8, overflow: 'hidden' },
  confFill: { height: 14, borderRadius: 7 },
  confText: { color: '#cccccc', fontSize: 15, marginTop: 8 },
  splitBanner: {
    color: '#000000',
    backgroundColor: '#ffd60a',
    fontSize: 26,
    fontWeight: '900',
    letterSpacing: 1,
    textAlign: 'center',
    paddingVertical: 10,
    borderRadius: 12,
    marginTop: 8,
    overflow: 'hidden',
  },
  gauge: {
    borderTopWidth: 2,
    borderTopColor: '#333333',
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  gaugeLabel: { color: '#ffffff', fontSize: 19, fontWeight: '800', letterSpacing: 1 },
  gaugeValue: { fontSize: 62, fontWeight: '900', fontVariant: ['tabular-nums'] },
  gaugeUnit: { fontSize: 22, fontWeight: '700', color: '#aaaaaa' },
  spectrum: {
    height: 72,
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'flex-end',
    position: 'relative',
    borderBottomWidth: 2,
    borderBottomColor: '#444444',
  },
  bar: { flex: 1, backgroundColor: '#5a5a5a', marginHorizontal: 0.5 },
  marker: { position: 'absolute', bottom: 0, width: 3, height: 18 },
  spectrumCaption: { color: '#aaaaaa', fontSize: 13, marginTop: 6 },
  bigButton: { marginTop: 22, borderRadius: 18, paddingVertical: 24, alignItems: 'center' },
  startButton: { backgroundColor: '#0a7d3b' },
  stopButton: { backgroundColor: '#b00020' },
  bigButtonText: { color: '#ffffff', fontSize: 34, fontWeight: '900', letterSpacing: 3 },
  status: { color: '#eeeeee', fontSize: 17, marginTop: 14, textAlign: 'center' },
  hint: { color: '#cccccc', fontSize: 16, lineHeight: 23, marginTop: 18 },
  row: { flexDirection: 'row', gap: 12, marginTop: 20 },
  smallButton: {
    flex: 1,
    backgroundColor: '#1c1c1e',
    borderWidth: 1,
    borderColor: '#555555',
    borderRadius: 14,
    paddingVertical: 18,
    alignItems: 'center',
  },
  smallButtonText: { color: '#ffffff', fontSize: 17, fontWeight: '700' },
  footnote: { color: '#888888', fontSize: 13, lineHeight: 19, marginTop: 18 },
});
