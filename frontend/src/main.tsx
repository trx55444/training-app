import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMediaQuery } from "@mantine/hooks";
import {
  ActionIcon,
  defaultVariantColorsResolver,
  AppShell,
  Badge,
  Box,
  Button,
  Card,
  Center,
  Container,
  Grid,
  Group,
  Loader,
  MantineProvider,
  Modal,
  NumberInput,
  PasswordInput,
  Progress,
  Slider,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  ThemeIcon,
  Title,
  Tooltip as ControlTooltip,
  rem,
} from "@mantine/core";
import {
  IconActivityHeartbeat,
  IconBarbell,
  IconChevronDown,
  IconArrowRight,
  IconCalendarStats,
  IconCheck,
  IconClock,
  IconDatabaseExport,
  IconDownload,
  IconHistory,
  IconLogout,
  IconPencil,
  IconPlayerPause,
  IconPlayerPlay,
  IconRefresh,
  IconSettings,
  IconTrendingUp,
  IconVolume,
  IconVolumeOff,
  IconX,
} from "@tabler/icons-react";
import "@mantine/core/styles.css";
import "./styles.css";
import { prepareTimerAudio, scheduleTimerSignal, secondsRemaining, useScreenAwake, useTimerAudioReady, useWorkoutPreferences } from "./workoutRuntime";
import { accountKey, Checkpoint, readWorkoutCache, resumableWorkout, SaveJob, SyncState, WorkoutSync } from "./workoutSync";
import { avatarIcons } from "./avatarIcons";
import { appWeek, formatAppDate, warsawDay } from "./appDate";
import { useTabResource } from "./useTabResource";
import { ViewBoundary } from "./ViewBoundary";
import { MaxReference, TestReference } from "./TestReference";

import { DailyWeight } from "./DailyWeight";
import { ThemeMetadata, ThemeSettings, trainingColorSchemeManager } from "./ThemeSettings";
import { ACCESS_RESTORED, isAndroid, minimizeAndroid, platformFetch, saveAndroidFile, useAndroidBack, useAndroidResume } from "./nativePlatform";
import { NativeAccess, ServerAccessButton } from "./NativeAccess";

const PlanView = lazy(() => import("./PlanView").then((module) => ({ default: React.memo(module.PlanView) })));
const ProgressView = lazy(() => import("./ProgressView").then((module) => ({ default: React.memo(module.ProgressView) })));
const AnalyticsView = lazy(() => import("./AnalyticsView").then((module) => ({ default: React.memo(module.AnalyticsView) })));
const UserProfile = lazy(() => import("./UserProfile").then((module) => ({ default: module.UserProfile })));
const HistoryCorrection = lazy(() => import("./HistoryCorrection").then((module) => ({ default: module.HistoryCorrection })));

function ViewLoading() {
  return <Center mih={240} role="status" aria-label="Wczytywanie widoku"><Loader size="sm" /></Center>;
}

const TOKEN_KEY = "training_token";
const WORKOUT_CACHE_PREFIX = "training_workout_";

function workoutCacheKey(sessionId: number | string) {
  return `${WORKOUT_CACHE_PREFIX}${sessionId}`;
}

type ExerciseItem = {
  exercise: string;
  displayName: string;
  sets: number[];
  restSeconds: number;
  dayLabel?: string;
  plannedDate?: string;
  overdueDays?: number;
  status?: string;
  isTest?: boolean;
  testReference?: MaxReference;
};

type Dashboard = {
  date?: string;
  today?: ExerciseItem[];
  completedToday?: boolean;
  activeSession?: any;
  status?: any;
};

type Step = {
  kind: "set" | "test";
  exercise: string;
  displayName: string;
  reps?: number;
  setNumber?: number;
  totalSets?: number;
  restSeconds?: number;
  isMax?: boolean;
  minimumReps?: number;
  testReference?: MaxReference;
};

function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

let tabAccount = accountKey(getToken());
window.addEventListener("storage", (event) => {
  if (event.key === TOKEN_KEY && (!event.newValue || accountKey(event.newValue) !== tabAccount)) window.location.reload();
});

async function api(path: string, options: RequestInit = {}, binary = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const currentToken = getToken();
  const entry = path === "/api/auth/login" || path === "/api/auth/register";
  if (!entry && accountKey(currentToken) !== tabAccount) throw Object.assign(new Error("SESSION_EXPIRED"), { status: 401 });
  if (!entry && currentToken) headers.Authorization = `Bearer ${currentToken}`;
  const res = await platformFetch(path, { ...options, headers: { ...headers, ...(options.headers || {}) } }, binary);
  if (res.status === 401 && !entry) {
    if (getToken() === currentToken) localStorage.removeItem(TOKEN_KEY);
    throw Object.assign(new Error("SESSION_EXPIRED"), { status: 401 });
  }
  if (!res.ok) {
    const text = await res.text();
    try {
      const data = JSON.parse(text);
      throw Object.assign(new Error(data.detail || text || `HTTP ${res.status}`), { status: res.status });
    } catch (error: any) {
      if (error instanceof SyntaxError) throw Object.assign(new Error(text || `HTTP ${res.status}`), { status: res.status });
      throw error;
    }
  }
  if (!res.headers.get("content-type")?.includes(binary ? "application/x-sqlite3" : "application/json")) throw new Error("ACCESS_EXPIRED");
  return binary ? res.blob() : res.json();
}

function safeArray(value: any): any[] {
  return Array.isArray(value) ? value : [];
}

function normalizeItems(items: any[]): ExerciseItem[] {
  return safeArray(items).map((item) => ({
    exercise: item.exercise,
    displayName: item.displayName || item.display_name || item.exercise,
    sets: safeArray(item.sets).map(Number),
    restSeconds: Number(item.restSeconds ?? item.rest_seconds ?? 60),
    dayLabel: item.dayLabel || item.day_label,
    plannedDate: item.plannedDate || item.planned_date,
    overdueDays: Number(item.overdueDays || item.overdue_days || 0),
    status: item.status,
    isTest: Boolean(item.isTest || item.is_test),
    testReference: item.testReference,
  }));
}

function buildSteps(items: ExerciseItem[]): Step[] {
  const steps: Step[] = [];
  for (const item of items) {
    if (item.isTest || !item.sets.length) {
      steps.push({ kind: "test", exercise: item.exercise, displayName: item.displayName, restSeconds: 0, testReference: item.testReference });
      continue;
    }
    item.sets.forEach((reps, index) => {
      const isLast = index === item.sets.length - 1;
      steps.push({
        kind: "set",
        exercise: item.exercise,
        displayName: item.displayName,
        reps,
        setNumber: index + 1,
        totalSets: item.sets.length,
        restSeconds: item.restSeconds,
        isMax: isLast,
        minimumReps: isLast ? reps : undefined,
      });
    });
  }
  return steps;
}

function Login({ onLogin }: { onLogin: () => void }) {
  const [registering, setRegistering] = useState(false);
  const [login, setLogin] = useState(localStorage.getItem("training_username") || "");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (registering && (password.length < 12 || password !== confirmPassword)) {
      setError("Użyj co najmniej 12 znaków i wpisz to samo hasło w obu polach.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const name = login.trim();
      const data = await api(registering ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: name, password }),
      });
      const token = data.access_token || data.token;
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem("training_username", name);
      tabAccount = accountKey(token);
      onLogin();
    } catch (err: any) {
      setError(isAndroid && err?.message === "ACCESS_EXPIRED" ? "Zatwierdź dostęp do serwera i spróbuj ponownie."
        : err?.status === 401 ? "Nieprawidłowy login lub hasło." : err?.message || "Operacja się nie powiodła.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box className="auth-shell">
      <Box className="auth-panel">
        <Stack gap="xl" maw={560}>
          <ThemeIcon size={54} radius="md" color="teal">
            <IconActivityHeartbeat size={32} />
          </ThemeIcon>
          <Title size={rem(54)} c="var(--training-text)">Training App</Title>
          <Text size="xl" c="teal.0">
            Plan nie ucieka z kalendarzem. Robisz najblizszy niewykonany trening, a pomijanie jest swiadoma decyzja.
          </Text>
        </Stack>
      </Box>
      <Card className="auth-card" withBorder shadow="xl" radius="lg" p="xl">
        <Stack gap="lg">
          <Group gap="sm">
            <ThemeIcon size={42} radius="md" color="teal">
              <IconActivityHeartbeat size={24} />
            </ThemeIcon>
            <Box>
              <Text size="xs" fw={900} c="dimmed" tt="uppercase">Training App</Text>
              <Title order={1} size={34}>{registering ? "Załóż konto" : "Logowanie"}</Title>
            </Box>
          </Group>
          <Text c="dimmed">Plan, historia, testy i trening krok po kroku.</Text>
          <ThemeSettings compact />
          {isAndroid && <><Text size="sm" c="dimmed">Zatwierdź dostęp do serwera, a potem zaloguj się na swoje konto Training App.</Text><ServerAccessButton /></>}
          <form onSubmit={submit}>
            <Stack>
              <TextInput label="Login" value={login} onChange={(event) => setLogin(event.currentTarget.value)} autoComplete="username" />
              <PasswordInput label="Hasło" value={password} onChange={(event) => setPassword(event.currentTarget.value)} autoComplete={registering ? "new-password" : "current-password"} />
              {registering && <PasswordInput label="Powtórz hasło" value={confirmPassword} onChange={(event) => setConfirmPassword(event.currentTarget.value)} autoComplete="new-password" />}
              {error && <Text c="var(--training-negative)" fw={700}>{error}</Text>}
              <Button type="submit" size="md" loading={busy} disabled={!login.trim() || !password} fullWidth leftSection={<IconPlayerPlay size={18} />}>{registering ? "Załóż konto" : "Zaloguj"}</Button>
              <Button type="button" variant="subtle" disabled={busy} onClick={() => {
                setRegistering(!registering);
                setError("");
                setPassword("");
                setConfirmPassword("");
              }}>{registering ? "Wróć do logowania" : "Zarejestruj się"}</Button>
            </Stack>
          </form>
        </Stack>
      </Card>
    </Box>
  );
}

function TodayView({ dashboard, reload, startWorkout, weightForm, onResults }: { dashboard: Dashboard; reload: () => void; startWorkout: () => void; weightForm: React.ReactNode; onResults: () => void }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const today = normalizeItems(dashboard.today || []);
  const active = dashboard.activeSession || resumableWorkout(tabAccount);
  const completed = !active && !today.length && dashboard.completedToday === true;
  const totalSets = today.reduce((sum, item) => sum + Math.max(1, item.sets.length), 0);
  const minutes = today.reduce((sum, item) => sum + Math.max(1, item.sets.length) * 1.2 + Math.max(0, item.sets.length - 1) * (item.restSeconds / 60), 0);
  const missed = today.filter((item) => (item.overdueDays || 0) > 0).length;
  const testsOnly = today.length > 0 && today.every((item) => item.isTest);
  const date = dashboard.date || warsawDay();
  const dateLabel = new Date(`${date}T12:00:00`).toLocaleDateString("pl-PL", { weekday: "long", day: "numeric", month: "long" });
  const monthLabel = new Date(`${date}T12:00:00`).toLocaleDateString("pl-PL", { month: "long", year: "numeric" });

  async function abandon() {
    if (!confirm("Porzucic aktywny trening? Plan nie zostanie przesuniety.")) return;
    await api("/api/workout-session/abandon", { method: "POST", body: JSON.stringify({}) });
    await reload();
  }

  return <div className="today-view panel-fade">
    <header className="page-heading">
      <Title order={1}>Twój trening</Title><Text className="today-date">{monthLabel}</Text>
    </header>
    <div className="today-week" aria-label="Tydzień bieżącego dnia">{appWeek(date).map((day) => <div key={day.date} aria-current={day.date === date ? "date" : undefined}><span>{day.label}</span><time dateTime={day.date}>{day.number}</time></div>)}</div>
    <div className="today-layout">
      <div className="today-main">
        <section className="session-hero" aria-label="Dzisiejsza sesja" data-state={active ? "active" : completed ? "completed" : today.length ? "ready" : "rest"}>
          <div className="session-hero-top"><span className="eyebrow">{dateLabel}</span><span className="session-state">{active ? "W toku" : completed ? "Ukończony" : today.length ? "Na dziś" : "Odpoczynek"}</span></div>
          {(completed || !today.length && !active) && <div className="session-state-icon" aria-hidden="true">{completed ? <IconCheck size={25} /> : <IconClock size={25} />}</div>}
          <div className="hero-copy"><Title order={2}>{active ? "Dokończ trening." : completed ? "Dzisiejszy trening ukończony." : !today.length ? "Dzisiaj bez treningu." : testsOnly ? "Test MAX" : today.map((item, index) => <span key={`${item.exercise}-${index}`}>{index > 0 ? "+ " : ""}{item.displayName}</span>)}</Title>{(completed || !today.length || testsOnly) && <Text>{completed ? "Wyniki są zapisane. Na dziś zrobione." : testsOnly ? "Jedna seria na ćwiczenie. Zapisz swój rzeczywisty wynik." : active ? "Wróć do zapisanej sesji i kontynuuj od ostatniej serii." : "Kolejne kroki znajdziesz w Planie. Dotychczasowe wyniki czekają w Historii."}</Text>}</div>
          {!completed && (!active || today.length > 0) && <div className="session-metrics"><div><strong>{totalSets}</strong><span>{testsOnly ? "testy MAX" : "serie / testy"}</span></div><div><span>około</span><strong>{today.length ? Math.max(1, Math.round(minutes)) : "—"}<small>{today.length ? " min" : ""}</small></strong></div></div>}
          <div className="today-actions">{completed ? <Button size="lg" onClick={onResults} rightSection={<IconArrowRight size={20} />}>Zobacz swoje wyniki</Button> : <Button size="lg" disabled={!today.length && !active} onClick={startWorkout} rightSection={<IconArrowRight size={20} />}>{active ? "Wznow trening" : "Rozpocznij trening"}</Button>}{active && !resumableWorkout(tabAccount) && <Button color="red" variant="subtle" onClick={abandon}>Porzuc trening</Button>}</div>
        </section>
        <section className="exercise-section" aria-label="Ćwiczenia na dzisiaj">
          <div className="section-heading"><Title order={2} size={21}>{completed ? "Twój zapis" : "Ćwiczenia na dziś"}</Title><Text size="sm" c="dimmed">{today.length ? `${today.length} ${today.length === 1 ? "ćwiczenie" : "ćwiczenia"}` : completed ? "Ukończony trening" : "Brak ćwiczeń"}</Text></div>
          {missed > 0 && <Text className="overdue-note" size="sm"><IconClock size={16} />{testsOnly ? "Zaległy test MAX" : "Zaległy trening"} · Plan pozostaje aktualny, wykonaj go w swoim tempie.</Text>}
          <div className="exercise-list">{today.map((item, index) => <article key={`${item.exercise}-${index}`} className="exercise-row" data-exercise={item.exercise}>
            <button type="button" className="exercise-row-main" aria-label={`Szczegóły ćwiczenia: ${item.displayName}`} aria-expanded={Boolean(expanded[item.exercise])} aria-controls={`today-exercise-${item.exercise}-${index}`} onClick={() => setExpanded((value) => ({ ...value, [item.exercise]: !value[item.exercise] }))}><span className="exercise-index">{String(index + 1).padStart(2, "0")}</span><span className="exercise-name"><Text component="span" fw={700} size="lg">{item.displayName}</Text><Text component="span" size="sm" c="dimmed">{item.dayLabel || (item.isTest ? "Test MAX" : "Trening siłowy")}{!item.isTest ? ` · ${item.sets.length} serii · ${item.restSeconds} s przerwy` : ""}</Text></span><IconChevronDown size={17} /></button>
            <div className="exercise-sets" aria-label={`Serie: ${item.displayName}`}>{item.sets.length ? item.sets.map((set, i) => <span className={`set-chip ${i === item.sets.length - 1 ? "set-chip-max" : ""}`} key={i}>{set}{i === item.sets.length - 1 && <small>+</small>}</span>) : <span className="set-chip set-chip-max">MAX</span>}<span className="sets-caption">{item.sets.length ? "powtórzeń" : "jedna seria"}</span></div>
            {item.isTest && <Box mt="md"><TestReference reference={item.testReference} exercise={item.displayName} /></Box>}
            <div id={`today-exercise-${item.exercise}-${index}`} className="exercise-row-details" hidden={!expanded[item.exercise]}>{item.plannedDate && <Text size="xs" c="dimmed">Termin: {formatAppDate(item.plannedDate)}</Text>}<Text size="xs" c="dimmed">{item.isTest ? "Wykonaj jedną serię MAX i zapisz rzeczywistą liczbę powtórzeń." : `Przerwy między seriami: ${item.restSeconds} s. W ostatniej serii wykonaj minimum ${item.sets[item.sets.length - 1]} i zapisz swój wynik.`}</Text></div>
          </article>)}</div>
          {today.some((item) => item.sets.length > 0) && <Text size="xs" c="dimmed" mt="md">Ostatnia seria: wykonaj co najmniej wskazaną liczbę i zapisz swój rzeczywisty wynik.</Text>}
          {!today.length && <div className="empty-session"><IconCheck size={28} /><Text>{completed ? "Trening na dziś już zrobiony. Zapisane wyniki znajdziesz w Historii." : "Nie ma niewykonanego treningu. Szczegóły znajdziesz w Planie i Historii."}</Text></div>}
        </section>
      </div>
      <aside className="today-aside"><section className="weight-card">{weightForm}</section></aside>
    </div>
  </div>;
}

function Workout({ onExit }: { onExit: () => void }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [session, setSession] = useState<any>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [index, setIndex] = useState(0);
  const [mode, setMode] = useState<"work" | "rest">("work");
  const [restLeft, setRestLeft] = useState(0);
  const [done, setDone] = useState<Record<number, any>>({});
  const [testValue, setTestValue] = useState<number | string>("");
  const [maxSetValue, setMaxSetValue] = useState<number | string>("");
  const [action, setAction] = useState<"" | "saving" | "completing" | "abandoning">("");
  const [actionError, setActionError] = useState("");
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [confirmFailure, setConfirmFailure] = useState(false);
  const [failureValue, setFailureValue] = useState<number | string>("");
  const [summary, setSummary] = useState<any | null>(null);
  const [restUntil, setRestUntil] = useState<string | null>(null);
  const [wasResumed, setWasResumed] = useState(false);
  const syncRef = useRef<WorkoutSync | null>(null);
  const stepsRef = useRef<Step[]>([]);
  const itemsRef = useRef<ExerciseItem[]>([]);
  const [syncState, setSyncState] = useState<SyncState>({ status: "saved", pendingCommand: false });
  const [confirmServerCopy, setConfirmServerCopy] = useState(false);
  const [preferences, setPreferences] = useWorkoutPreferences();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [soundError, setSoundError] = useState("");
  const audioReady = useTimerAudioReady();
  const screen = useScreenAwake(Boolean(session?.id && !summary), preferences.keepAwake);
  const current = steps[index];
  useAndroidBack(() => {
    if (summary || error || !loading && !steps.length) onExit();
    else if (!loading) void saveAndExit();
  });
  useEffect(() => {
    if (!isAndroid) return;
    const retry = () => {
      if (syncRef.current?.getStatus() === "login") setActionError("");
      syncRef.current?.resumeAfterAccess();
    };
    window.addEventListener(ACCESS_RESTORED, retry);
    return () => window.removeEventListener(ACCESS_RESTORED, retry);
  }, []);

  useEffect(() => {
    if (syncState.status !== "storage") return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [syncState.status]);

  function applyCheckpoint(checkpoint: Checkpoint) {
    const nextIndex = Math.min(checkpoint.index, Math.max(0, stepsRef.current.length - 1));
    const step = stepsRef.current[nextIndex];
    const draft = checkpoint.draft?.index === nextIndex ? checkpoint.draft : null;
    setIndex(nextIndex);
    setDone(checkpoint.done || {});
    setTestValue(step?.kind === "test" ? draft?.testValue ?? "" : "");
    setMaxSetValue(step?.isMax ? draft?.maxSetValue ?? step.minimumReps ?? step.reps ?? "" : "");
    const left = secondsRemaining(checkpoint.restUntil);
    setRestUntil(left > 0 ? checkpoint.restUntil : null);
    setRestLeft(left);
    setMode(left > 0 ? "rest" : "work");
  }

  function acknowledged(job: SaveJob, result: any) {
    if (job.kind === "complete") {
      setDone(job.checkpoint.done);
      const serverItems = new Map(safeArray(result?.summary?.items).map((item: any) => [item.exercise, item]));
      setSummary({ ...(result?.summary || {}), items: summarize(job.checkpoint.done).map((item: any) => ({
        ...item, nextPlan: serverItems.get(item.exercise)?.nextPlan || null,
      })) });
    } else if (job.kind === "advance" || job.kind === "rest") applyCheckpoint(job.checkpoint);
    else if (job.kind === "exit") onExit();
  }

  useEffect(() => {
    let alive = true;
    async function initialize() {
      // Replay an unacknowledged completion before asking for a new session.
      const pending = resumableWorkout(tabAccount);
      const data = pending ? { session: { id: pending.sessionId, payload: { items: pending.items } } }
        : await api("/api/workout-session/start", { method: "POST", body: JSON.stringify({}) });
      if (!alive) return;
        const s = data.session;
        if (!s) {
          setSteps([]);
          return;
        }
        const payload = typeof s.payload_json === "string" ? JSON.parse(s.payload_json || "{}") : (s.payload || {});
        const progress = typeof s.progress_json === "string" ? JSON.parse(s.progress_json || "{}") : (s.progress || {});
        const items = normalizeItems(payload.items || data.today || []);
        const currentIndex = Number(s.current_step_index ?? progress.currentStepIndex ?? 0);
        const cached = readWorkoutCache(s.id, tabAccount);
        const useCache = cached?.index === currentIndex && Date.parse(cached.savedAt) > Date.parse(progress.savedAt || "1970-01-01");
        const savedRestUntil = (useCache ? cached.restUntil : progress.restUntil) || null;
        const checkpoint: Checkpoint = pending || {
          sessionId: s.id, index: currentIndex, done: progress.done || {},
          draft: useCache ? cached.draft : progress.draft || null,
          restUntil: savedRestUntil, items, savedAt: progress.savedAt || new Date().toISOString(),
        };
        stepsRef.current = buildSteps(items);
        itemsRef.current = items;
        setSession(s);
        setSteps(stepsRef.current);
        applyCheckpoint(checkpoint);
        setWasResumed(Boolean(Object.keys(checkpoint.done).length || checkpoint.draft || checkpoint.restUntil));
        syncRef.current = new WorkoutSync(checkpoint, pending?.revision ?? s.revision ?? 0, pending?.queue || [], api,
          (state) => { if (alive) setSyncState(state); },
          (job, result) => { if (alive) acknowledged(job, result); }, tabAccount);
    }
    initialize().catch((err) => { if (alive) setError(err?.message || "Nie udalo sie rozpoczac treningu."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; syncRef.current?.dispose(); };
  }, []);

  useEffect(() => {
    if (mode !== "rest" || !restUntil) return;
    function synchronize() {
      const left = secondsRemaining(restUntil);
      setRestLeft(left);
      if (!left) { setRestUntil(null); setMode("work"); }
    }
    synchronize();
    const id = window.setInterval(synchronize, 250);
    document.addEventListener("visibilitychange", synchronize);
    window.addEventListener("pageshow", synchronize);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", synchronize);
      window.removeEventListener("pageshow", synchronize);
    };
  }, [mode, restUntil]);

  useEffect(() => {
    if (!restUntil || mode !== "rest") return;
    const cancel = scheduleTimerSignal(restUntil, preferences);
    return () => cancel(secondsRemaining(restUntil) === 0);
  }, [restUntil, mode, preferences.sound, preferences.volume]);

  useEffect(() => {
    if (!session?.id || !current || summary || syncRef.current?.hasCommand()) return;
    const draft = current.kind === "test"
      ? { index, testValue }
      : current.kind === "set" && current.isMax
        ? { index, maxSetValue }
        : null;
    syncRef.current?.checkpoint(makeCheckpoint(index, done, draft, restUntil));
  }, [session?.id, index, current?.kind, current?.isMax, testValue, maxSetValue, restUntil, mode, action, summary]);

  function summarize(nextDone: Record<number, any>) {
    const grouped: Record<string, any> = {};
    for (const entry of Object.values(nextDone) as any[]) {
      const key = entry.exercise;
      if (!grouped[key]) {
        grouped[key] = {
          exercise: key,
          displayName: entry.displayName || key,
          kind: entry.kind,
          values: [],
          success: true,
        };
      }
      grouped[key].values.push(Number(entry.value || 0));
      grouped[key].success = grouped[key].success && entry.success !== false;
    }
    return Object.values(grouped).map((item: any) => ({
      ...item,
      total: item.values.reduce((sum: number, value: number) => sum + value, 0),
    }));
  }

  function makeCheckpoint(nextIndex = index, nextDone = done, draft: any = null, nextRestUntil: string | null = restUntil): Checkpoint {
    return { sessionId: session.id, index: nextIndex, done: nextDone, draft, restUntil: nextRestUntil,
      items: itemsRef.current, savedAt: new Date().toISOString() };
  }

  async function completeWorkout(nextDone = done) {
    setAction("completing");
    setActionError("");
    try {
      await syncRef.current?.enqueue("complete", makeCheckpoint(steps.length, nextDone, null, null));
    } catch (err: any) {
      if (syncRef.current?.getStatus() === "storage") setActionError(err?.message);
    } finally {
      setAction("");
    }
  }

  async function finishStep(success = true, actualValue?: number) {
    if (!current || action || syncRef.current?.hasCommand()) return;
    void prepareTimerAudio();
    const value = actualValue !== undefined
      ? actualValue
      : current.kind === "test"
        ? Number(testValue || 0)
        : current.isMax
          ? Number(maxSetValue || current.minimumReps || current.reps || 0)
          : current.reps;
    const minimum = Number(current.minimumReps || current.reps || 0);
    const effectiveSuccess = success && !(current.kind === "set" && current.isMax && value < minimum);
    const nextDone = { ...done, [index]: { ...current, success: effectiveSuccess, value, completedAt: new Date().toISOString() } };
    if (index >= steps.length - 1) {
      await completeWorkout(nextDone);
      return;
    }

    const nextIndex = index + 1;
    const shouldRest = current.kind === "set" && effectiveSuccess && (current.restSeconds || 0) > 0;
    const nextRestUntil = shouldRest
      ? new Date(Date.now() + Number(current.restSeconds || 60) * 1000).toISOString()
      : null;
    setAction("saving");
    setActionError("");
    try {
      await syncRef.current?.enqueue("advance", makeCheckpoint(nextIndex, nextDone, null, nextRestUntil));
    } catch (err: any) {
      if (syncRef.current?.getStatus() === "storage") setActionError(err?.message);
    } finally {
      setAction("");
    }
  }

  async function skipRest() {
    if (action || syncRef.current?.hasCommand()) return;
    setAction("saving");
    setActionError("");
    try {
      await syncRef.current?.enqueue("rest", makeCheckpoint(index, done, null, null));
    } catch (err: any) {
      if (syncRef.current?.getStatus() === "storage") setActionError(err?.message);
    } finally { setAction(""); }
  }

  async function testSound() {
    setSoundError("");
    if (!await prepareTimerAudio()) {
      setSoundError("Przegladarka zablokowala dzwiek. Sprawdz jej ustawienia.");
      return;
    }
    scheduleTimerSignal(new Date().toISOString(), preferences);
  }

  async function restoreSignal() {
    setSoundError("");
    if (!await prepareTimerAudio()) setSoundError("Przegladarka zablokowala dzwiek. Sprawdz jej ustawienia.");
  }

  async function saveAndExit() {
    if (action) return;
    if (syncRef.current?.hasCommand()) { onExit(); return; }
    const draft = current?.kind === "test"
      ? { index, testValue }
      : current?.kind === "set" && current.isMax
        ? { index, maxSetValue }
        : null;
    setAction("saving");
    setActionError("");
    try {
      const saved = syncRef.current?.enqueue("exit", makeCheckpoint(index, done, draft));
      if (!navigator.onLine) {
        void saved?.catch(() => undefined);
        if (syncRef.current?.getStatus() !== "storage") onExit();
      } else await saved;
    } catch (err: any) {
      setActionError(err?.message || "Nie udalo sie zapisac treningu.");
    } finally {
      setAction("");
    }
  }

  async function abandon() {
    if (action || syncRef.current?.hasCommand()) return;
    setAction("abandoning");
    setActionError("");
    try {
      await api("/api/workout-session/abandon", { method: "POST", body: JSON.stringify({ session_id: session?.id }) });
      if (session?.id) localStorage.removeItem(workoutCacheKey(session.id));
      syncRef.current?.clear();
      onExit();
    } catch (err: any) {
      setConfirmAbandon(false);
      setActionError(err?.message || "Nie udalo sie porzucic treningu.");
    } finally {
      setAction("");
    }
  }
  if (loading) return <Box className="workout-shell"><Center h="100vh"><Text c="var(--training-text)">Ladowanie treningu...</Text></Center></Box>;
  if (error) return <Box className="workout-shell"><Container py="xl"><Card><Title order={2}>Nie udalo sie uruchomic treningu</Title><Text>{error}</Text><Button mt="md" onClick={onExit}>Wroc</Button></Card></Container></Box>;
  if (!steps.length) return <Box className="workout-shell"><Container py="xl"><Card><Title order={2}>Brak treningu do wykonania</Title><Button mt="md" onClick={onExit}>Wroc</Button></Card></Container></Box>;
  if (summary) return (
    <Box className="workout-shell">
      <Container size="sm" py="xl">
        <Stack gap="md">
          <ThemeIcon size={56} radius="md"><IconCheck size={32} /></ThemeIcon>
          <Group justify="space-between" align="flex-start">
            <Box>
              <Title c="var(--training-text)">Trening zapisany</Title>
              <Text c="dimmed">Wyniki i dalszy plan zostaly zapisane.</Text>
            </Box>
            {summary.backupVerified && <Badge color="teal" size="lg">Backup OK</Badge>}
          </Group>
          {safeArray(summary.items).map((item: any) => (
            <Card key={item.exercise} radius="md" p="lg" bg="var(--training-surface)" style={{ border: "1px solid var(--training-border)" }}>
              <Stack gap="sm">
                <Group justify="space-between" align="flex-start">
                  <Box>
                    <Text c="var(--training-text)" fw={900}>{item.displayName}</Text>
                    <Text c="dimmed">{item.kind === "test" ? `Test MAX: ${item.values[0]}` : `Serie: ${item.values.join(", ")}`}</Text>
                  </Box>
                  {item.kind !== "test" && (item.success
                    ? <Badge color="teal" size="lg">Razem {item.total}</Badge>
                    : <Badge color="orange" size="lg">Cykl od dnia 1</Badge>)}
                </Group>
                {item.nextPlan && (
                  <Box pt="sm" style={{ borderTop: "1px solid var(--training-border)" }}>
                    <Text c="var(--training-accent)" fw={900}>
                      {item.nextPlan.pendingTest
                        ? `Nastepnie test MAX - ${formatAppDate(item.nextPlan.nextAvailableOn)}`
                        : `${item.success ? "Nastepnie" : "Powrot do"} dnia ${item.nextPlan.dayIndex} - ${formatAppDate(item.nextPlan.nextAvailableOn)}`}
                    </Text>
                    <Text c="dimmed" size="sm">{item.nextPlan.reason}</Text>
                  </Box>
                )}
              </Stack>
            </Card>
          ))}
          {summary.backupWarning && <Text c="var(--training-orange)">Trening zapisany, ale dodatkowy backup po treningu wymaga sprawdzenia.</Text>}
          <Button size="lg" onClick={onExit} leftSection={<IconArrowRight size={20} />}>Wroc do panelu</Button>
        </Stack>
      </Container>
    </Box>
  );

  const doneCount = Object.keys(done).length;
  const blocked = Boolean(action) || syncState.pendingCommand || ["conflict", "login"].includes(syncState.status);
  const saveLabel = {
    saved: "Zapisano na serwerze", local: "Zapisano lokalnie", saving: "Zapisywanie...",
    offline: "Offline - zapis lokalny", retry: "Zapis czeka na polaczenie",
    conflict: "Zapis wymaga sprawdzenia", login: "Zaloguj sie ponownie", storage: "Brak lokalnego zapisu",
  }[syncState.status];
  const exitLabel = syncState.pendingCommand ? "Wyjdz z zapisem lokalnym" : "Zapisz i wyjdz";

  return (
    <Box className="workout-shell">
      <Modal opened={confirmServerCopy} onClose={() => setConfirmServerCopy(false)} title="Wczytac zapis serwera?" centered>
        <Text>Ta sesja ma inny zapis na serwerze. Lokalna kopia zostanie zachowana osobno, a trening otworzysz ponownie z aktualnego zapisu.</Text>
        <Group justify="flex-end" mt="lg">
          <Button variant="subtle" onClick={() => setConfirmServerCopy(false)}>Wroc</Button>
          <Button onClick={() => {
            try { syncRef.current?.archiveAndClear(); onExit(); }
            catch { setActionError("Nie udalo sie zachowac kopii. Nie zamykaj tej karty."); }
          }}>Wczytaj zapis serwera</Button>
        </Group>
      </Modal>
      <Modal opened={settingsOpen} onClose={() => setSettingsOpen(false)} title="Ustawienia treningu" centered>
        <Stack gap="lg">
          <ThemeSettings compact />
          <Switch label="Sygnal na koniec przerwy" checked={preferences.sound} onChange={(event) => {
            void prepareTimerAudio();
            setPreferences({ ...preferences, sound: event.currentTarget.checked });
          }} />
          <Box>
            <Text size="sm" mb="xs">Glosnosc: {preferences.volume}%</Text>
            <Slider thumbLabel="Glosnosc sygnalu" value={preferences.volume} onChange={(volume) => setPreferences({ ...preferences, volume })} disabled={!preferences.sound} />
          </Box>
          <Button variant="light" leftSection={<IconVolume size={18} />} disabled={!preferences.sound || !preferences.volume} onClick={testSound}>Odsluchaj sygnal</Button>
          {soundError && <Text c="var(--training-negative)" size="sm" role="alert">{soundError}</Text>}
          <Switch label="Utrzymuj wlaczony ekran" checked={preferences.keepAwake && screen.supported} disabled={!screen.supported} onChange={(event) => setPreferences({ ...preferences, keepAwake: event.currentTarget.checked })} />
          <Text size="sm" c="dimmed" role="status">{screen.status}</Text>
        </Stack>
      </Modal>
      <Modal opened={confirmAbandon} onClose={() => setConfirmAbandon(false)} title="Porzucic trening?" centered>
        <Text c="dimmed">Postep tej sesji zostanie usuniety. Historia i plan nie zostana zmienione.</Text>
        <Group justify="flex-end" mt="lg">
          <Button variant="subtle" color="gray" onClick={() => setConfirmAbandon(false)} disabled={Boolean(action)}>Wroc</Button>
          <Button color="red" onClick={abandon} loading={action === "abandoning"}>Porzuc trening</Button>
        </Group>
      </Modal>
      <Modal opened={confirmFailure} onClose={() => setConfirmFailure(false)} title="Zapisz rzeczywisty wynik" centered>
        <Stack>
          <Text c="dimmed">Ile poprawnych powtorzen udalo Ci sie wykonac w tej serii?</Text>
          <NumberInput
            label="Wykonane powtorzenia"
            value={failureValue}
            onChange={setFailureValue}
            min={0}
            inputMode="numeric"
            allowDecimal={false}
            size="lg"
            autoFocus
          />
          <Group justify="flex-end">
            <Button variant="subtle" color="gray" onClick={() => setConfirmFailure(false)} disabled={Boolean(action)}>Wroc</Button>
            <Button
              color="orange"
              disabled={failureValue === "" || blocked}
              onClick={() => {
                const value = Number(failureValue);
                setConfirmFailure(false);
                setFailureValue("");
                void finishStep(false, value);
              }}
            >
              Zapisz wynik
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Box className="workout-container">
        <Group className="workout-heading" justify="space-between" mb="lg">
            <Box>
              <Title order={1} c="var(--training-text)">Trening w toku</Title>
              <Text c="dimmed">{doneCount} / {steps.length} zakonczone</Text>
              {wasResumed && <Badge mt={6} color="blue" variant="light">Wznowiony</Badge>}
            </Box>
          <Group gap="xs">
            <ControlTooltip label={preferences.sound && preferences.volume ? "Wycisz sygnal" : "Wlacz sygnal"}>
              <ActionIcon size={44} variant="light" aria-label={preferences.sound && preferences.volume ? "Wycisz sygnal" : "Wlacz sygnal"} onClick={() => {
                void prepareTimerAudio();
                setPreferences({ ...preferences, sound: !(preferences.sound && preferences.volume), volume: preferences.volume || 70 });
              }}>{preferences.sound && preferences.volume ? <IconVolume size={22} /> : <IconVolumeOff size={22} />}</ActionIcon>
            </ControlTooltip>
            <ControlTooltip label="Ustawienia treningu">
              <ActionIcon size={44} variant="light" aria-label="Ustawienia treningu" onClick={() => { void prepareTimerAudio(); setSettingsOpen(true); }}><IconSettings size={22} /></ActionIcon>
            </ControlTooltip>
            <ControlTooltip label="Porzuc trening">
              <ActionIcon size={44} color="red" variant="light" aria-label="Porzuc trening" onClick={() => setConfirmAbandon(true)} disabled={blocked}><IconX size={22} /></ActionIcon>
            </ControlTooltip>
          </Group>
        </Group>
        <Progress className="session-progress" value={steps.length ? doneCount / steps.length * 100 : 0} aria-label="Postęp sesji" mb="lg" size={4} />
        <Box className="workout-sync" mb="md" role="status" aria-live="polite">
          <Group gap="sm">
            <Badge color={syncState.status === "saved" ? "teal" : "orange"} variant="light">{saveLabel}</Badge>
            {["retry", "offline"].includes(syncState.status) && <Button size="xs" variant="light" leftSection={<IconRefresh size={16} />} onClick={() => syncRef.current?.retry()}>Ponow zapis</Button>}
            {syncState.status === "conflict" && <Button size="xs" variant="light" onClick={() => setConfirmServerCopy(true)}>Sprawdz zapis</Button>}
            {syncState.status === "login" && <Button size="xs" variant="light" onClick={onExit}>Wroc do logowania</Button>}
          </Group>
          {syncState.pendingCommand && <Text size="sm" c="dimmed" mt="xs">Wynik jest zachowany lokalnie. Nastepny krok pojawi sie po potwierdzeniu zapisu.</Text>}
          {syncState.status === "storage" && <Text size="sm" c="var(--training-negative)" mt="xs">Nie zamykaj tej karty. Przegladarka nie moze zachowac wynikow lokalnie.</Text>}
        </Box>
        {actionError && <Text c="var(--training-negative)" mb="md">{actionError}</Text>}
        <Grid gutter="md">
          <Grid.Col span={{ base: 12, md: 8 }}>
            <Card className="workout-stage" radius="md" p="xl" bg="var(--training-surface)" style={{ border: "1px solid var(--training-border)" }}>
              {mode === "rest" ? (
                <Center mih={360}>
                  <Stack align="center" gap="xs">
                    <Text className="workout-rest-heading">Przerwa</Text>
                    <div className="timer-number" role="timer" aria-label="Pozostaly czas przerwy">{Math.floor(restLeft / 60)}:{String(restLeft % 60).padStart(2, "0")}</div>
                    <Text c="dimmed" ta="center">Nastepnie: {current.displayName}, {current.kind === "test" ? "test MAX" : `seria ${current.setNumber} z ${current.totalSets}`}</Text>
                    {preferences.sound && preferences.volume > 0 && !audioReady && <Button variant="light" color="orange" leftSection={<IconVolume size={18} />} onClick={restoreSignal}>Przywroc sygnal</Button>}
                    {soundError && <Text c="var(--training-negative)" size="sm" ta="center" role="alert">{soundError}</Text>}
                    <Button size="lg" variant="light" mt="md" loading={action === "saving"} disabled={blocked} onClick={skipRest} leftSection={<IconArrowRight size={18} />}>Pomin przerwe</Button>
                    <Button variant="subtle" color="gray" size="lg" onClick={saveAndExit} disabled={Boolean(action)}>{exitLabel}</Button>
                  </Stack>
                </Center>
              ) : (
                <Stack gap="lg" className="workout-focus">
                  <Text className="current-exercise" c="var(--training-text)">{current.displayName}</Text>
                  {current.kind === "test" ? (
                    <>
                      <Title c="var(--training-text)" size={rem(54)}>Test</Title>
                      <Text c="dimmed" size="lg">Wpisz maksymalna liczbe poprawnych powtorzen.</Text>
                      <TestReference reference={current.testReference} exercise={current.displayName} inverted />
                      <NumberInput disabled={blocked} w={260} maw="100%" size="lg" inputMode="numeric" allowDecimal={false} label="Wynik" value={testValue} onChange={setTestValue} min={0} styles={{ label: { color: "var(--training-muted)" } }} />
                    </>
                  ) : current.isMax ? (
                    <>
                      <Title c="var(--training-text)" size={rem(54)}>MAX</Title>
                      <Text c="dimmed" size="lg">Zrob ile dasz rade. Minimum: {current.minimumReps || current.reps} powtorzen.</Text>
                      <NumberInput
                        w={260}
                        maw="100%"
                        size="lg"
                        inputMode="numeric"
                        allowDecimal={false}
                        label="Ile zrobiles?"
                        value={maxSetValue}
                        disabled={blocked}
                        onChange={setMaxSetValue}
                        min={0}
                        placeholder={String(current.minimumReps || current.reps || "")}
                        styles={{ label: { color: "var(--training-muted)" } }}
                      />
                    </>
                  ) : (
                    <>
                      <div className="rep-target"><div className="set-number">{current.reps}</div></div>
                      <Text c="dimmed" size="sm">powtorzen, seria {current.setNumber} z {current.totalSets}</Text>
                    </>
                  )}
                  <Group className="workout-actions">
                    <Button size="lg" onClick={() => finishStep(true)} loading={action === "saving" || action === "completing"} disabled={blocked || (current.kind === "test" && !testValue) || (current.kind === "set" && current.isMax && !maxSetValue)} leftSection={<IconCheck size={20} />}>
                      {index >= steps.length - 1 ? "Zakoncz trening" : current.isMax ? "Zapisz wynik" : "Zrobione"}
                    </Button>
                    {current.kind === "set" && <Button size="lg" variant="light" onClick={() => { setFailureValue(""); setConfirmFailure(true); }} disabled={blocked} leftSection={<IconPlayerPause size={20} />}>Nie dalem rady</Button>}
                    <Button size="lg" variant="subtle" color="gray" onClick={saveAndExit} loading={action === "saving"} disabled={Boolean(action)}>{exitLabel}</Button>
                  </Group>
                </Stack>
              )}
            </Card>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 4 }}>
            <Card className="workout-queue-card" radius="md" p="md" bg="var(--training-surface)" style={{ border: "1px solid var(--training-border)" }}>
              <Text tt="uppercase" fw={900} c="dimmed" size="xs" mb="sm">Kolejka</Text>
              <Stack gap={0} className="workout-queue">
                {steps.map((step, i) => (
                  <Box key={i} className="queue-row" aria-current={i === index ? "step" : undefined} p="sm" bg={i === index ? "var(--training-active-row)" : "transparent"}>
                    <Group justify="space-between" wrap="nowrap">
                      <Box style={{ minWidth: 0 }}>
                        <Text c={done[i] ? "dimmed" : "var(--training-text)"} fw={i === index ? 900 : 700}>{step.displayName}</Text>
                        <Text size="xs" c="dimmed">{step.kind === "test" ? "Test MAX" : `Seria ${step.setNumber} z ${step.totalSets}`}</Text>
                      </Box>
                      {done[i] ? <Group gap={4} wrap="nowrap" c="dimmed"><IconCheck size={16} /><Text size="sm">{done[i].value}</Text></Group> : <Badge style={{ flexShrink: 0 }} color={step.kind === "test" ? "blue" : "sport"} variant={i === index ? "filled" : "light"}>{step.kind === "test" ? "MAX" : step.isMax ? `MAX min. ${step.reps}` : step.reps}</Badge>}
                    </Group>
                  </Box>
                ))}
              </Stack>
            </Card>
          </Grid.Col>
        </Grid>
      </Box>
    </Box>
  );
}

const EventsTable = React.memo(function EventsTable({ endpoint, title, revision, active, onSaved }: { endpoint: string; title: string; revision: number; active: boolean; onSaved: () => void }) {
  const { data, error, loading } = useTabResource(api, endpoint, revision, active);
  const rows = safeArray(data?.items || data?.events || data?.tests || data);
  const [editing, setEditing] = useState<number | null>(null);
  const showSets = endpoint !== "/api/tests";
  return (
    <Card withBorder radius="md" shadow="sm" p="lg" className="panel-fade">
      <Group mb="md">
        <ThemeIcon variant="light"><IconHistory size={20} /></ThemeIcon>
        <Title order={2}>{title}</Title>
      </Group>
      {active && editing !== null && <ViewBoundary><Suspense fallback={<Modal opened title="Popraw wynik" onClose={() => setEditing(null)}><ViewLoading /></Modal>}><HistoryCorrection eventId={editing} api={api} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onSaved(); }} /></Suspense></ViewBoundary>}
      {error ? <Text role="alert" c="var(--training-negative)">{error}</Text> : loading ? <Loader size="sm" /> : !rows.length ? <Text c="dimmed">Brak zapisow.</Text> : (
        <Table.ScrollContainer minWidth={showSets ? 720 : 540}>
        <Table striped highlightOnHover>
          <Table.Thead>
            <Table.Tr><Table.Th>Data</Table.Th><Table.Th>Cwiczenie</Table.Th><Table.Th>Typ</Table.Th><Table.Th>Wynik</Table.Th>{showSets && <Table.Th>Serie</Table.Th>}<Table.Th w={52} aria-label="Korekta" /></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r, i) => (
              <Table.Tr key={r.id || i}>
                <Table.Td>{r.event_date || r.date || r.created_at}</Table.Td>
                <Table.Td>{r.displayName || r.exercise}{r.correctionCount > 0 && <Text size="xs" c="dimmed">Korekt: {r.correctionCount}</Text>}</Table.Td>
                <Table.Td>{r.type || "-"}</Table.Td>
                <Table.Td>{r.measured_reps ?? r.value ?? "-"}</Table.Td>
                {showSets && <Table.Td>{Array.isArray(r.setsDisplay || r.sets) ? (r.setsDisplay || r.sets).join(", ") : (r.sets_json || r.sets || "-")}</Table.Td>}
                <Table.Td>{r.id && r.version && ["test", "workout"].includes(r.type) && <ControlTooltip label="Popraw wynik"><ActionIcon variant="light" size={36} aria-label={`Popraw wynik ${r.id}`} onClick={() => setEditing(r.id)}><IconPencil size={18} /></ActionIcon></ControlTooltip>}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  );
});


function backupDate(value?: string) {
  if (!value) return "brak danych";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short" });
}

function BackupsView({ revision, active }: { revision: number; active: boolean }) {
  const { data, error: loadError, loading, retry } = useTabResource(api, "/api/backups", revision, active);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<any>(null);
  const alive = useRef(true);
  async function load() { retry(); }
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function run(name: string, task: () => Promise<void>) {
    if (busy) return;
    setBusy(name); setError(""); setChecked(null);
    try { await task(); }
    catch (err: any) {
      if (alive.current) setError(["SESSION_EXPIRED", "ACCESS_EXPIRED"].includes(err?.message)
        ? "Sesja wygasla. Odswiez strone i zaloguj sie ponownie." : err?.message || "Operacja nie powiodla sie.");
      if (alive.current && err?.status === 409) await load().catch(() => undefined);
    } finally { if (alive.current) setBusy(""); }
  }
  const items = safeArray(data?.items);
  const latest = items[0];
  const labels: Record<string, string> = { daily: "Dzienna", manual: "Reczna", "before-workout-complete": "Przed treningiem", "after-workout-complete": "Po treningu", "before-history-correction": "Przed korekta historii", "before-profile-change": "Przed zmiana profilu", "before-measurement-change": "Przed zapisem pomiaru", "before-account-change": "Przed zmiana konta" };
  async function downloadItem(item: any) {
    const blob = await api(`/api/backups/${item.id}/download`, {}, true);
    if (isAndroid) {
      await saveAndroidFile(blob, `training-app-${item.createdAt.slice(0, 10)}-${item.id}.db`);
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url;
    link.download = `training-app-${item.createdAt.slice(0, 10)}-${item.id}.db`;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <Stack gap="lg">
    <Group justify="space-between">
      <Title order={2}>Kopie bezpieczenstwa</Title>
      <Group gap="xs">
      {latest && <ControlTooltip label="Pobierz najnowsza kopie"><ActionIcon size={40} variant="light" aria-label="Pobierz najnowsza kopie" loading={busy === `download-${latest.id}`} disabled={Boolean(busy) || Boolean(latest.checkError)} onClick={() => run(`download-${latest.id}`, () => downloadItem(latest))}><IconDownload size={20} /></ActionIcon></ControlTooltip>}
      <Button leftSection={<IconDatabaseExport size={18} />} loading={busy === "create"} disabled={Boolean(busy)} onClick={() => run("create", async () => {
        await api("/api/backups/create", { method: "POST", body: "{}" }); await load();
      })}>Utworz kopie</Button>
      </Group>
    </Group>
    {error && <Text c="var(--training-negative)" role="alert">{error}</Text>}
    {loadError && <Stack><Text c="var(--training-negative)" role="alert">{loadError}</Text><Button variant="light" leftSection={<IconRefresh size={18} />} onClick={retry} w="fit-content">Ponow</Button></Stack>}
    {data?.schedule?.last_error && <Text c="var(--training-negative)" role="alert">{data.schedule.last_error}</Text>}
    {checked && <Box role="status"><Text fw={700} c="var(--training-accent)">Odtwarzanie sprawdzone</Text><Text size="sm">Treningi i testy: {checked.counts.training_events}. Plany: {checked.counts.exercise_state}. Sesje: {checked.counts.workout_sessions}.</Text></Box>}
    {!data ? loading && <Text c="dimmed">Ladowanie kopii...</Text> : <>
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <Card withBorder radius="md"><Text size="sm" c="dimmed">Codzienna kopia</Text><Text fw={700}>{data.dailyEnabled ? "Aktywna" : "Wylaczona"}</Text><Text size="sm">{backupDate(data.schedule?.last_success_at)}</Text></Card>
        <Card withBorder radius="md"><Text size="sm" c="dimmed">Ostatnia kopia</Text><Text fw={700}>{backupDate(latest?.createdAt)}</Text><Text size="sm">{items.length} dostepnych na Lenovo</Text></Card>
        <Card withBorder radius="md"><Text size="sm" c="dimmed">Przechowywanie nowych kopii</Text><Text fw={700}>{data.dailyKeep} dziennych + {data.recentKeep} roboczych</Text><Text size="sm">Starsze kopie zachowane</Text></Card>
      </SimpleGrid>
      {items.length ? <Table.ScrollContainer minWidth={580}>
        <Table striped highlightOnHover verticalSpacing="sm">
          <Table.Thead><Table.Tr><Table.Th>Data</Table.Th><Table.Th>Rodzaj</Table.Th><Table.Th>Rozmiar</Table.Th><Table.Th>Odtwarzanie</Table.Th><Table.Th>Akcje</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>{items.map((item: any) => <Table.Tr key={item.id}>
            <Table.Td>{backupDate(item.createdAt)}</Table.Td>
            <Table.Td>{labels[item.reason] || "Starsza kopia"}</Table.Td>
            <Table.Td>{(item.sizeBytes / 1024).toLocaleString("pl-PL", { maximumFractionDigits: 1 })} KB</Table.Td>
            <Table.Td>{item.checkError ? <Badge color="red" variant="light">Uszkodzona</Badge> : item.restoreCheckedAt ? <><Badge color="teal" variant="light">Sprawdzone</Badge><Text size="xs" c="dimmed">{backupDate(item.restoreCheckedAt)}</Text></> : <Badge color="gray" variant="light">Niesprawdzone</Badge>}</Table.Td>
            <Table.Td><Group gap="xs" wrap="nowrap">
              <ControlTooltip label="Pobierz kopie"><ActionIcon variant="light" size={40} aria-label={`Pobierz kopie ${item.id}`} loading={busy === `download-${item.id}`} disabled={Boolean(busy) || Boolean(item.checkError)} onClick={() => run(`download-${item.id}`, () => downloadItem(item))}><IconDownload size={20} /></ActionIcon></ControlTooltip>
              <ControlTooltip label="Sprawdz odtwarzanie"><ActionIcon variant="light" color="blue" size={40} aria-label={`Sprawdz odtwarzanie kopii ${item.id}`} loading={busy === `check-${item.id}`} disabled={Boolean(busy)} onClick={() => run(`check-${item.id}`, async () => {
                const report = await api(`/api/backups/${item.id}/check`, { method: "POST", body: "{}" });
                await load(); if (alive.current) setChecked(report);
              })}><IconCheck size={20} /></ActionIcon></ControlTooltip>
            </Group></Table.Td>
          </Table.Tr>)}</Table.Tbody>
        </Table>
      </Table.ScrollContainer> : <Text c="dimmed">Brak dostepnych kopii.</Text>}
    </>}
  </Stack>;
}

function App() {
  const desktopNavigation = useMediaQuery("(min-width: 751px)");
  const [logged, setLogged] = useState(Boolean(getToken()));
  const [tab, setTab] = useState<string>("today");
  const [visited, setVisited] = useState<string[]>(["today"]);
  const [dashboard, setDashboard] = useState<Dashboard>({});
  const [workout, setWorkout] = useState(false);
  const [startupError, setStartupError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const [weightFocus, setWeightFocus] = useState(0);
  const [historyNotice, setHistoryNotice] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileTab, setProfileTab] = useState<"profile" | "measurements">("profile");
  const [userProfile, setUserProfile] = useState<any>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState("");
  const profileRequest = useRef<AbortController | null>(null);
  const dashboardRequest = useRef<AbortController | null>(null);
  const UserIcon = avatarIcons[userProfile?.avatar || "user"] || avatarIcons.user;
  const acceptProfile = useCallback((profile: any) => {
    profileRequest.current?.abort();
    setUserProfile(profile); setProfileLoading(false); setProfileError("");
  }, []);
  const loadProfile = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    profileRequest.current?.abort();
    const controller = new AbortController();
    profileRequest.current = controller;
    setProfileLoading(true); setProfileError("");
    try {
      const profile = await api("/api/profile", { signal: controller.signal, cache: "no-store" });
      if (profileRequest.current === controller && !controller.signal.aborted && getToken() === token) acceptProfile(profile);
    } catch (err: any) {
      if (controller.signal.aborted || profileRequest.current !== controller || getToken() && getToken() !== token) return;
      setProfileError(["SESSION_EXPIRED", "ACCESS_EXPIRED"].includes(err?.message) ? "Sesja wygasla. Zaloguj sie ponownie." : err?.message || "Nie udalo sie pobrac pomiarow.");
      throw err;
    } finally { if (profileRequest.current === controller) setProfileLoading(false); }
  }, [acceptProfile]);
  const load = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    dashboardRequest.current?.abort();
    const controller = new AbortController();
    dashboardRequest.current = controller;
    setStartupError("");
    try {
      const data = await api("/api/dashboard", { signal: controller.signal, cache: "no-store" });
      if (dashboardRequest.current === controller && getToken() === token) setDashboard(data || {});
    } catch (err: any) {
      if (controller.signal.aborted || dashboardRequest.current !== controller || getToken() && getToken() !== token) return;
      if (err?.message === "SESSION_EXPIRED") {
        setLogged(false);
        return;
      }
      setStartupError(err?.message || "Nie udalo sie pobrac pulpitu.");
    }
  }, []);

  const historySaved = useCallback(() => {
    setHistoryRevision((revision) => revision + 1);
    setHistoryNotice("Korekta zapisana. Biezacy plan pozostaje bez zmian.");
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    setHistoryRevision((value) => value + 1);
    return Promise.all([load(), loadProfile().catch(() => undefined)]).then(() => undefined);
  }, [load, loadProfile]);

  useEffect(() => {
    if (logged) void load();
    else { setVisited(["today"]); setTab("today"); setDashboard({}); setUserProfile(null); setHistoryNotice(""); }
    return () => { dashboardRequest.current?.abort(); };
  }, [logged, load]);
  useEffect(() => {
    if (logged) void loadProfile().catch(() => undefined);
    return () => { profileRequest.current?.abort(); };
  }, [logged, loadProfile]);

  useEffect(() => {
    if (!logged || workout) return;
    let day = warsawDay();
    let hiddenAt = 0;
    const updateDay = () => {
      const current = warsawDay();
      if (document.visibilityState === "visible" && current !== day) { day = current; void refresh(); }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (warsawDay() !== day || hiddenAt && Date.now() - hiddenAt >= 60000) {
        day = warsawDay(); hiddenAt = 0; void refresh();
      }
    };
    const timer = window.setInterval(updateDay, 60000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [logged, workout, refresh]);

  function navigate(next: string) {
    setTab(next);
    setVisited((current) => current.includes(next) ? current : [...current, next]);
  }
  const isResults = ["progress", "analytics", "tests"].includes(tab);
  useAndroidBack(() => {
    if (profileOpen) setProfileOpen(false);
    else if (tab !== "today") navigate("today");
    else minimizeAndroid();
  }, !workout);
  useAndroidResume(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  useEffect(() => {
    if (!isAndroid || !logged || workout) return;
    const restored = () => { void refresh(); };
    window.addEventListener(ACCESS_RESTORED, restored);
    return () => window.removeEventListener(ACCESS_RESTORED, restored);
  }, [logged, workout, refresh]);

  if (!logged) return <Login onLogin={() => setLogged(true)} />;
  if (workout) return <Workout onExit={() => { setVisited(["today"]); setTab("today"); setWorkout(false); void refresh(); }} />;

  return (
    <Tabs orientation={desktopNavigation ? "vertical" : "horizontal"} value={isResults ? "results" : tab} onChange={(value) => navigate(value === "results" ? "progress" : value || "today")} className="application-tabs">
    <AppShell header={{ height: 68 }} padding={0} className="training-shell">
      <nav className="app-navigation" aria-label="Nawigacja główna">
        <div className="nav-label eyebrow">TWÓJ TRENING</div>
        <Tabs.List className="primary-navigation">
          <Tabs.Tab value="today" leftSection={<IconBarbell size={21} />}>Dzisiaj</Tabs.Tab>
          <Tabs.Tab value="plan" leftSection={<IconCalendarStats size={21} />}>Plan</Tabs.Tab>
          <Tabs.Tab value="results" leftSection={<IconTrendingUp size={21} />}>Wyniki</Tabs.Tab>
          <Tabs.Tab value="history" leftSection={<IconHistory size={21} />}>Historia</Tabs.Tab>
        </Tabs.List>
        <div className="nav-bottom"><Button variant="subtle" className="settings-link" leftSection={<IconSettings size={20} />} onClick={() => navigate("backups")} data-active={tab === "backups" || undefined}>Ustawienia</Button></div>
      </nav>
      <AppShell.Header>
        <div className="header-content">
          <Group h="100%" justify="space-between" wrap="nowrap" gap={8}>
            <Group gap={8} wrap="nowrap">
              <Text className="brand-name">training<span className="brand-dot">.</span></Text>
            </Group>
            <Group className="header-actions" gap={2} wrap="nowrap">
              <ActionIcon variant="subtle" size="lg" aria-label="Ustawienia i kopie" onClick={() => navigate("backups")}><IconSettings size={20} /></ActionIcon>
              <ControlTooltip label={userProfile?.displayName || userProfile?.username || "Moj profil"}><ActionIcon variant="light" color={userProfile?.avatarColor || "teal"} size="lg" aria-label="Moj profil" onClick={() => { setProfileTab("profile"); setProfileOpen(true); }}><UserIcon size={20} /></ActionIcon></ControlTooltip>
              <ActionIcon variant="subtle" size="lg" onClick={() => void refresh()} aria-label="Odswiez"><IconRefresh size={20} /></ActionIcon>
              <ActionIcon variant="subtle" size="lg" color="red" onClick={() => { void api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => undefined); localStorage.removeItem(TOKEN_KEY); setProfileOpen(false); setLogged(false); }} aria-label="Wyloguj"><IconLogout size={20} /></ActionIcon>
            </Group>
          </Group>
        </div>
      </AppShell.Header>
      <AppShell.Main>
        {profileOpen && <ViewBoundary><Suspense fallback={<Modal opened title="Moj profil" onClose={() => setProfileOpen(false)}><ViewLoading /></Modal>}><UserProfile api={api} initialTab={profileTab} onClose={() => setProfileOpen(false)} onSaved={acceptProfile} onMeasurementSaved={() => setMeasurementRevision((value) => value + 1)} onSecuritySaved={(result) => {
          try { localStorage.setItem(TOKEN_KEY, result.access_token); localStorage.setItem("training_username", result.profile.username); }
          catch { localStorage.removeItem(TOKEN_KEY); setProfileOpen(false); setLogged(false); throw new Error("Dane konta zmienione. Zaloguj sie ponownie nowymi danymi."); }
          acceptProfile(result.profile);
        }} /></Suspense></ViewBoundary>}
        <div className="app-content">
          {startupError && <Card withBorder mb="md"><Text c="var(--training-negative)">{startupError}</Text></Card>}
          {historyNotice && <Group role="status" mb="md" justify="space-between"><Text size="sm" c="var(--training-accent)">{historyNotice}</Text><ActionIcon variant="subtle" aria-label="Zamknij potwierdzenie" onClick={() => setHistoryNotice("")}><IconX size={18} /></ActionIcon></Group>}
          {tab === "backups" && <header className="page-heading"><div><Text className="eyebrow">TWOJE DANE</Text><Title order={1}>Ustawienia i kopie.</Title><Text c="dimmed" mt="sm">Zarządzaj kopiami. Profil i konto znajdziesz pod ikoną użytkownika.</Text></div></header>}
            <Tabs.Panel value="today" aria-label="Dzisiaj"><TodayView onResults={() => navigate("progress")} dashboard={dashboard} reload={refresh} startWorkout={() => { void prepareTimerAudio(); setWorkout(true); }}
              weightForm={<DailyWeight api={api} profile={userProfile} loading={profileLoading} loadError={profileError} reload={loadProfile}
                onSaved={(profile) => { acceptProfile(profile); setMeasurementRevision((value) => value + 1); }}
                onHistory={() => { setVisited((current) => current.includes("analytics") ? current : [...current, "analytics"]); setTab("analytics"); setWeightFocus((value) => value + 1); }} />} /></Tabs.Panel>
            <Tabs.Panel value="plan" aria-label="Plan">{visited.includes("plan") && <ViewBoundary><Suspense fallback={<ViewLoading />}><PlanView api={api} revision={historyRevision} active={tab === "plan"} onToday={() => navigate("today")} /></Suspense></ViewBoundary>}</Tabs.Panel>
            <Tabs.Panel value="history" aria-label="Historia">{visited.includes("history") && <EventsTable revision={historyRevision} active={tab === "history"} endpoint="/api/history" title="Historia" onSaved={historySaved} />}</Tabs.Panel>
            <Tabs.Panel value="results" aria-label="Wyniki">
              <header className="page-heading"><Title order={1}>Twoje wyniki</Title></header>
              <Tabs value={tab} onChange={(value) => navigate(value || "progress")}>
                <Tabs.List className="results-navigation" mb="xl" aria-label="Widoki wyników">
                  <Tabs.Tab value="progress">Postęp</Tabs.Tab>
                  <Tabs.Tab value="analytics">Analityka</Tabs.Tab>
                  <Tabs.Tab value="tests">Testy MAX</Tabs.Tab>
                </Tabs.List>
            <Tabs.Panel value="progress" aria-label="Postep">{visited.includes("progress") && <ViewBoundary><Suspense fallback={<ViewLoading />}><ProgressView api={api} revision={historyRevision} active={tab === "progress"} /></Suspense></ViewBoundary>}</Tabs.Panel>
            <Tabs.Panel value="analytics" aria-label="Analityka">{visited.includes("analytics") && <ViewBoundary><Suspense fallback={<ViewLoading />}><AnalyticsView api={api} revision={historyRevision + measurementRevision} active={tab === "analytics"} focusWeight={weightFocus} onWeightEdit={() => { setProfileTab("measurements"); setProfileOpen(true); }} /></Suspense></ViewBoundary>}</Tabs.Panel>
            <Tabs.Panel value="tests" aria-label="Testy">{visited.includes("tests") && <EventsTable revision={historyRevision} active={tab === "tests"} endpoint="/api/tests" title="Testy" onSaved={historySaved} />}</Tabs.Panel>
              </Tabs>
            </Tabs.Panel>
            <Tabs.Panel value="backups" aria-label="Kopie"><section className="appearance-settings"><ThemeSettings /></section>{visited.includes("backups") && <BackupsView revision={historyRevision} active={tab === "backups"} />}</Tabs.Panel>
        </div>
      </AppShell.Main>
    </AppShell>
    </Tabs>
  );
}

function Root() {
  return (
    <MantineProvider defaultColorScheme="light" colorSchemeManager={trainingColorSchemeManager} theme={{
      variantColorResolver: (input) => {
        const resolved = defaultVariantColorsResolver(input);
        const color = input.color || input.theme.primaryColor;
        const statusColor = ({ teal: "positive", green: "positive", blue: "blue", orange: "orange", yellow: "orange", grape: "purple", violet: "purple" } as Record<string, string>)[color];
        if (input.variant === "light" && statusColor) return {
          ...resolved, color: `var(--training-${statusColor})`,
          background: `var(--training-${statusColor}-surface)`, hover: `var(--training-${statusColor}-surface)`,
        };
        if (color === "sport") {
          if (input.variant === "filled") return { ...resolved, background: "var(--training-brand)", hover: "var(--training-brand-hover)", color: "var(--training-filled-sport-ink)" };
          if (input.variant === "light") return { ...resolved, background: "var(--training-accent-surface)", hover: "var(--training-accent-hover)", color: "var(--training-accent)" };
          if (["subtle", "transparent", "outline"].includes(input.variant)) return { ...resolved, color: "var(--training-accent)" };
        }
        return input.variant === "filled" && input.theme.colors[color]
          ? { ...resolved, color: `var(--training-filled-${color}-ink, var(--training-filled-ink))` }
          : resolved;
      },
      primaryColor: "sport", primaryShade: { light: 8, dark: 4 }, autoContrast: true, defaultRadius: "md",
      fontFamily: "Manrope, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      headings: { fontFamily: "inherit", fontWeight: "700" },
      colors: { dark: ["#f3f3ee", "#d9ddda", "#b9bdb9", "#818984", "#555e59", "#383f3b", "#2c3034", "#222529", "#1c1f22", "#17191c"], sport: ["#fff5ef", "#ffe8dc", "#ffd0b8", "#ffb18a", "#ff7848", "#f15d31", "#d44920", "#bf3815", "#9c2d12", "#7c250f"] },
      components: {
        // Mantine needs an explicit color to apply the resolver's filled background.
        Button: { defaultProps: { color: "sport", fw: 650, autoContrast: true } },
        ActionIcon: { defaultProps: { color: "sport" } },
        ThemeIcon: { defaultProps: { color: "sport" } },
        Card: { defaultProps: { shadow: "none" } },
      },
    }}>
      <ThemeMetadata />
      <NativeAccess />
      <App />
    </MantineProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
