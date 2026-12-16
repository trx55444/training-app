import React from "react";
import { Box, SimpleGrid, Text } from "@mantine/core";

type TestPoint = { date: string; value: number };
export type MaxReference = { lastTest: TestPoint | null; record: TestPoint | null };

export function TestReference({ reference, exercise, inverted = false }: { reference?: MaxReference; exercise: string; inverted?: boolean }) {
  const muted = inverted ? "dimmed" : "dimmed";
  const color = inverted ? "var(--training-text)" : undefined;
  return <Box role="region" aria-label={`Wyniki MAX: ${exercise}`}>
    {!reference ? <Text size="sm" c={muted}>Poprzednie wyniki MAX sa niedostepne.</Text>
      : !reference.lastTest ? <Text size="sm" c={muted}>Pierwszy test MAX — ustalisz swoj wynik odniesienia.</Text>
      : <>
        <SimpleGrid cols={2} spacing="sm" maw={340}>
          {[{ label: "Ostatni MAX", point: reference.lastTest }, { label: "Rekord MAX", point: reference.record }].map(({ label, point }) => point && <Box key={label}>
            <Text size="xs" c={muted}>{label}</Text>
            <Text fw={900} size="xl" c={color}>{point.value} <Text component="span" size="sm" fw={400}>powt.</Text></Text>
            <Text size="xs" c={muted}>{new Date(`${point.date}T12:00:00`).toLocaleDateString("pl-PL")}</Text>
          </Box>)}
        </SimpleGrid>
        {reference.record && <Text size="sm" mt="xs" c="var(--training-accent)">Nowy rekord od {reference.record.value + 1} powtorzen.</Text>}
      </>}
  </Box>;
}
