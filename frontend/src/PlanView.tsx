import React, { useRef, useState } from "react";
import { Badge, Box, Button, Center, Loader, Progress, Text, Title } from "@mantine/core";
import { IconArrowRight, IconBarbell, IconCheck, IconChevronRight, IconClock, IconRefresh, IconTargetArrow } from "@tabler/icons-react";
import { formatAppDate, warsawDay } from "./appDate";
import { ReadApi, useTabResource } from "./useTabResource";
import { MaxReference, TestReference } from "./TestReference";

type PlanItem = {
  exercise: string;
  displayName: string;
  cycle?: string;
  dayIndex?: number;
  cycleDays?: number;
  nextAvailableOn?: string;
  overdueDays?: number;
  daysUntil?: number;
  pendingTest?: boolean;
  failureStreak?: number;
  status?: string;
  statusLabel?: string;
  reason?: string;
  sets?: number[];
  restSeconds?: number;
  scheduleLabel?: string;
  lastEvent?: { date: string; type: string; success: boolean } | null;
  testReference?: MaxReference;
};

const statusColor = (item: PlanItem) => item.status === "overdue" ? "orange" : item.pendingTest ? "grape" : "sport";
const stepName = (item: PlanItem) => item.pendingTest ? "Test MAX" : item.dayIndex ? `Dzień ${item.dayIndex}${item.cycleDays ? ` z ${item.cycleDays}` : ""}` : "Trening";
const firstTest = (item: PlanItem) => Boolean(item.pendingTest && !item.lastEvent && !item.testReference?.lastTest);
const cycleLabel = (item: PlanItem) => item.cycle && !firstTest(item) ? `Cykl ${item.cycle}` : "Cykl ustalany po teście";
const validDate = (value?: string) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)));
const dateLabel = (value?: string) => validDate(value) ? formatAppDate(value) : "Termin nieustalony";
const restExerciseNames: Record<string, string> = { pushups: "pompek", pullups: "podciągania", squats: "przysiadów", abs: "brzuszków" };

function restTitle(item: PlanItem) {
  const exercise = restExerciseNames[item.exercise];
  return exercise ? `Odpoczynek od ${exercise}` : `Odpoczynek · ${item.displayName}`;
}

function restNextStep(item: PlanItem) {
  if (!validDate(item.nextAvailableOn)) return item.pendingTest ? "Termin testu MAX do ustalenia" : "Termin treningu do ustalenia";
  const step = item.pendingTest ? "Test MAX" : "Trening";
  return `${step} od ${dateLabel(item.nextAvailableOn)}`;
}

function NextStep({ item }: { item: PlanItem }) {
  const finalDay = item.cycleDays && item.dayIndex && item.dayIndex >= item.cycleDays;
  return <ol className="plan-steps" aria-label={`Kolejność kroków: ${item.displayName}`}>
    <li className="plan-step-current"><IconTargetArrow size={17} /><div><strong>Do wykonania: {stepName(item)}</strong><span>{item.pendingTest ? "Jedna seria. Zapisz rzeczywistą liczbę powtórzeń." : "Wykonaj zaplanowane serie i zapisz wynik ostatniej."}</span></div></li>
    <li><IconChevronRight size={17} /><div><strong>{item.pendingTest ? "Po teście: nowy cykl" : finalDay ? "Po zaliczeniu: test MAX" : item.dayIndex ? `Po zaliczeniu: dzień ${item.dayIndex + 1}` : "Po zaliczeniu: kolejny krok"}</strong><span>{item.pendingTest ? "Program zostanie dobrany do nowego wyniku MAX." : finalDay ? "Najpierw wymagany odpoczynek, potem jedna seria MAX." : "Termin pojawi się po zakończeniu treningu i wymaganej przerwie."}</span></div></li>
  </ol>;
}

export function PlanView({ api, revision = 0, active = true, onToday }: { api: ReadApi; revision?: number; active?: boolean; onToday: () => void }) {
  const { data, error, loading, retry } = useTabResource(api, "/api/plan", revision, active);
  const [selected, setSelected] = useState<string | null>(null);
  const detail = useRef<HTMLElement>(null);
  const items: PlanItem[] = Array.isArray(data?.items) ? data.items : [];
  const today = data?.date || warsawDay();
  const current = items.find((item) => item.exercise === selected) || items[0];
  const currentResting = current?.status === "rest";
  const sorted = [...items].sort((a, b) => (validDate(a.nextAvailableOn) ? a.nextAvailableOn! : "9999").localeCompare(validDate(b.nextAvailableOn) ? b.nextAvailableOn! : "9999"));
  const groups = new Map<string, PlanItem[]>();
  const restingItems = sorted.filter((item) => item.status === "rest");
  for (const item of sorted) {
    if (item.status === "rest") continue;
    const key = !validDate(item.nextAvailableOn) ? "unknown" : item.nextAvailableOn! < today ? "waiting" : item.nextAvailableOn!;
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  if (restingItems.length) groups.set("rest", restingItems);
  const available = items.filter((item) => ["ready", "test_due", "overdue"].includes(item.status || ""));
  const total = current?.cycleDays || 0;
  const completedCycle = Boolean(current?.pendingTest && current.lastEvent?.type === "workout" && current.lastEvent.success);
  const showCycleProgress = total > 0 && (!current?.pendingTest || completedCycle);
  const reason = current && firstTest(current) ? "Zacznij od testu MAX. Dobierzemy program do rzeczywistego wyniku." : current?.reason;
  const completed = current?.pendingTest ? total : Math.max(0, Math.min(total, (current?.dayIndex || 1) - 1));

  function select(item: PlanItem) {
    setSelected(item.exercise);
    // Move focus only after an explicit choice, never on background refresh.
    requestAnimationFrame(() => {
      detail.current?.focus({ preventScroll: true });
      if (window.matchMedia("(max-width: 1100px)").matches) detail.current?.scrollIntoView({ block: "start" });
    });
  }

  if (error) return <div className="view-message"><Text c="var(--training-negative)" role="alert">{error}</Text><Button variant="light" leftSection={<IconRefresh size={18} />} onClick={retry}>Ponow</Button></div>;
  if (loading) return <Center mih={260} role="status" aria-label="Wczytywanie planu"><Loader size="sm" /></Center>;

  return <div className="plan-view panel-fade">
    <header className="page-heading"><div><Title order={1}>Plan treningowy</Title><Text c="dimmed" mt="sm" size="sm">Każde ćwiczenie ma własny rytm. Zobacz, co czeka Cię dalej.</Text></div><Text className="plan-as-of" size="xs" c="dimmed">Stan na {dateLabel(today)}</Text></header>
    {!items.length ? <section className="empty-session"><IconBarbell size={28} /><div><Title order={2} size={20}>Brak ustalonego planu</Title><Text c="dimmed" size="sm" mt="xs">Sprawdź ekran Dzisiaj. Plan ćwiczenia pojawi się po ustaleniu programu.</Text><Button variant="light" mt="md" onClick={onToday}>Przejdź do Dzisiaj</Button></div></section> : <>
      <div className="plan-overview" aria-label="Podsumowanie planu"><div><span>Dostępne ćwiczenia</span><strong>{available.length}<small> / {items.length}</small></strong></div><div><span>W regeneracji</span><strong>{restingItems.length}</strong></div><div><span>Dostępne testy MAX</span><strong>{available.filter((item) => item.pendingTest).length}</strong></div></div>
      <div className="plan-layout">
        <section className="plan-timeline" aria-label="Najbliższe kroki ćwiczeń">
          <div className="section-heading"><Title order={2} size={21}>Najbliższe kroki</Title><Text size="xs" c="dimmed">Ćwiczeń: {items.length}</Text></div>
          <Text size="xs" c="dimmed" mb="xl">To terminy dostępności. Ćwiczenia na wspólną sesję znajdziesz w Dzisiaj.</Text>
          {[...groups.entries()].map(([date, entries]) => <section key={date} className="plan-date-group" aria-label={date === "rest" ? "Odpoczynek" : date === "waiting" ? "Czeka na wykonanie" : date === "unknown" ? "Bez ustalonego terminu" : `Dostępne od ${date}`}>
            <div className="plan-date-heading"><span className={`timeline-dot ${date === "rest" ? "timeline-dot-rest" : date === "waiting" ? "timeline-dot-waiting" : ""}`} /><div><Text fw={650} size="sm">{date === "rest" ? "Odpoczynek" : date === "waiting" ? "Czeka na wykonanie" : date === "unknown" ? "Termin do ustalenia" : date === today ? "Dostępne dzisiaj" : `Od ${dateLabel(date)}`}</Text>{date === today && <Text c="dimmed" size="xs">{dateLabel(date)}</Text>}</div></div>
            <div className="plan-date-items">{entries.map((item) => {
              const isResting = item.status === "rest";
              return <button type="button" className="plan-event" key={item.exercise} data-selected={item.exercise === current?.exercise || undefined} data-resting={isResting || undefined} data-exercise={item.exercise} aria-label={`Szczegóły planu: ${item.displayName}${isResting ? ", odpoczynek" : ""}`} aria-pressed={item.exercise === current?.exercise} aria-controls="exercise-plan-detail" onClick={() => select(item)}>
                <span className="plan-event-icon">{isResting ? <IconClock size={21} /> : item.pendingTest ? <IconTargetArrow size={21} /> : <IconBarbell size={21} />}</span>
                <span className="plan-event-copy">
                  <strong>{isResting ? restTitle(item) : item.displayName}</strong>
                  <span>{isResting ? restNextStep(item) : `${stepName(item)}${item.cycle && !firstTest(item) ? ` · Cykl ${item.cycle}` : ""}`}</span>
                  {!isResting && date === "waiting" && <span className="waiting-since">Czeka od {dateLabel(item.nextAvailableOn)}</span>}
                </span>
                <span className="plan-event-status">
                  {!isResting && <Badge color={statusColor(item)} variant="light" size="sm">{item.statusLabel || "Do wykonania"}</Badge>}
                  <IconChevronRight size={17} />
                </span>
              </button>;
            })}</div>
          </section>)}
          <div className="plan-timeline-note"><IconClock size={17} /><Text size="xs" c="dimmed">Dalsze terminy liczymy od rzeczywistego ukończenia treningu. Przerwa nie przesuwa Cię automatycznie do kolejnego dnia.</Text></div>
        </section>
        {current && <section ref={detail} tabIndex={-1} id="exercise-plan-detail" className="plan-detail" aria-label={`Plan: ${current.displayName}`}>
          <div className="section-heading"><span className="eyebrow">TWÓJ PROGRAM</span>{!currentResting && <Badge color={statusColor(current)} variant="light">{current.statusLabel || "Plan"}</Badge>}</div>
          <Title order={2} size={29}>{currentResting ? restTitle(current) : current.displayName}</Title>
          <Text size="sm" c="dimmed" mt={6}>{cycleLabel(current)}{!currentResting && ` · ${stepName(current)}`}</Text>
          {currentResting && <Text className="plan-rest-message" size="sm" mt="md">Dziś bez tego ćwiczenia. {restNextStep(current)}.</Text>}
          {showCycleProgress && <div className="cycle-progress"><div><Text size="xs" c="dimmed">Ukończone dni cyklu</Text><Text size="xs" fw={650}>{completed} / {total}</Text></div><Progress value={completed / total * 100} size={5} aria-label={`Ukończone dni cyklu: ${completed} z ${total}`} /><div className="cycle-days" aria-label="Etapy cyklu">{Array.from({ length: Math.min(total, 60) }, (_, i) => <span key={i} data-done={i < completed || undefined} data-current={!current.pendingTest && i + 1 === current.dayIndex || undefined} aria-current={!current.pendingTest && i + 1 === current.dayIndex ? "step" : undefined}>{i < completed ? <IconCheck size={12} /> : i + 1}</span>)}</div></div>}
          {(current.failureStreak || 0) > 0 && <Text className="plan-restart" size="sm">Powtórka cyklu po nieudanym treningu.</Text>}
          {!currentResting && <>
            <div className="plan-prescription"><Text className="eyebrow" mb="md">{current.pendingTest ? "DO WYKONANIA" : "SERIE NA NASTĘPNY TRENING"}</Text>{current.pendingTest ? <><span className="set-chip set-chip-max">1 × MAX</span><Box mt="lg"><TestReference reference={current.testReference} exercise={current.displayName} /></Box></> : current.sets?.length ? <><div className="plan-sets">{current.sets.map((reps, index) => <span className={`set-chip ${index === current.sets!.length - 1 ? "set-chip-max" : ""}`} key={index}>{index === current.sets!.length - 1 ? `${reps}+` : reps}</span>)}</div><Text size="xs" c="dimmed" mt="sm">Ostatnia seria MAX, minimum {current.sets[current.sets.length - 1]} powtórzeń.{current.restSeconds ? ` Przerwy: ${current.restSeconds} s.` : ""}</Text></> : <Text size="sm" c="dimmed">Serie zostaną ustalone po teście.</Text>}</div>
            <NextStep item={current} />
            {reason && <Text className="plan-reason" size="sm">{reason}</Text>}
          </>}
          <div className="plan-last-event"><Text size="xs" c="dimmed">Ostatni zapis</Text><Text size="sm">{current.lastEvent ? `${dateLabel(current.lastEvent.date)} · ${current.lastEvent.type === "test" ? "Test MAX" : current.lastEvent.type === "workout" ? "Trening" : "Wpis w historii"}` : "Brak zapisu"}</Text></div>
          {!currentResting && <Button fullWidth mt="lg" variant="light" rightSection={<IconArrowRight size={17} />} onClick={onToday}>Przejdź do dzisiejszej sesji</Button>}
        </section>}
      </div>
    </>}
  </div>;
}
