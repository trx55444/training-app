import React, { useEffect, useState } from "react";
import { Button, Modal, Stack, Text } from "@mantine/core";
import { ACCESS_REQUIRED, authenticateServer, isAndroid } from "./nativePlatform";

export function ServerAccessButton({ onConnected }: { onConnected?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!isAndroid) return null;
  return <Stack gap="xs">
    <Button variant="light" loading={busy} onClick={async () => {
      setBusy(true); setError("");
      try { await authenticateServer(); onConnected?.(); }
      catch (err: any) { setError(err?.message || "Nie udało się połączyć z serwerem."); }
      finally { setBusy(false); }
    }}>Połącz z Lenovo</Button>
    {error && <Text c="var(--training-negative)" size="sm" role="alert">{error}</Text>}
  </Stack>;
}

export function NativeAccess() {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!isAndroid) return;
    const open = () => setOpened(true);
    window.addEventListener(ACCESS_REQUIRED, open);
    return () => window.removeEventListener(ACCESS_REQUIRED, open);
  }, []);
  if (!isAndroid) return null;
  return <Modal opened={opened} onClose={() => setOpened(false)} title="Dostęp do Lenovo" centered>
    <Stack>
      <Text>Zatwierdź dostęp w Cloudflare, a potem wróć do aplikacji. Jeśli trwa trening, jego lokalny zapis pozostaje na telefonie.</Text>
      <ServerAccessButton onConnected={() => setOpened(false)} />
    </Stack>
  </Modal>;
}
