import React, { useEffect, useRef, useState } from "react";
import { ActionIcon, Box, Button, Group, Loader, Modal, NumberInput, Stack, Table, Text, TextInput, Tooltip } from "@mantine/core";
import { IconCheck, IconMinus, IconPlus } from "@tabler/icons-react";

type Props = { eventId: number; api: (path: string, options?: RequestInit) => Promise<any>; onClose: () => void; onSaved: () => void };

function rawSets(item: any): any[] {
  try { const sets = JSON.parse(item.sets_json || "[]"); return Array.isArray(sets) ? sets : []; }
  catch { return []; }
}

function resultLabel(item: any) {
  if (item.type === "test") return `${item.measured_reps ?? rawSets(item)[0] ?? "brak"} MAX`;
  return rawSets(item).join(", ") || "brak serii";
}

function errorMessage(error: any) {
  return ["SESSION_EXPIRED", "ACCESS_EXPIRED"].includes(error?.message)
    ? "Sesja wygasla. Zaloguj sie ponownie. Zmiany nie zostaly potwierdzone."
    : error?.message || "Nie udalo sie potwierdzic korekty. Mozesz ponowic zapis.";
}

export function HistoryCorrection({ eventId, api, onClose, onSaved }: Props) {
  const [data, setData] = useState<any>(null);
  const [values, setValues] = useState<Array<number | string>>([]);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [request, setRequest] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  const saving = useRef(false);
  useEffect(() => {
    alive.current = true;
    api(`/api/history/${eventId}/corrections`).then((loaded) => {
      if (!alive.current) return;
      setData(loaded);
      const item = loaded.item;
      const inputs = item.type === "test" ? [item.measured_reps ?? rawSets(item)[0] ?? ""] : rawSets(item);
      setValues(inputs.length ? inputs.map((value: any) => Number.isInteger(value) ? value : "") : [""]);
    }).catch((err) => { if (alive.current) setError(errorMessage(err)); });
    return () => { alive.current = false; };
  }, [eventId]);

  const item = data?.item;
  const isTest = item?.type === "test";
  const valid = values.length > 0 && values.every((value) => typeof value === "number" && Number.isInteger(value) && value >= (isTest ? 1 : 0) && value <= 10000);
  async function check() {
    if (saving.current || !valid) return;
    saving.current = true; setBusy("preview"); setError("");
    const draft = { version: item.version, reason, ...(isTest ? { measured_reps: values[0] } : { sets: values }) };
    try {
      const checked = await api(`/api/history/${eventId}/preview`, { method: "POST", body: JSON.stringify(draft) });
      if (alive.current) {
        setPreview(checked);
        setRequest({ ...draft, previewToken: checked.previewToken,
          request_id: globalThis.crypto?.randomUUID?.() || `correction-${Date.now()}-${Math.random().toString(36).slice(2)}` });
      }
    } catch (err) { if (alive.current) setError(errorMessage(err)); }
    finally { saving.current = false; if (alive.current) setBusy(""); }
  }
  async function save() {
    if (saving.current || !request) return;
    saving.current = true; setBusy("save"); setError("");
    try {
      await api(`/api/history/${eventId}/correct`, { method: "POST", body: JSON.stringify(request) });
      if (alive.current) onSaved();
    } catch (err: any) {
      if (alive.current) {
        setError(errorMessage(err));
        // Keep the same request ID after a lost reply; retry must not apply twice.
        setUncertain(!err?.status || err.status >= 500);
      }
    } finally { saving.current = false; if (alive.current) setBusy(""); }
  }
  return <Modal opened onClose={() => { if (!busy && !uncertain) onClose(); }} title="Korekta wyniku" size="lg"
    closeOnClickOutside={!busy && !uncertain} closeOnEscape={!busy && !uncertain} withCloseButton={!busy && !uncertain}>
    <Stack gap="md">
      {error && <Text role="alert" c="var(--training-negative)">{error}</Text>}
      {!data ? !error && <Loader size="sm" /> : <>
        <Box><Text fw={700}>{({ pushups: "Pompki", pullups: "Podciaganie", squats: "Przysiady", abs: "Brzuszki" } as Record<string, string>)[item.exercise] || item.exercise}</Text>
          <Text size="sm" c="dimmed">{item.event_date} · {isTest ? "Test MAX" : "Trening"}</Text></Box>
        {!preview ? <>
          <Text size="sm" c="dimmed">Zapisany wynik: {resultLabel(item)}</Text>
          {!isTest && item.exercise === "squats" && rawSets(item).length === 4 && <Text size="sm" c="orange.8">Zapis zawiera 4 serie. Wynik piatej serii MAX nie jest znany.</Text>}
          <SimpleInputs values={values} isTest={isTest} disabled={Boolean(busy)} onChange={setValues} />
          <TextInput label="Powod korekty (opcjonalnie)" maxLength={300} value={reason} disabled={Boolean(busy)} onChange={(event) => setReason(event.currentTarget.value)} />
          <Group justify="flex-end"><Button variant="default" disabled={Boolean(busy)} onClick={onClose}>Anuluj</Button>
            <Button leftSection={<IconCheck size={18} />} loading={busy === "preview"} disabled={!valid || Boolean(busy)} onClick={check}>Sprawdz zmiany</Button></Group>
          {data.changes.length > 0 && <Box><Text fw={700} size="sm" mb="xs">Poprzednie korekty</Text>
            {data.changes.map((change: any) => <Box key={change.id} py="xs" style={{ borderBottom: "1px solid var(--mantine-color-gray-3)" }}>
              <Text size="xs" c="dimmed">{new Date(change.createdAt).toLocaleString("pl-PL")}</Text>
              <Text size="sm">{resultLabel(change.before)} → {resultLabel(change.after)}</Text>
              {change.reason && <Text size="sm">{change.reason}</Text>}
            </Box>)}</Box>}
        </> : <>
          <Table layout="fixed"><Table.Thead><Table.Tr><Table.Th>Przed korekta</Table.Th><Table.Th>Po korekcie</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody><Table.Tr><Table.Td style={{ overflowWrap: "anywhere" }}>{resultLabel(preview.before)}</Table.Td><Table.Td style={{ overflowWrap: "anywhere" }}>{resultLabel(preview.after)}</Table.Td></Table.Tr></Table.Tbody></Table>
          <Box role="status" style={{ borderLeft: "3px solid var(--mantine-color-orange-6)" }} pl="sm">
            <Text size="sm" fw={700}>{preview.impact.message}</Text>
            {preview.impact.latestTest && <Text size="sm">Obecny cykl: {preview.impact.currentCycle || "brak"}. Cykl wedlug poprawionego wyniku: {preview.impact.suggestedCycle}.</Text>}
            {preview.impact.outcomeMessage && <Text size="sm">{preview.impact.outcomeMessage}</Text>}
          </Box>
          <Text size="sm">Wykresy i statystyki uwzglednia poprawiony wynik. Poprzednia wersja zostanie zachowana.</Text>
          <Group justify="flex-end">
            <Button variant="default" disabled={Boolean(busy) || uncertain} onClick={() => { setPreview(null); setRequest(null); setError(""); }}>Wroc do edycji</Button>
            <Button leftSection={<IconCheck size={18} />} loading={busy === "save"} disabled={Boolean(busy)} onClick={save}>Zatwierdz korekte</Button>
          </Group>
        </>}
      </>}
    </Stack>
  </Modal>;
}

function SimpleInputs({ values, isTest, disabled, onChange }: { values: Array<number | string>; isTest: boolean; disabled: boolean; onChange: (values: Array<number | string>) => void }) {
  return <Stack gap="xs">{values.map((value, index) => <Group key={index} wrap="nowrap" align="flex-end">
    <NumberInput style={{ flex: 1, minWidth: 0 }} label={isTest ? "Wynik MAX" : `Seria ${index + 1}`} value={value}
      disabled={disabled} allowDecimal={false} allowNegative={false} min={isTest ? 1 : 0} max={10000} inputMode="numeric"
      onChange={(changed) => onChange(values.map((old, i) => i === index ? changed : old))} />
    {!isTest && <Tooltip label="Usun serie"><ActionIcon variant="light" color="red" size={36} aria-label={`Usun serie ${index + 1}`} disabled={disabled || values.length === 1} onClick={() => onChange(values.filter((_, i) => i !== index))}><IconMinus size={18} /></ActionIcon></Tooltip>}
  </Group>)}
    {!isTest && <Tooltip label="Dodaj serie"><ActionIcon variant="light" size={36} aria-label="Dodaj serie" disabled={disabled || values.length >= 30} onClick={() => onChange([...values, ""])}><IconPlus size={18} /></ActionIcon></Tooltip>}
  </Stack>;
}
