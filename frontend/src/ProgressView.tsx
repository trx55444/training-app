import React, { lazy, Suspense, useState } from "react";
import { Box, Button, Card, Center, Group, Loader, RingProgress, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import { IconArrowRight, IconRefresh } from "@tabler/icons-react";
import { formatAppDate } from "./appDate";
import { ReadApi, useTabResource } from "./useTabResource";
import { changeLabel, number, progressData, ProgressItem } from "./progressData";

const ExerciseDetail = lazy(() => import("./ExerciseDetail").then((module) => ({ default: module.ExerciseDetail })));

export function ProgressView({ api, revision = 0, active = true }: { api: ReadApi; revision?: number; active?: boolean }) {
  const { data, error, loading, retry } = useTabResource(api, "/api/progress", revision, active);
  const [selected, setSelected] = useState<string | null>(null);
  const raw = data?.items || data?.progress || data;
  const items: ProgressItem[] = Array.isArray(raw) ? raw : [];
  const current = items.find((item) => item.exercise === selected);
  if (loading) return <Center mih={240} role="status" aria-label="Wczytywanie postepu"><Loader size="sm" /></Center>;
  if (error) return <Stack><Text c="var(--training-negative)" role="alert">{error}</Text><Button variant="light" leftSection={<IconRefresh size={18} />} onClick={retry} w="fit-content">Ponow</Button></Stack>;
  if (!items.length) return <Text c="dimmed">Brak wynikow testow MAX.</Text>;

  function back() {
    setSelected(null);
    requestAnimationFrame(() => document.getElementById(`progress-detail-${selected}`)?.focus());
  }
  if (current) return <Suspense fallback={<Center mih={240} role="status" aria-label="Wczytywanie szczegółów ćwiczenia"><Loader size="sm" /></Center>}><ExerciseDetail item={current} model={progressData(current)} items={items} active={active} onBack={back} onSelect={setSelected} /></Suspense>;

  return <div className="progress-overview panel-fade">
    <div className="progress-intro"><Text c="dimmed" size="sm">Ostatni wynik, rekord i zmiana — osobno dla każdego ćwiczenia.</Text><Text c="dimmed" size="xs">Otwórz szczegóły, aby zobaczyć wykres i zapisane testy.</Text></div>
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
      {items.map((item, index) => {
        const { last, previous, record, goal, change, percent } = progressData(item);
        const display = item.displayName || item.exercise;
        return <Card component="section" aria-label={`Postep: ${display}`} className="progress-summary-card" data-exercise={item.exercise} withBorder radius="md" p="lg" key={item.exercise || index}>
          <Group justify="space-between" align="flex-start" wrap="nowrap" gap={12}><Box miw={0}><Text className="eyebrow">{String(index + 1).padStart(2, "0")} / TWÓJ PROGRAM</Text><Title order={3} size={23}>{display}</Title><Text size="xs" c="dimmed" mt="lg">Ostatni test MAX</Text><Text className="progress-summary-value">{last ? `${number(last.value)} / ${goal || "?"}` : "Brak testu"}</Text><Text size="xs" c="dimmed">{last ? formatAppDate(last.date) : "Brak testow MAX"}</Text></Box><RingProgress size={68} thickness={5} roundCaps sections={[{ value: percent ?? 0, color: "sport" }]} aria-label={percent === null ? "Brak wyniku do porównania z celem" : `Ostatni wynik: ${percent}% celu`} label={<Text ta="center" fw={650} size="sm">{percent === null ? "—" : `${percent}%`}</Text>} /></Group>
          <SimpleGrid cols={2} mt="lg" className="progress-summary-records"><Box><Text size="xs" c="dimmed">Poprzedni test</Text><Text fw={650}>{previous ? number(previous.value) : "Brak"}</Text><Text size="xs" c="dimmed">{previous ? formatAppDate(previous.date) : "—"}</Text></Box><Box><Text size="xs" c="dimmed">Rekord MAX</Text><Text fw={650}>{record ? number(record.value) : "Brak"}</Text><Text size="xs" c="dimmed">{record ? formatAppDate(record.date) : "—"}</Text></Box></SimpleGrid>
          <Text size="sm" fw={600} mt="md" c={change && change.reps > 0 ? "var(--training-accent)" : change && change.reps < 0 ? "var(--training-negative)" : "dimmed"}>{change ? changeLabel(change) : last ? "Brak poprzedniego testu" : "Pierwszy test wyznaczy Twój punkt startowy."}</Text>
          <Button id={`progress-detail-${item.exercise}`} aria-label={`Szczegóły: ${display}`} variant="subtle" className="progress-detail-link" rightSection={<IconArrowRight size={17} />} onClick={() => setSelected(item.exercise)}>Zobacz szczegóły</Button>
        </Card>;
      })}
    </SimpleGrid>
  </div>;
}
