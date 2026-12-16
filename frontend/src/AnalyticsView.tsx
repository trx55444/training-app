import React, { useEffect, useRef, useState } from "react";
import { ActionIcon, Badge, Box, Button, Group, Loader, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, TextInput, Title, Tooltip } from "@mantine/core";
import { IconChevronLeft, IconChevronRight, IconCheck, IconRefresh, IconBarbell, IconActivityHeartbeat, IconFileDownload } from "@tabler/icons-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { warsawDay } from "./appDate";
import { ReadApi, useTabResource } from "./useTabResource";

const exercises = [{ key: "pushups", name: "Pompki", color: "var(--training-accent)" }, { key: "pullups", name: "Podciaganie", color: "var(--training-blue)" }, { key: "squats", name: "Przysiady", color: "var(--training-orange)" }, { key: "abs", name: "Brzuszki", color: "var(--training-purple)" }];
const months = ["Styczen", "Luty", "Marzec", "Kwiecien", "Maj", "Czerwiec", "Lipiec", "Sierpien", "Wrzesien", "Pazdziernik", "Listopad", "Grudzien"];
const fmt = (value: any) => value === null || value === undefined ? "-" : Number(value).toLocaleString("pl-PL", { maximumFractionDigits: 1 });
const dateObject = (value: string) => new Date(value + "T12:00:00");
const dateLabel = (value: string) => dateObject(value).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric" });
function monthKeys(start: string, end: string) {
  const result: string[] = [];
  let year = Number(start.slice(0, 4)), month = Number(start.slice(5, 7));
  while (`${year}-${String(month).padStart(2, "0")}` <= end.slice(0, 7)) {
    result.push(`${year}-${String(month).padStart(2, "0")}`);
    if (++month === 13) { year++; month = 1; }
  }
  return result;
}
const monthLabel = (value: string) => `${months[Number(value.slice(5)) - 1]} ${value.slice(0, 4)}`;
const statusLabel = (day: any) => day?.workout && day?.test ? "Trening i test" : day?.workout ? "Trening" : day?.test ? "Test" : "Brak zapisu";
const signed = (value: number) => `${value > 0 ? "+" : ""}${fmt(value)}`;

function Comparison({ summary, unit, weight = false }: { summary: any; unit: string; weight?: boolean }) {
  if (!summary?.last) return <Text c="dimmed">{weight ? "Brak pomiarow wagi w tym okresie." : "Brak wynikow testu MAX w tym okresie."}</Text>;
  if (summary.change === null) return <Stack gap={4}><Text fw={700}>{fmt(summary.last.value)} {unit}</Text><Text size="xs" c="dimmed">{dateLabel(summary.last.date)}</Text><Text size="sm" c="dimmed">{summary.count === 1 ? (weight ? "Jeden pomiar" : "Jeden test MAX") : "Testy z jednego dnia"}</Text></Stack>;
  return <Stack gap="sm"><SimpleGrid cols={2}>
    {[{ label: "Pierwszy", point: summary.first }, { label: "Ostatni", point: summary.last }].map(({ label, point }) => <Box key={label}><Text size="xs" c="dimmed">{label}</Text><Text fw={700}>{fmt(point.value)} {unit}</Text><Text size="xs" c="dimmed">{dateLabel(point.date)}</Text></Box>)}
  </SimpleGrid><Text size="lg" fw={700} c={weight || summary.change === 0 ? undefined : summary.change > 0 ? "var(--training-accent)" : "var(--training-negative)"}>Zmiana: {signed(summary.change)} {unit}</Text></Stack>;
}

export function AnalyticsView({ api, revision = 0, active = true, focusWeight = 0, onWeightEdit }: { api: ReadApi; revision?: number; active?: boolean; focusWeight?: number; onWeightEdit?: () => void }) {
  const today = warsawDay();
  const currentYear = Number(today.slice(0, 4));
  const [mode, setMode] = useState("year");
  const [year, setYear] = useState(String(currentYear));
  const [month, setMonth] = useState(today.slice(5, 7));
  const [draft, setDraft] = useState({ start: today.slice(0, 7) + "-01", end: today });
  const [range, setRange] = useState(draft);
  const [years, setYears] = useState<number[]>([currentYear]);
  const [calendarMonth, setCalendarMonth] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [weightLimit, setWeightLimit] = useState(20);
  const weightSection = useRef<HTMLDivElement>(null);
  const focusedWeight = useRef(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const params = new URLSearchParams({ mode });
  if (mode === "range") { params.set("start", range.start); params.set("end", range.end); }
  else { params.set("year", year); if (mode === "month") params.set("month", String(Number(month))); }
  const query = params.toString();
  const { data, loading: busy, error: readError, retry } = useTabResource(api, `/api/analytics?${query}`, revision, active);
  const error = readError === "SESSION_EXPIRED" ? "Sesja wygasla. Zaloguj sie ponownie."
    : readError === "ACCESS_EXPIRED" ? "Sesja dostepu wygasla. Odswiez strone." : readError;
  useEffect(() => {
    setSelected(null);
    setWeightLimit(20);
    if (data) {
      setYears(data.availableYears || [currentYear]);
      setCalendarMonth(data.range?.end.slice(0, 7) || today.slice(0, 7));
    }
  }, [data]);
  useEffect(() => {
    if (active && !busy && data && focusWeight !== focusedWeight.current && weightSection.current) {
      weightSection.current.scrollIntoView({ block: "start" });
      focusedWeight.current = focusWeight;
    }
  }, [active, busy, data, focusWeight]);
  const period = data?.range || { start: `${year}-01-01`, end: today, days: data?.daysElapsed };
  const calendarMonths = data ? monthKeys(period.start, period.end) : [];
  const visibleMonth = calendarMonths.includes(calendarMonth) ? calendarMonth : calendarMonths[calendarMonths.length - 1];
  const monthIndex = calendarMonths.indexOf(visibleMonth);
  const calendarDays = new Map<string, any>((data?.calendarDays || []).map((day: any) => [day.date, day]));
  const selectedDay = selected ? calendarDays.get(selected) : null;
  const availableYears = Array.from(new Set([...years, Number(year), currentYear])).sort((a, b) => b - a);
  const validRange = Boolean(draft.start && draft.end && draft.start >= "1900-01-01" && draft.start <= draft.end && draft.end <= today && (Date.parse(draft.end) - Date.parse(draft.start)) / 86400000 < 3660);
  function chooseMode(value: string) {
    if (value === "month" && year === String(currentYear) && Number(month) > Number(today.slice(5, 7))) setMonth(today.slice(5, 7));
    setMode(value);
  }
  function chooseYear(value: string | null) {
    if (!value) return;
    if (value === String(currentYear) && Number(month) > Number(today.slice(5, 7))) setMonth(today.slice(5, 7));
    setYear(value);
  }
  const calendarYear = Number(visibleMonth?.slice(0, 4)), calendarNumber = Number(visibleMonth?.slice(5));
  const count = visibleMonth ? new Date(calendarYear, calendarNumber, 0).getDate() : 0;
  const offset = visibleMonth ? (new Date(calendarYear, calendarNumber - 1, 1).getDay() + 6) % 7 : 0;
  const weightPoints = (data?.weight?.points || []).map((point: any) => ({ ...point, timestamp: dateObject(point.date).getTime() }));

  async function exportReport() {
    if (!data || busy || exporting) return;
    const snapshot = data;
    setExporting(true);
    setExportError("");
    try {
      const { createTrainingReport, downloadTrainingReport } = await import("./trainingReport");
      const { blob, filename } = await createTrainingReport(snapshot);
      if (mounted.current) await downloadTrainingReport(blob, filename);
    } catch (error: any) {
      if (mounted.current) setExportError(error?.message || "Nie udało się wygenerować raportu. Spróbuj ponownie.");
    } finally {
      if (mounted.current) setExporting(false);
    }
  }

  return <Stack gap="lg" className="panel-fade analytics-view">
    <Box className="analytics-section">
      <Group justify="space-between" mb="md"><Title order={2} size={24}>Analityka</Title><Button variant="light" leftSection={<IconFileDownload size={18} />} loading={exporting} disabled={!data || busy || Boolean(error)} onClick={exportReport}>Pobierz raport PDF</Button></Group>
      <SegmentedControl mb="md" aria-label="Rodzaj okresu" value={mode} onChange={chooseMode} data={[{ value: "month", label: "Miesiac" }, { value: "year", label: "Rok" }, { value: "range", label: "Zakres" }]} />
      {mode !== "range" ? <Group align="flex-end">
        <Select label="Rok" value={year} data={availableYears.map((value) => ({ value: String(value), label: String(value) }))} allowDeselect={false} onChange={chooseYear} w={130} />
        {mode === "month" && <Select label="Miesiac" value={month} allowDeselect={false} w={180} onChange={(value) => { if (value) setMonth(value); }} data={months.map((label, index) => ({ value: String(index + 1).padStart(2, "0"), label, disabled: year === String(currentYear) && index + 1 > Number(today.slice(5, 7)) }))} />}
      </Group> : <Box component="form" onSubmit={(event: React.FormEvent) => { event.preventDefault(); if (validRange) setRange({ ...draft }); }}><Group align="flex-end">
        <TextInput type="date" label="Od" min="1900-01-01" max={today} value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.currentTarget.value })} className="analytics-date" />
        <TextInput type="date" label="Do" min={draft.start || "1900-01-01"} max={today} value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.currentTarget.value })} className="analytics-date" />
        <Button type="submit" leftSection={<IconCheck size={18} />} disabled={!validRange}>Zastosuj</Button>
      </Group></Box>}
      {data && !busy && <Text size="sm" c="dimmed" mt="md">{dateLabel(period.start)} - {dateLabel(period.end)}</Text>}
      {exportError && <Text role="alert" c="var(--training-negative)" size="sm" mt="sm">{exportError}</Text>}
    </Box>
    {busy ? <Group role="status"><Loader size="sm" /><Text>Wczytywanie okresu...</Text></Group> : error ? <Stack><Text role="alert" c="var(--training-negative)">{error}</Text><Button variant="light" leftSection={<IconRefresh size={18} />} onClick={retry} style={{ alignSelf: "flex-start" }}>Sprobuj ponownie</Button></Stack> : data && <>
      <SimpleGrid cols={{ base: 2, sm: 4 }} className="analytics-totals">
        {[{ label: "Dni aktywne", value: `${fmt(data.activeDays)} / ${fmt(period.days)}` }, { label: "Dni treningowe", value: fmt(data.workoutDays) }, { label: "Dni testowe", value: fmt(data.testDays) }, { label: "Zapisane cwiczenia", value: fmt(data.completedExerciseEntries) }].map((item) => <Box key={item.label}><Text size="sm" c="dimmed">{item.label}</Text><Text size="xl" fw={700}>{item.value}</Text></Box>)}
      </SimpleGrid>
      <Box className="analytics-section">
        <Title order={3} size={20} mb="md">Kalendarz aktywnosci</Title>
        <div className="analytics-calendar-layout">
          <Box>
            <Group wrap="nowrap" gap="xs" mb="md">
              <Tooltip label="Poprzedni miesiac"><ActionIcon size={36} variant="light" aria-label="Poprzedni miesiac" disabled={monthIndex <= 0} onClick={() => { setCalendarMonth(calendarMonths[monthIndex - 1]); setSelected(null); }}><IconChevronLeft size={20} /></ActionIcon></Tooltip>
              <Select aria-label="Miesiac kalendarza" value={visibleMonth || null} data={calendarMonths.map((key) => ({ value: key, label: monthLabel(key) }))} allowDeselect={false} onChange={(value) => { if (value) { setCalendarMonth(value); setSelected(null); } }} style={{ flex: 1, minWidth: 0 }} />
              <Tooltip label="Nastepny miesiac"><ActionIcon size={36} variant="light" aria-label="Nastepny miesiac" disabled={monthIndex >= calendarMonths.length - 1} onClick={() => { setCalendarMonth(calendarMonths[monthIndex + 1]); setSelected(null); }}><IconChevronRight size={20} /></ActionIcon></Tooltip>
            </Group>
            <div className="analytics-calendar" role="group" aria-label={`Kalendarz: ${visibleMonth ? monthLabel(visibleMonth) : ""}`}>
              {["Pn", "Wt", "Sr", "Cz", "Pt", "So", "Nd"].map((label) => <div key={label} className="calendar-weekday">{label}</div>)}
              {Array.from({ length: offset }, (_, index) => <div key={`blank-${index}`} />)}
              {Array.from({ length: count }, (_, index) => {
                const date = `${visibleMonth}-${String(index + 1).padStart(2, "0")}`, day = calendarDays.get(date);
                const outside = date < period.start || date > period.end;
                const status = day?.workout && day?.test ? "mixed" : day?.workout ? "workout" : day?.test ? "test" : "empty";
                return <button type="button" key={date} className={`calendar-cell calendar-${status}`} disabled={outside} aria-label={`${date}: ${outside ? "Poza okresem" : statusLabel(day)}`} aria-pressed={selected === date} aria-current={date === data.today ? "date" : undefined} onClick={() => setSelected(date)} title={`${dateLabel(date)}: ${outside ? "Poza okresem" : statusLabel(day)}`}>
                  <span>{index + 1}</span><span className="calendar-symbols" aria-hidden="true">{day?.workout && <IconBarbell size={14} />}{day?.test && <IconActivityHeartbeat size={14} />}</span>
                </button>;
              })}
            </div>
            <Group gap="md" mt="md" className="calendar-legend"><Text size="xs"><span className="legend-square legend-workout" />Trening</Text><Text size="xs"><span className="legend-square legend-test" />Test</Text><Text size="xs"><span className="legend-square legend-empty" />Brak zapisu</Text></Group>
          </Box>
          <Box className="calendar-details" aria-live="polite">
            {selected ? <><Group justify="space-between" mb="md"><Title order={4}>{dateLabel(selected)}</Title><Text size="sm" c="dimmed">{statusLabel(selectedDay)}</Text></Group>
              {selectedDay?.entries?.length ? <Stack gap="md">{selectedDay.entries.map((entry: any) => <Box key={entry.id} className="calendar-entry"><Group justify="space-between" mb={6}><Text fw={700}>{entry.displayName}</Text><Badge variant="light" color={entry.type === "test" ? "blue" : "teal"}>{entry.type === "test" ? "Test MAX" : "Trening"}</Badge></Group>
                {entry.type === "test" ? <Text>{entry.value === null ? "Brak wyniku MAX" : `${fmt(entry.value)} powtorzen MAX`}</Text> : <><Text size="sm">{entry.sets?.length ? entry.sets.map((value: number, index: number) => `${index + 1}: ${fmt(value)}`).join(" | ") : "Brak zapisu serii"}</Text>{entry.missingSquatMax && <Text size="xs" c="dimmed" mt={4}>Brak wyniku 5. serii MAX.</Text>}{entry.success === 0 && <Text size="xs" c="var(--training-negative)" mt={4}>Zapis oznaczony jako nieudany.</Text>}</>}
              </Box>)}</Stack> : <Text c="dimmed">Brak zapisanego treningu ani testu w tym dniu.</Text>}
            </> : <Text c="dimmed">{data.activeDays ? "Nie wybrano dnia." : "Brak zapisanej aktywnosci w tym okresie."}</Text>}
          </Box>
        </div>
      </Box>
      <Box className="analytics-section" role="region" aria-label="Porownanie testow MAX">
        <Title order={3} size={20} mb="md">Zmiana wyniku MAX</Title>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="xl">{exercises.map((exercise) => <Box key={exercise.key} className="analytics-comparison" role="group" aria-label={`Zmiana MAX: ${exercise.name}`}>
          <Text fw={700} mb="sm">{exercise.name}</Text><Comparison summary={data.perExercise?.find((item: any) => item.exercise === exercise.key)?.maxComparison} unit="powt." />
        </Box>)}</SimpleGrid>
      </Box>
      <Box ref={weightSection} className="analytics-section" role="region" aria-label="Waga w wybranym okresie" style={{ scrollMarginTop: 90 }}>
        <Group justify="space-between" mb="md"><Title order={3} size={20}>Waga</Title>{onWeightEdit && <Button variant="light" size="xs" onClick={onWeightEdit}>Edytuj pomiary</Button>}</Group>
        <Text size="sm" c="dimmed" mb="md">Historia i wykres dla okresu wybranego u gory. Dzisiejsza wage wpiszesz w zakladce Dzisiaj.</Text>
        <Comparison summary={data.weight} unit="kg" weight />
        {weightPoints.length > 0 && <Box h={240} mt="lg" role="img" aria-label="Pomiary wagi w wybranym okresie">{active && <ResponsiveContainer><LineChart data={weightPoints} margin={{ top: 8, left: 0, right: 16, bottom: 8 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="timestamp" type="number" domain={weightPoints.length === 1 ? [weightPoints[0].timestamp - 86400000, weightPoints[0].timestamp + 86400000] : ["dataMin", "dataMax"]} tick={{ fontSize: 11 }} minTickGap={40} tickFormatter={(value) => new Date(value).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit" })} /><YAxis width={44} domain={["auto", "auto"]} tick={{ fontSize: 11 }} tickFormatter={fmt} /><ChartTooltip labelFormatter={(value) => new Date(Number(value)).toLocaleDateString("pl-PL")} formatter={(value) => [`${fmt(value)} kg`, "Waga"]} /><Line dataKey="value" name="Waga" type="linear" stroke="var(--training-weight-ink)" strokeWidth={2} dot={{ r: 4 }} isAnimationActive={false} /></LineChart></ResponsiveContainer>}</Box>}
        {weightPoints.length > 0 && <Box mt="lg"><Title order={4} size={16} mb="sm">Historia pomiarow</Title><Table.ScrollContainer minWidth={200}><Table striped><Table.Thead><Table.Tr><Table.Th>Data</Table.Th><Table.Th>Waga (kg)</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{weightPoints.slice().reverse().slice(0, weightLimit).map((point: any) => <Table.Tr key={point.id || point.date}><Table.Td>{dateObject(point.date).toLocaleDateString("pl-PL")}</Table.Td><Table.Td>{fmt(point.value)}</Table.Td></Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>{weightPoints.length > weightLimit && <Button variant="light" mt="sm" onClick={() => setWeightLimit((value) => value + 20)}>Pokaz kolejne 20 pomiarow</Button>}</Box>}
      </Box>
      <Box className="analytics-section">
        <Title order={3} size={20} mb="md">Zapisane powtorzenia tygodniowo</Title>
        {data.perExercise?.some((item: any) => item.workouts > 0) ? <Box h={260} role="img" aria-label="Tygodniowe powtorzenia osobno dla kazdego cwiczenia">{active && <ResponsiveContainer><LineChart data={data.weekly || []} margin={{ top: 8, left: 0, right: 12, bottom: 8 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="date" tick={{ fontSize: 11 }} minTickGap={30} tickFormatter={(value) => dateObject(value).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit" })} /><YAxis width={40} tick={{ fontSize: 11 }} /><ChartTooltip labelFormatter={(value) => `Tydzien od ${dateLabel(String(value))}`} formatter={(value: any, name: string) => [fmt(value), name]} /><Legend wrapperStyle={{ fontSize: 12 }} />{exercises.map((item) => <Line key={item.key} dataKey={item.key} name={item.name} type="linear" stroke={item.color} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />)}</LineChart></ResponsiveContainer>}</Box> : <Text c="dimmed">Brak zapisanych serii treningowych w tym okresie.</Text>}
      </Box>
      <Box className="analytics-section">
        <Title order={3} size={20} mb="md">Podzial na cwiczenia</Title>
        <Table.ScrollContainer minWidth={900}><Table striped highlightOnHover><Table.Thead><Table.Tr>{["Cwiczenie", "Zapisane powt.", "Dni treningowe", "Treningi", "Testy", "Srednio / dzien cw.", "Srednio / trening", "Najlepsza seria", "Najlepszy test MAX"].map((label) => <Table.Th key={label}>{label}</Table.Th>)}</Table.Tr></Table.Thead><Table.Tbody>
          {(data.perExercise || []).map((item: any) => <Table.Tr key={item.exercise}><Table.Td>{item.displayName}{item.incompleteWorkouts > 0 && <Text size="xs" c="dimmed">Niepelne zapisy: {item.incompleteWorkouts}</Text>}</Table.Td>{[item.totalReps, item.trainingDays, item.workouts, item.tests, item.averagePerTrainingDay, item.averagePerWorkout, item.bestSet, item.bestTest].map((value, index) => <Table.Td key={index}>{fmt(value)}</Table.Td>)}</Table.Tr>)}
        </Table.Tbody></Table></Table.ScrollContainer>
      </Box>
    </>}
  </Stack>;
}
