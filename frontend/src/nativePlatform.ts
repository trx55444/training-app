import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { App as AndroidApp } from "@capacitor/app";
import { useEffect, useRef } from "react";

export const isAndroid = Capacitor.getPlatform() === "android";
export const ACCESS_REQUIRED = "training-access-required";
export const ACCESS_RESTORED = "training-access-restored";

type NativeResponse = { status: number; contentType: string; body: string; binary: boolean };
const server = registerPlugin<{
  request(options: { path: string; method: string; body?: string; token?: string; binary: boolean }): Promise<NativeResponse>;
  authenticate(): Promise<void>;
  keepAwake(options: { enabled: boolean }): Promise<void>;
  appearance(options: { dark: boolean }): Promise<void>;
  saveBackup(options: { filename: string; data: string }): Promise<void>;
}>("TrainingServer");

// Browser traffic stays same-origin. Android uses a fixed HTTPS origin and the
// native cookie jar shared with its isolated Cloudflare login WebView.
export async function platformFetch(path: string, options: RequestInit, binary = false): Promise<Response> {
  if (!isAndroid) return fetch(path, options);
  const signal = options.signal;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const headers = new Headers(options.headers);
  const request = server.request({ path, method: options.method || "GET", binary,
    body: typeof options.body === "string" ? options.body : undefined,
    token: headers.get("Authorization") || undefined });
  const result = await new Promise<NativeResponse>((resolve, reject) => {
    const abort = () => reject(new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    request.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
  });
  // Cloudflare redirects must never be followed with application credentials.
  if (result.status >= 300 && result.status < 400 ||
      !result.contentType.toLowerCase().includes(binary ? "application/x-sqlite3" : "application/json")) {
    // Preserve JSON errors (401/409/422/500) for existing session/sync handling.
    if (result.status >= 200 && result.status < 400 || !result.contentType.toLowerCase().includes("application/json")) {
      window.dispatchEvent(new Event(ACCESS_REQUIRED));
      throw new Error("ACCESS_EXPIRED");
    }
  }
  const body = result.binary ? Uint8Array.from(atob(result.body), (char) => char.charCodeAt(0)) : result.body;
  return new Response(result.status === 204 ? null : body, { status: result.status,
    headers: { "content-type": result.contentType } });
}

export async function authenticateServer() {
  await server.authenticate();
  window.dispatchEvent(new Event(ACCESS_RESTORED));
}

export async function saveAndroidFile(blob: Blob, filename: string) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Nie udało się przygotować pliku."));
    reader.readAsDataURL(blob);
  });
  await server.saveBackup({ filename, data });
}

export function keepAndroidAwake(enabled: boolean) { return server.keepAwake({ enabled }); }
export function styleAndroidBars(dark: boolean) {
  if (isAndroid) void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light })
    .then(() => server.appearance({ dark })).catch(() => undefined);
}

// Each mounted screen owns Back. Escape lets Mantine respect its own busy and
// uncertain-save guards; a dialog must never be bypassed to leave a workout.
export function useAndroidBack(onBack: () => void, enabled = true) {
  const handler = useRef(onBack);
  handler.current = onBack;
  useEffect(() => {
    if (!isAndroid || !enabled) return;
    let disposed = false;
    const listener = AndroidApp.addListener("backButton", () => {
      if (document.querySelector('[role="dialog"]')) {
        document.documentElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        document.documentElement.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
      } else handler.current();
    });
    void listener.then((value) => { if (disposed) void value.remove(); });
    return () => { disposed = true; void listener.then((value) => value.remove()); };
  }, [enabled]);
}

export function minimizeAndroid() { void AndroidApp.minimizeApp(); }

export function useAndroidResume(onResume: () => void) {
  const handler = useRef(onResume);
  handler.current = onResume;
  useEffect(() => {
    if (!isAndroid) return;
    const listener = AndroidApp.addListener("appStateChange", ({ isActive }) => {
      if (isActive) handler.current();
    });
    return () => { void listener.then((value) => value.remove()); };
  }, []);
}
