import { requireOptionalNativeModule } from 'expo';

/**
 * Built-in microphone pinning (iOS native module, modules/built-in-mic).
 *
 * The Dec 31, 2026 R22 flight took audio from the Bluetooth headset
 * (16 kHz HFP) until Bluetooth was disabled on the phone. This pins
 * the iPhone's own mic so that cannot happen in the native app.
 *
 * Safe everywhere: in Expo Go, on web/Android, or in a build made
 * before this module existed, every function resolves to null and the
 * app carries on (the 16 kHz warning remains the backstop).
 */

export interface InputInfo {
  /** AVAudioSession port type raw value, e.g. "MicrophoneBuiltIn",
   *  "BluetoothHFP", "HeadsetMic", or "none". */
  portType: string;
  /** Human-readable port name, e.g. "iPhone Microphone". */
  portName: string;
  /** Audio session sample rate in Hz. */
  sampleRate: number;
  isBuiltIn: boolean;
  isBluetooth: boolean;
  /** Present when pinning failed; input info is still best-effort. */
  error?: string;
}

interface BuiltInMicNativeModule {
  pinBuiltInMic(): Promise<InputInfo>;
  unpinBuiltInMic(): Promise<InputInfo>;
  getCurrentInput(): Promise<InputInfo>;
}

let native: BuiltInMicNativeModule | null | undefined;

function getNative(): BuiltInMicNativeModule | null {
  if (native === undefined) {
    try {
      native = requireOptionalNativeModule<BuiltInMicNativeModule>('BuiltInMic');
    } catch {
      native = null;
    }
  }
  return native;
}

/** Pin the built-in mic and keep re-pinning on route changes.
 *  Call after setAudioModeAsync, before starting the audio stream. */
export async function pinBuiltInMic(): Promise<InputInfo | null> {
  try {
    return (await getNative()?.pinBuiltInMic()) ?? null;
  } catch {
    return null;
  }
}

/** Stop route-change re-pinning (call on STOP). */
export async function unpinBuiltInMic(): Promise<InputInfo | null> {
  try {
    return (await getNative()?.unpinBuiltInMic()) ?? null;
  } catch {
    return null;
  }
}

/** Current input route, without changing anything. */
export async function getCurrentInput(): Promise<InputInfo | null> {
  try {
    return (await getNative()?.getCurrentInput()) ?? null;
  } catch {
    return null;
  }
}

/** One-line status text, e.g. "Input: iPhone Microphone · 48000 Hz". */
export function describeInput(info: InputInfo | null): string {
  if (!info) return 'Input: unknown (mic-pin module unavailable)';
  if (info.isBluetooth) {
    return `WARNING: input is Bluetooth (${info.portName}) — headset mic, not phone mic. Disable Bluetooth, then STOP/START.`;
  }
  const rate = info.sampleRate ? ` · ${Math.round(info.sampleRate)} Hz` : '';
  const base = `Input: ${info.portName}${rate}`;
  return info.error ? `${base} (pin failed: ${info.error})` : base;
}
