import { useEffect, useState } from "react";
import { isAndroid, keepAndroidAwake } from "./nativePlatform";

export type WorkoutPreferences = { sound: boolean; volume: number; keepAwake: boolean };
const PREFERENCES_KEY = "training_workout_preferences";

export function useWorkoutPreferences() {
  const [preferences, setPreferences] = useState<WorkoutPreferences>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "null");
      return {
        sound: typeof saved?.sound === "boolean" ? saved.sound : true,
        volume: typeof saved?.volume === "number" && Number.isFinite(saved.volume)
          ? Math.max(0, Math.min(100, saved.volume)) : 70,
        keepAwake: typeof saved?.keepAwake === "boolean" ? saved.keepAwake : true,
      };
    } catch {
      return { sound: true, volume: 70, keepAwake: true };
    }
  });
  useEffect(() => {
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)); } catch { /* Storage may be disabled. */ }
  }, [preferences]);
  return [preferences, setPreferences] as const;
}

let audioContext: AudioContext | null = null;
let audioReady: Promise<boolean> = Promise.resolve(false);
const AUDIO_STATE_EVENT = "training-audio-state";

function audioStateChanged() { window.dispatchEvent(new Event(AUDIO_STATE_EVENT)); }

export function useTimerAudioReady() {
  const [ready, setReady] = useState(audioContext?.state === "running");
  useEffect(() => {
    const update = () => setReady(audioContext?.state === "running");
    update();
    window.addEventListener(AUDIO_STATE_EVENT, update);
    return () => window.removeEventListener(AUDIO_STATE_EVENT, update);
  }, []);
  return ready;
}

// Call from a user action so autoplay restrictions do not block the alarm.
export function prepareTimerAudio(): Promise<boolean> {
  try {
    const Context = window.AudioContext || (window as any).webkitAudioContext;
    if (!Context) return Promise.resolve(false);
    if (!audioContext || audioContext.state === "closed") {
      audioContext = new Context();
      audioContext!.addEventListener("statechange", audioStateChanged);
    }
    const context = audioContext!;
    audioReady = context.resume().then(() => {
      audioStateChanged();
      return context.state === "running";
    }).catch(() => { audioStateChanged(); return false; });
  } catch {
    audioReady = Promise.resolve(false);
  }
  return audioReady;
}

export function secondsRemaining(deadline: string | null, now = Date.now()) {
  const milliseconds = deadline ? Date.parse(deadline) - now : 0;
  return Number.isFinite(milliseconds) ? Math.max(0, Math.ceil(milliseconds / 1000)) : 0;
}

export function scheduleTimerSignal(deadline: string, preferences: WorkoutPreferences) {
  let cancelled = false;
  const nodes: { oscillator: OscillatorNode; gain: GainNode }[] = [];
  const context = audioContext;
  const stop = () => {
    nodes.splice(0).forEach(({ oscillator, gain }) => {
      try { oscillator.stop(); } catch { /* An ended tone needs no cancellation. */ }
      oscillator.disconnect();
      gain.disconnect();
    });
  };
  const schedule = (initial = false) => {
    if (cancelled || !context || context.state !== "running" || nodes.length) return;
    const delay = (Date.parse(deadline) - Date.now()) / 1000;
    if (!Number.isFinite(delay) || delay < (initial ? -2 : 0)) return;
    [880, 1175, 880].forEach((frequency, index) => {
      const start = context.currentTime + Math.max(0, delay) + index * 0.2;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, 0.3 * preferences.volume / 100), start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
        if (nodes[nodes.length - 1]?.oscillator === oscillator) detach();
      };
      nodes.push({ oscillator, gain });
      oscillator.start(start);
      oscillator.stop(start + 0.19);
    });
  };
  const stateChanged = () => {
    // AudioContext time pauses during suspension, unlike the rest deadline.
    // Discard its old schedule before rearming against the wall clock.
    if (context?.state !== "running") stop();
    else schedule();
  };
  const returned = () => {
    if (document.visibilityState !== "visible" || Date.parse(deadline) <= Date.now()) return;
    if (context?.state !== "running") void prepareTimerAudio();
    else schedule();
  };
  function detach() {
    context?.removeEventListener("statechange", stateChanged);
    document.removeEventListener("visibilitychange", returned);
    window.removeEventListener("pageshow", returned);
  }
  if (preferences.sound && preferences.volume > 0) {
    context?.addEventListener("statechange", stateChanged);
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("pageshow", returned);
    void audioReady.then((ready) => { if (ready) schedule(true); });
  }
  return (allowFinish = false) => {
    cancelled = true;
    detach();
    if (allowFinish && Date.now() >= Date.parse(deadline) && Date.now() < Date.parse(deadline) + 1000) return;
    stop();
  };
}

export function useScreenAwake(active: boolean, enabled: boolean) {
  const supported = isAndroid || window.isSecureContext && "wakeLock" in navigator;
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (isAndroid) {
      let alive = true;
      void keepAndroidAwake(active && enabled).then(() => {
        if (alive) setStatus(active && enabled ? "Ekran pozostaje wlaczony" : "");
      }).catch(() => { if (alive) setStatus("System nie pozwolil utrzymac ekranu"); });
      return () => { alive = false; void keepAndroidAwake(false).catch(() => undefined); };
    }
    if (!supported || !active || !enabled) { setStatus(""); return; }
    let disposed = false;
    let pending = false;
    let requestedAgain = false;
    let lock: any = null;
    let pageHidden = false;
    const release = () => {
      const previous = lock;
      lock = null;
      if (previous) void previous.release().catch(() => undefined);
    };
    async function acquire() {
      if (disposed || lock || pageHidden || document.visibilityState !== "visible") return;
      if (pending) { requestedAgain = true; return; }
      pending = true;
      try {
        const acquired = await (navigator as any).wakeLock.request("screen");
        if (disposed || pageHidden || document.visibilityState !== "visible") { await acquired.release(); return; }
        lock = acquired;
        setStatus("Ekran pozostaje wlaczony");
        acquired.addEventListener("release", () => {
          if (lock === acquired) {
            lock = null;
            if (!disposed) setStatus("System zwolnil blokade ekranu");
          }
        });
      } catch {
        if (!disposed) setStatus("System nie pozwolil utrzymac ekranu");
      } finally {
        pending = false;
        if (requestedAgain) { requestedAgain = false; void acquire(); }
      }
    }
    function visibilityChanged() {
      if (document.visibilityState === "visible") void acquire();
      else { release(); setStatus("Blokada ekranu wstrzymana"); }
    }
    const hide = () => { pageHidden = true; release(); };
    const show = () => { pageHidden = false; void acquire(); };
    void acquire();
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      release();
    };
  }, [active, enabled, supported]);
  return {
    supported,
    status: !window.isSecureContext ? "Dostepne po wlaczeniu HTTPS"
      : !supported ? "Przegladarka nie obsluguje blokady ekranu"
        : !enabled ? "Automatyczne wygaszanie ekranu" : status,
  };
}
