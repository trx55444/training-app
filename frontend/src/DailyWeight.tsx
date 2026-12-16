import React, { useEffect, useRef, useState } from "react";
import { ActionIcon, Box, Button, Group, NumberInput, Text, Title, Tooltip } from "@mantine/core";
import { IconChartLine, IconCheck, IconRefresh, IconScale } from "@tabler/icons-react";
import { warsawDay } from "./appDate";
import { ReadApi } from "./useTabResource";

const fmt = (value: number) => value.toLocaleString("pl-PL", { maximumFractionDigits: 1 });
const dateLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("pl-PL");

export function DailyWeight({ api, profile, loading, loadError, reload, onSaved, onHistory }: {
  api: ReadApi; profile: any; loading: boolean; loadError: string; reload: () => Promise<void>;
  onSaved: (profile: any) => void; onHistory: () => void;
}) {
  const measurements: any[] = Array.isArray(profile?.measurements) ? profile.measurements : [];
  const current = measurements.find((entry) => entry.measured_on === profile?.today);
  const latest = profile?.latest?.weight_kg;
  const [weight, setWeight] = useState<number | string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef<any>(null);
  const dirty = useRef(false);
  const working = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!dirty.current && !pending.current && !working.current) setWeight(current?.weight_kg ?? "");
  }, [profile?.today, current?.revision, current?.weight_kg, busy]);
  const valid = typeof weight === "number" && Number.isFinite(weight) && weight >= 10 && weight <= 500;
  const ready = !loading && !loadError && Boolean(profile?.today);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (working.current || !ready || conflict || !valid) return;
    if (!pending.current && profile.today !== warsawDay()) {
      setError("Zmienil sie dzien. Wczytaj aktualne dane przed zapisem."); setConflict(true); return;
    }
    if (!pending.current) pending.current = {
      ...(current ? { id: current.id, revision: current.revision } : {}),
      measured_on: profile.today, weight_kg: weight, height_cm: current?.height_cm ?? null,
      waist_cm: current?.waist_cm ?? null, note: current?.note || "",
      request_id: globalThis.crypto?.randomUUID?.() || `weight-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    working.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const measuredOn = pending.current.measured_on;
      const result = await api("/api/profile/measurements", { method: "POST", body: JSON.stringify(pending.current) });
      pending.current = null; dirty.current = false;
      if (alive.current) { onSaved(result); setUncertain(false); setWeight(result.measurements?.find((entry: any) => entry.measured_on === result.today)?.weight_kg ?? ""); setNotice(measuredOn === result.today ? "Waga zapisana." : `Waga z dnia ${dateLabel(measuredOn)} zapisana.`); }
    } catch (err: any) {
      const unknown = !err?.status || err.status >= 500;
      if (!unknown) pending.current = null;
      if (alive.current) {
        setUncertain(unknown); setConflict(err?.status === 409);
        setError(["SESSION_EXPIRED", "ACCESS_EXPIRED"].includes(err?.message) ? "Sesja wygasla. Zaloguj sie ponownie." : err?.message || "Nie udalo sie potwierdzic zapisu wagi. Ponow ten sam zapis.");
      }
    } finally { working.current = false; if (alive.current) setBusy(false); }
  }
  async function reloadConflict() {
    if (working.current || uncertain) return;
    working.current = true; setBusy(true);
    try { await reload(); if (alive.current) { pending.current = null; dirty.current = false; setConflict(false); setError(""); setWeight(""); } }
    catch (err: any) { if (alive.current) setError(err?.message || "Nie udalo sie wczytac aktualnych pomiarow."); }
    finally { working.current = false; if (alive.current) setBusy(false); }
  }

  return <Box component="section" aria-label="Waga" className="daily-weight">
    <Group justify="space-between" align="center" gap="md" className="daily-weight-header">
      <Group gap="sm" className="daily-weight-heading"><IconScale size={22} /><Box><Title order={2} size={20}>Waga</Title>
        {latest && <Text size="xs" c="dimmed">{dateLabel(latest.date)}</Text>}
      </Box></Group>
      <Text className="daily-weight-latest" data-empty={!latest || undefined}>{latest ? `${fmt(latest.value)} kg` : loading ? "Wczytywanie pomiarow..." : "Brak pomiaru"}</Text>
      <Tooltip label="Historia wagi w Analityce"><ActionIcon size={36} variant="light" disabled={!ready} aria-label="Historia wagi w Analityce" onClick={onHistory}><IconChartLine size={20} /></ActionIcon></Tooltip>
    </Group>
    <Box component="form" onSubmit={save} className="daily-weight-form">
      <NumberInput label="Waga dzisiaj (kg)" inputMode="decimal" value={weight} min={10} max={500} step={0.1} clampBehavior="none" decimalScale={1} decimalSeparator="," allowNegative={false}
        placeholder={latest ? fmt(latest.value) : "kg"} disabled={!ready || busy || uncertain || conflict}
        onChange={(value) => { dirty.current = true; pending.current = null; setWeight(value); setNotice(""); setError(""); }} />
      <Button type="submit" leftSection={uncertain ? <IconRefresh size={18} /> : <IconCheck size={18} />} loading={busy}
        disabled={!ready || conflict || !valid}>
        {uncertain ? "Ponow zapis wagi" : current?.weight_kg != null ? "Popraw wage" : "Zapisz wage"}
      </Button>
    </Box>
    {notice && <Text role="status" c="var(--training-accent)" size="sm" mt="sm">{notice}</Text>}
    {(error || loadError) && <Text role="alert" c="var(--training-negative)" size="sm" mt="sm">{error || loadError}</Text>}
    {(conflict || loadError) && !uncertain && <Button variant="light" leftSection={<IconRefresh size={18} />} onClick={() => void reloadConflict()} loading={busy} mt="sm">Wczytaj aktualne pomiary</Button>}

  </Box>;
}
