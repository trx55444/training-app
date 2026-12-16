import React, { useEffect, useRef, useState } from "react";
import { ActionIcon, Box, Button, ColorSwatch, Group, Loader, Modal, NumberInput, PasswordInput, SegmentedControl, Select, SimpleGrid, Stack, Table, Tabs, Text, TextInput, Title, Tooltip } from "@mantine/core";
import { IconUser, IconCheck, IconPencil, IconLock, IconScale, IconRefresh } from "@tabler/icons-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";

import { avatarIcons } from "./avatarIcons";
const avatarLabels: Record<string, string> = { user: "Uzytkownik", barbell: "Sila", run: "Bieg", bike: "Rower", swim: "Plywanie", ball: "Pilka", bolt: "Energia", mountain: "Gory" };
const colors: Record<string, string> = { teal: "#0ca678", blue: "#228be6", red: "#fa5252", violet: "#7950f2", orange: "#fd7e14", gray: "#868e96" };
const colorLabels: Record<string, string> = { teal: "Zielony", blue: "Niebieski", red: "Czerwony", violet: "Fioletowy", orange: "Pomaranczowy", gray: "Szary" };
const metrics = [{ field: "weight_kg", label: "Waga", unit: "kg", min: 10, max: 500 }, { field: "height_cm", label: "Wzrost", unit: "cm", min: 30, max: 300 }];
const fmt = (value: any) => value === null || value === undefined ? "-" : Number(value).toLocaleString("pl-PL", { maximumFractionDigits: 1 });
const message = (error: any) => ["SESSION_EXPIRED", "ACCESS_EXPIRED"].includes(error?.message) ? "Sesja wygasla. Zaloguj sie ponownie." : error?.message || "Nie udalo sie potwierdzic zapisu. Sprobuj ponownie.";
const dateLabel = (date: string) => new Date(date + "T12:00:00").toLocaleDateString("pl-PL");

export function UserProfile({ api, onClose, onSaved, onSecuritySaved, onMeasurementSaved, initialTab = "profile" }: { api: (path: string, options?: RequestInit) => Promise<any>; onClose: () => void; onSaved: (profile: any) => void; onSecuritySaved: (result: any) => void; onMeasurementSaved?: () => void; initialTab?: "profile" | "measurements" }) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<string | null>(initialTab);
  const [personal, setPersonal] = useState<any>({ displayName: "", birthDate: "", sex: "", avatar: "user", avatarColor: "teal" });
  const [measurement, setMeasurement] = useState<any>({ measured_on: "", weight_kg: "", height_cm: "", waist_cm: null, note: "" });
  const [security, setSecurity] = useState({ username: "", currentPassword: "", newPassword: "", confirmPassword: "" });
  const [metric, setMetric] = useState("weight_kg");
  const [limit, setLimit] = useState(20);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<any>(null);
  const working = useRef(false);
  const alive = useRef(true);

  function accept(profile: any) {
    setData(profile); onSaved(profile);
    setPersonal({ displayName: profile.displayName, birthDate: profile.birthDate || "", sex: profile.sex, avatar: profile.avatar, avatarColor: profile.avatarColor });
    setSecurity({ username: profile.username, currentPassword: "", newPassword: "", confirmPassword: "" });
  }
  async function load() {
    const result = await api("/api/profile", { cache: "no-store" });
    if (alive.current) {
      accept(result);
      setMeasurement({ measured_on: result.today, weight_kg: "", height_cm: "", waist_cm: null, note: "" });
      pending.current = null; setUncertain(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    load().catch((err) => { if (alive.current) setError(message(err)); });
    return () => { alive.current = false; };
  }, []);

  async function run(kind: string, action: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(kind); setError(""); setNotice(""); setConflict(false);
    try { await action(); }
    catch (err: any) { if (alive.current) { setError(message(err)); setConflict(err?.status === 409); } }
    finally { working.current = false; if (alive.current) setBusy(""); }
  }
  function editMeasurement(entry: any) {
    if (busy || uncertain) return;
    setMeasurement({ id: entry.id, revision: entry.revision, measured_on: entry.measured_on, note: entry.note, waist_cm: entry.waist_cm ?? null,
      ...Object.fromEntries(metrics.map(({ field }) => [field, entry[field] ?? ""])) });
    pending.current = null; setError(""); setNotice("");
  }
  const selectedMetric = metrics.find(({ field }) => field === metric)!;
  const points = (data?.measurements || []).filter((entry: any) => entry[metric] !== null).slice().reverse().map((entry: any) => ({ date: entry.measured_on, timestamp: new Date(entry.measured_on + "T12:00:00").getTime(), value: entry[metric] }));
  const hasMeasurement = metrics.some(({ field }) => typeof measurement[field] === "number");
  const chosenAvatar = avatarIcons[personal.avatar] || IconUser;
  const AvatarIcon = chosenAvatar;

  return <Modal opened onClose={() => { if (!busy) onClose(); }} title="Moj profil" size={760} closeOnClickOutside={!busy} closeOnEscape={!busy} withCloseButton={!busy}>
    <Stack gap="md">
      {error && <Text role="alert" c="var(--training-negative)">{error}</Text>}
      {conflict && <Button variant="light" leftSection={<IconRefresh size={18} />} disabled={Boolean(busy)} onClick={() => run("load", load)}>Wczytaj aktualne dane</Button>}
      {notice && <Text role="status" c="var(--training-accent)">{notice}</Text>}
      {!data ? <>{!error && <Loader size="sm" />}{error && <Button variant="light" leftSection={<IconRefresh size={18} />} onClick={() => run("load", load)}>Wczytaj ponownie</Button>}</> : <Tabs value={tab} styles={{ tab: { padding: "10px 8px" }, tabSection: { marginInlineEnd: 6 } }} onChange={(value) => { if (!busy) { setTab(value); setError(""); setNotice(""); setConflict(false); } }}>
        <Tabs.List mb="lg" style={{ flexWrap: "nowrap" }}><Tabs.Tab value="profile" leftSection={<IconUser size={16} />}>Profil</Tabs.Tab><Tabs.Tab value="measurements" leftSection={<IconScale size={16} />}>Pomiary</Tabs.Tab><Tabs.Tab value="security" leftSection={<IconLock size={16} />}>Konto</Tabs.Tab></Tabs.List>
        <Tabs.Panel value="profile"><Stack gap="md">
          <Group><Box c={personal.avatarColor}><AvatarIcon size={36} /></Box><Box><Text fw={700}>{personal.displayName || data.username}</Text><Text size="sm" c="dimmed">{data.age === null ? "Wiek niepodany" : `${data.age} lat`}</Text></Box></Group>
          <TextInput label="Nazwa profilu" value={personal.displayName} maxLength={80} disabled={Boolean(busy)} onChange={(event) => setPersonal({ ...personal, displayName: event.currentTarget.value })} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}><TextInput type="date" label="Data urodzenia (opcjonalnie)" max={data.today} value={personal.birthDate} disabled={Boolean(busy)} onChange={(event) => setPersonal({ ...personal, birthDate: event.currentTarget.value })} />
            <Select label="Plec (opcjonalnie)" data={[{ value: "", label: "Nie podano" }, { value: "male", label: "Mezczyzna" }, { value: "female", label: "Kobieta" }, { value: "other", label: "Inna" }]} value={personal.sex} disabled={Boolean(busy)} onChange={(sex) => setPersonal({ ...personal, sex: sex || "" })} /></SimpleGrid>
          <Box><Text size="sm" fw={500} mb="xs">Ikonka</Text><Group gap="xs">{Object.entries(avatarIcons).map(([key, Icon]) => <Tooltip key={key} label={avatarLabels[key]}><ActionIcon size={40} variant={personal.avatar === key ? "filled" : "light"} color={personal.avatarColor} aria-label={`Ikonka: ${avatarLabels[key]}`} aria-pressed={personal.avatar === key} disabled={Boolean(busy)} onClick={() => setPersonal({ ...personal, avatar: key })}><Icon size={22} /></ActionIcon></Tooltip>)}</Group></Box>
          <Box><Text size="sm" fw={500} mb="xs">Kolor</Text><Group gap="xs">{Object.entries(colors).map(([key, color]) => <Tooltip key={key} label={colorLabels[key]}><ActionIcon size={36} variant="transparent" aria-label={`Kolor: ${colorLabels[key]}`} aria-pressed={personal.avatarColor === key} disabled={Boolean(busy)} onClick={() => setPersonal({ ...personal, avatarColor: key })}><ColorSwatch color={color} size={26}>{personal.avatarColor === key && <IconCheck size={16} color="white" />}</ColorSwatch></ActionIcon></Tooltip>)}</Group></Box>
          <Group justify="flex-end"><Button leftSection={<IconCheck size={18} />} loading={busy === "profile"} disabled={Boolean(busy)} onClick={() => run("profile", async () => {
            const saved = await api("/api/profile", { method: "POST", body: JSON.stringify({ ...personal, birthDate: personal.birthDate || null, revision: data.revision }) });
            if (alive.current) { accept(saved); setNotice("Profil zapisany."); }
          })}>Zapisz profil</Button></Group>
        </Stack></Tabs.Panel>
        <Tabs.Panel value="measurements"><Stack gap="lg">
          <SimpleGrid cols={{ base: 1, sm: 2 }}>{metrics.map(({ field, label, unit }) => <Box key={field}><Text size="sm" c="dimmed">{label}</Text><Text fw={700}>{data.latest[field] ? `${fmt(data.latest[field].value)} ${unit}` : "Brak pomiaru"}</Text>{data.latest[field] && <Text size="xs" c="dimmed">{dateLabel(data.latest[field].date)}</Text>}</Box>)}</SimpleGrid>
          <Box component="form" onSubmit={(event: React.FormEvent) => { event.preventDefault(); void run("measurement", async () => {
            if (!pending.current) pending.current = { ...measurement, ...Object.fromEntries(metrics.map(({ field }) => [field, measurement[field] === "" ? null : measurement[field]])), request_id: globalThis.crypto?.randomUUID?.() || `measurement-${Date.now()}-${Math.random().toString(36).slice(2)}` };
            try {
              const saved = await api("/api/profile/measurements", { method: "POST", body: JSON.stringify(pending.current) });
              if (alive.current) { accept(saved); onMeasurementSaved?.(); setMeasurement({ measured_on: saved.today, weight_kg: "", height_cm: "", waist_cm: null, note: "" }); pending.current = null; setUncertain(false); setNotice("Pomiar zapisany."); }
            } catch (err: any) { if (alive.current) setUncertain(!err?.status || err.status >= 500); throw err; }
          }); }}><Stack gap="sm">
            <Title order={4}>{measurement.id ? "Popraw pomiar" : "Nowy pomiar"}</Title>
            <TextInput type="date" label="Data pomiaru" max={data.today} value={measurement.measured_on} disabled={Boolean(busy) || uncertain} onChange={(event) => { pending.current = null; setMeasurement({ ...measurement, measured_on: event.currentTarget.value }); }} />
            <SimpleGrid cols={{ base: 1, sm: 2 }}>{metrics.map(({ field, label, unit, min, max }) => <NumberInput key={field} label={`${label} (${unit})`} value={measurement[field]} min={min} max={max} decimalScale={1} allowNegative={false} inputMode="decimal" disabled={Boolean(busy) || uncertain} onChange={(value) => { pending.current = null; setMeasurement({ ...measurement, [field]: value }); }} />)}</SimpleGrid>
            <TextInput label="Notatka (opcjonalnie)" maxLength={300} value={measurement.note} disabled={Boolean(busy) || uncertain} onChange={(event) => { pending.current = null; setMeasurement({ ...measurement, note: event.currentTarget.value }); }} />
            <Group justify="flex-end">{measurement.id && <Button variant="default" disabled={Boolean(busy) || uncertain} onClick={() => { setMeasurement({ measured_on: data.today, weight_kg: "", height_cm: "", waist_cm: null, note: "" }); pending.current = null; }}>Anuluj edycje</Button>}<Button type="submit" leftSection={<IconCheck size={18} />} loading={busy === "measurement"} disabled={Boolean(busy) || !hasMeasurement || !measurement.measured_on}>Zapisz pomiar</Button></Group>
          </Stack></Box>
          <Box><SegmentedControl fullWidth value={metric} onChange={setMetric} data={metrics.map(({ field, label }) => ({ value: field, label }))} />
            {points.length ? <Box h={220} mt="md" role="img" aria-label={`Historia pomiarow: ${selectedMetric.label}`}><ResponsiveContainer><LineChart data={points} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="timestamp" type="number" domain={points.length === 1 ? [points[0].timestamp - 86400000, points[0].timestamp + 86400000] : ["dataMin", "dataMax"]} tickFormatter={(value) => new Date(value).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit" })} minTickGap={40} tick={{ fontSize: 11 }} /><YAxis width={42} domain={["auto", "auto"]} tick={{ fontSize: 11 }} /><ChartTooltip labelFormatter={(value) => new Date(Number(value)).toLocaleDateString("pl-PL")} formatter={(value) => [`${fmt(value)} ${selectedMetric.unit}`, selectedMetric.label]} /><Line dataKey="value" type="linear" stroke={colors[data.avatarColor] || colors.teal} dot={{ r: 4 }} isAnimationActive={false} /></LineChart></ResponsiveContainer></Box> : <Text c="dimmed" size="sm" mt="md">Brak pomiarow: {selectedMetric.label.toLowerCase()}.</Text>}</Box>
          <Box><Title order={4} mb="sm">Historia pomiarow</Title>{data.measurements.length ? <><Table.ScrollContainer minWidth={550}><Table striped><Table.Thead><Table.Tr><Table.Th>Data</Table.Th>{metrics.map(({ field, label, unit }) => <Table.Th key={field}>{label} ({unit})</Table.Th>)}<Table.Th aria-label="Popraw pomiar" /></Table.Tr></Table.Thead><Table.Tbody>{data.measurements.slice(0, limit).map((entry: any) => <Table.Tr key={entry.id}><Table.Td>{dateLabel(entry.measured_on)}{entry.note && <Text size="xs" c="dimmed">{entry.note}</Text>}</Table.Td>{metrics.map(({ field }) => <Table.Td key={field}>{fmt(entry[field])}</Table.Td>)}<Table.Td><Tooltip label="Popraw pomiar"><ActionIcon size={36} variant="light" aria-label={`Popraw pomiar ${entry.id}`} disabled={Boolean(busy) || uncertain} onClick={() => editMeasurement(entry)}><IconPencil size={18} /></ActionIcon></Tooltip></Table.Td></Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>{data.measurements.length > limit && <Button variant="light" mt="sm" onClick={() => setLimit(limit + 20)}>Pokaz kolejne 20</Button>}</> : <Text c="dimmed" size="sm">Brak zapisanych pomiarow.</Text>}</Box>
        </Stack></Tabs.Panel>
        <Tabs.Panel value="security"><Stack gap="md">
          {data.activeWorkout && <Text role="status" c="orange.8">Zakoncz aktywny trening przed zmiana danych logowania.</Text>}
          <TextInput label="Login" autoComplete="username" value={security.username} disabled={Boolean(busy) || data.activeWorkout} onChange={(event) => setSecurity({ ...security, username: event.currentTarget.value })} />
          <PasswordInput label="Obecne haslo" autoComplete="current-password" value={security.currentPassword} disabled={Boolean(busy) || data.activeWorkout} onChange={(event) => setSecurity({ ...security, currentPassword: event.currentTarget.value })} />
          <PasswordInput label="Nowe haslo" description="Minimum 12 znakow. Pozostaw puste, aby zmienic tylko login." autoComplete="new-password" value={security.newPassword} disabled={Boolean(busy) || data.activeWorkout} onChange={(event) => setSecurity({ ...security, newPassword: event.currentTarget.value })} />
          <PasswordInput label="Powtorz nowe haslo" autoComplete="new-password" value={security.confirmPassword} disabled={Boolean(busy) || data.activeWorkout} onChange={(event) => setSecurity({ ...security, confirmPassword: event.currentTarget.value })} />
          <Text size="sm" c="dimmed">Po zmianie pozostale sesje zostana wylogowane.</Text>
          <Group justify="flex-end"><Button leftSection={<IconLock size={18} />} loading={busy === "security"} disabled={Boolean(busy) || data.activeWorkout || !security.currentPassword || security.newPassword !== security.confirmPassword || (Boolean(security.newPassword) && security.newPassword.length < 12) || (security.username === data.username && !security.newPassword)} onClick={() => run("security", async () => {
            try {
              const result = await api("/api/profile/security", { method: "POST", body: JSON.stringify(security) });
              if (alive.current) { onSecuritySaved(result); accept(result.profile); setNotice("Dane logowania zmienione. Pozostale sesje sa wylogowane."); }
            } catch (err: any) { if (!err?.status || err.status >= 500) throw new Error("Nie potwierdzono odpowiedzi. Jesli zmiana zostala zapisana, zaloguj sie nowym loginem i haslem."); throw err; }
          })}>Zmien dane logowania</Button></Group>
        </Stack></Tabs.Panel>
      </Tabs>}
    </Stack>
  </Modal>;
}
