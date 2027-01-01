import AVFoundation
import ExpoModulesCore

// Pins the iPhone built-in microphone as the audio session's preferred
// input, so Heli Tach never listens through a Bluetooth headset.
//
// Why: Dec 31, 2026 R22 flight — the widget took audio from the BT
// headset (16 kHz HFP route, mic inside an ANR earcup); readings
// improved markedly once Bluetooth was disabled on the phone.
// expo-audio's AudioMode has no input selection, hence this module.
//
// Deliberately minimal: it only calls setPreferredInput and observes
// route changes. It never touches the session category/options —
// expo-audio owns those (setAudioModeAsync -> .playAndRecord with
// .allowBluetoothHFP; AudioStream.start -> .record/.measurement).
// Call pinBuiltInMic() after setAudioModeAsync, before stream start.
public final class BuiltInMicModule: Module {
  // When true, route changes that land on a Bluetooth input trigger a
  // re-pin to the built-in mic. Set by pinBuiltInMic(), cleared by
  // unpinBuiltInMic() (app calls it on STOP).
  private var pinningEnabled = false
  private var routeObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("BuiltInMic")

    // Pin built-in mic + enable route-change re-pinning.
    // Returns current input info, or {error: "..."} — never throws.
    AsyncFunction("pinBuiltInMic") { () -> [String: Any] in
      self.pinningEnabled = true
      self.startObservingRouteChanges()
      return self.pinNow()
    }

    // Stop re-pinning. Does not change the current preferred input.
    AsyncFunction("unpinBuiltInMic") { () -> [String: Any] in
      self.pinningEnabled = false
      self.stopObservingRouteChanges()
      return self.currentInputInfo()
    }

    // Current route input, without changing anything.
    AsyncFunction("getCurrentInput") { () -> [String: Any] in
      return self.currentInputInfo()
    }

    OnDestroy {
      self.stopObservingRouteChanges()
    }
  }

  // MARK: - Pinning

  private func pinNow() -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    guard let builtIn = session.availableInputs?.first(where: { $0.portType == .builtInMic }) else {
      var info = currentInputInfo()
      info["error"] = "No built-in microphone in availableInputs"
      return info
    }
    do {
      try session.setPreferredInput(builtIn)
    } catch {
      var info = currentInputInfo()
      info["error"] = "setPreferredInput failed: \(error.localizedDescription)"
      return info
    }
    return currentInputInfo()
  }

  private func currentInputInfo() -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    let input = session.currentRoute.inputs.first
    return [
      "portType": input?.portType.rawValue ?? "none",
      "portName": input?.portName ?? "No input",
      "sampleRate": session.sampleRate,
      "isBuiltIn": input?.portType == .builtInMic,
      "isBluetooth": input?.portType == .bluetoothHFP,
    ]
  }

  // MARK: - Route changes

  private func startObservingRouteChanges() {
    guard routeObserver == nil else { return }
    routeObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification,
      object: AVAudioSession.sharedInstance(),
      queue: .main
    ) { [weak self] _ in
      guard let self, self.pinningEnabled else { return }
      let session = AVAudioSession.sharedInstance()
      // Only act when the route actually landed on Bluetooth; pinning
      // also fires route-change notifications, and re-pinning when
      // already on the built-in mic would loop.
      if session.currentRoute.inputs.first?.portType == .bluetoothHFP {
        _ = self.pinNow()
      }
    }
  }

  private func stopObservingRouteChanges() {
    if let routeObserver {
      NotificationCenter.default.removeObserver(routeObserver)
      self.routeObserver = nil
    }
  }
}
