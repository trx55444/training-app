import React, { useEffect, useRef, useState } from "react";
import { Accordion, Badge, Box, Button, Group, Select, Text, Title } from "@mantine/core";
import { IconArrowLeft, IconArrowUpRight, IconChartLine, IconTrophy } from "@tabler/icons-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatAppDate } from "./appDate";
import { changeLabel, number, ProgressData, ProgressItem } from "./progressData";

const dateTick = (value: number) => new Date(value).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "UTC" });
const shortDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("pl-PL");

export function ExerciseDetail({ item, model, items, active, onBack, onSelect }: {
  item: ProgressItem; model: ProgressData; items: ProgressItem[]; active: boolean; onBack: () => void; onSelect: (exercise: string) => void;
}) {
  const { points, last, previous, record, goal, change } = model;
  const display = item.displayName || item.exercise;
  const testCountForm = new Intl.PluralRules("pl").select(points.length);
  const testLabel = testCountForm === "one" ? "test MAX" : testCountForm === "few" ? "testy MAX" : "testów MAX";
  const [limit, setLimit] = useState(10);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { setLimit(10); title.current?.focus({ preventScroll: true }); }, [item.exercise]);
  const dates = [...new Set(points.map((entry) => entry.timestamp))];
  const domain: [number | string, number | string] = dates.length === 1 ? [dates[0] - 86400000, dates[0] + 86400000] : ["dataMin", "dataMax"];
  const history = points.map((entry, index) => ({ ...entry, change: index > 0 ? entry.value - points[index - 1].value : null })).reverse();

  return <section className="exercise-detail panel-fade" aria-label={`Szczegóły: ${display}`}>
    <div className="exercise-detail-toolbar"><Button variant="subtle" leftSection={<IconArrowLeft size={17} />} onClick={onBack}>Wszystkie ćwiczenia</Button><Select aria-label="Wybierz ćwiczenie" value={item.exercise} allowDeselect={false} data={items.map((entry) => ({ value: entry.exercise, label: entry.displayName || entry.exercise }))} onChange={(value) => { if (value) onSelect(value); }} /></div>
    <header className="exercise-detail-heading"><div><Text className="eyebrow">TWÓJ POSTĘP W ĆWICZENIU</Text><Title order={2} ref={title} tabIndex={-1}>{display}</Title></div><Badge variant="light" color="sport">{points.length} {testLabel}</Badge></header>
    <div className="exercise-detail-metrics">
      <div className="exercise-latest"><Text size="xs" c="dimmed">Ostatni test MAX</Text><Text className="exercise-detail-value">{last ? `${number(last.value)} / ${goal || "?"}` : "Brak testu"}</Text><Text size="xs" c="dimmed">{last ? formatAppDate(last.date) : "Zapisz pierwszy test, aby zacząć porównywać wyniki."}</Text></div>
      <div><IconTrophy size={19} /><Text size="xs" c="dimmed">Rekord MAX</Text><Text fw={650} size="xl">{record ? `${number(record.value)} powt.` : "Brak"}</Text><Text size="xs" c="dimmed">{record ? formatAppDate(record.date) : "—"}</Text></div>
      <div><IconArrowUpRight size={19} /><Text size="xs" c="dimmed">Od poprzedniego testu</Text><Text fw={650} size="lg" c={change && change.reps > 0 ? "var(--training-accent)" : change && change.reps < 0 ? "var(--training-negative)" : undefined}>{change ? changeLabel(change) : last ? "Brak porównania" : "Brak wyników"}</Text><Text size="xs" c="dimmed">{previous ? `${number(previous.value)} powt. · ${shortDate(previous.date)}` : "Potrzebne są dwa zapisane testy."}</Text></div>
    </div>
    <section className="exercise-chart-section" aria-label={`Wykres MAX: ${display}`}>
      <div className="section-heading"><div><Title order={3} size={19}>Historia Twojego MAX-a</Title><Text size="xs" c="dimmed" mt={5}>Rzeczywiste testy i odstępy między datami.</Text></div><IconChartLine size={21} /></div>
      {points.length > 0 && active ? <Box className="exercise-detail-chart" role="img" aria-label={`Testy MAX: ${display}. ${points.map((entry) => `${entry.date}: ${entry.value}`).join("; ")}`}>
        <ResponsiveContainer><LineChart data={points} margin={{ top: 20, right: 20, bottom: 8, left: 0 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="timestamp" type="number" domain={domain} ticks={dates} tickFormatter={dateTick} minTickGap={32} interval="preserveStartEnd" tick={{ fontSize: 11 }} /><YAxis width={36} allowDecimals={false} domain={[0, "auto"]} tick={{ fontSize: 11 }} /><Tooltip labelFormatter={(label) => dateTick(Number(label))} formatter={(value) => [value, "Powtorzenia"]} contentStyle={{ borderRadius: 6 }} /><Line type="linear" dataKey="value" stroke="var(--training-accent)" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} isAnimationActive={false} /></LineChart></ResponsiveContainer>
      </Box> : !points.length ? <div className="exercise-no-tests"><IconChartLine size={32} /><Text c="dimmed">Brak testow MAX</Text><Text size="sm" c="dimmed">Pierwszy zapisany test wyznaczy Twój punkt startowy.</Text></div> : null}
      {points.length === 1 && <Text size="xs" c="dimmed">Jeden test daje punkt odniesienia. Kolejny pozwoli pokazać zmianę.</Text>}
    </section>
    <div className="exercise-detail-bottom">
      <section className="test-history" aria-label={`Historia testów: ${display}`}><div className="section-heading"><Title order={3} size={19}>Zapisane testy</Title><Text size="xs" c="dimmed">Od najnowszego</Text></div>{history.length ? <><table><thead><tr><th>Data</th><th>MAX</th><th>Zmiana</th></tr></thead><tbody>{history.slice(0, limit).map((entry, index) => <tr key={`${entry.date}-${entry.id ?? index}`}><td>{shortDate(entry.date)}</td><td>{number(entry.value)} <span>powt.</span></td><td className={entry.change !== null && entry.change > 0 ? "positive" : entry.change !== null && entry.change < 0 ? "negative" : ""}>{entry.change === null ? "—" : `${entry.change > 0 ? "+" : ""}${number(entry.change)}`}</td></tr>)}</tbody></table><Text size="xs" c="dimmed" mt="sm">Zmiana względem poprzedniego zapisanego testu.</Text>{history.length > limit && <Button variant="light" mt="md" onClick={() => setLimit((value) => value + 10)}>Pokaż kolejne 10 testów</Button>}</> : <Text size="sm" c="dimmed">Brak zapisanych testów tego ćwiczenia.</Text>}</section>
      <aside className="exercise-goal"><span className="eyebrow">TWÓJ KIERUNEK</span><Title order={3} size={22}>{goal > 0 ? `${number(goal)} powtórzeń` : "Cel nieustalony"}</Title><Text size="sm" c="dimmed">{goal > 0 && last ? last.value >= goal ? "Ostatni test potwierdza osiągnięcie celu." : `Do celu brakuje ${number(goal - last.value)} powtórzeń w jednej serii MAX.` : "Wynik testu pokaże, gdzie jesteś względem celu programu."}</Text>
        <Accordion className="forecast-accordion" variant="default"><Accordion.Item value="forecast"><Accordion.Control>Prognoza do celu</Accordion.Control><Accordion.Panel><Text size="xs" c="dimmed" mb="md">Orientacyjny trend z testów MAX.</Text><Box><Text size="sm" c="dimmed">Ostatnie tempo</Text><Text fw={650} size="sm">{item.forecast ? item.forecast.perWeek === null ? "Brak pomiaru tempa" : `${number(item.forecast.perWeek)} powt. / tydz.` : item.speed ?? "brak danych"}</Text>{(item.forecast?.sampleCount || 0) > 0 && <Text size="xs" c="dimmed" mt={4}>Testow z roznych dni: {item.forecast!.sampleCount}</Text>}</Box><Box mt="md"><Text size="sm" c="dimmed">ETA do celu</Text>{item.forecast?.status === "estimated" && item.forecast.date ? <><Text fw={650} size="sm">Ok. {formatAppDate(item.forecast.date)}</Text><Text size="xs" c="dimmed">Za ok. {number(item.forecast.weeksRemaining!)} tyg.</Text><Text size="xs" c="dimmed" mt="xs">{item.forecast.message}</Text></> : <Text fw={600} size="sm">{item.forecast?.message ?? item.eta ?? "brak danych"}</Text>}</Box></Accordion.Panel></Accordion.Item></Accordion>
      </aside>
    </div>
  </section>;
}
