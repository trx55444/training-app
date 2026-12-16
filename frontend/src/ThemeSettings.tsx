import React, { useEffect } from "react";
import { Group, localStorageColorSchemeManager, SegmentedControl, Text, useComputedColorScheme, useMantineColorScheme } from "@mantine/core";
import { IconMoon, IconSun } from "@tabler/icons-react";
import { styleAndroidBars } from "./nativePlatform";

const storage = localStorageColorSchemeManager({ key: "training_color_scheme" });
// Only an explicit dark selection overrides the light default, including when
// an old or invalid preference is present. Keep other tabs in sync as well.
export const trainingColorSchemeManager = {
  ...storage,
  get: () => storage.get("light") === "dark" ? "dark" as const : "light" as const,
  subscribe: (onUpdate: (value: "light" | "dark" | "auto") => void) => storage.subscribe((value) => onUpdate(value === "dark" ? "dark" : "light")),
};

export function ThemeMetadata() {
  const scheme = useComputedColorScheme("light");
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", scheme === "dark" ? "#17191c" : "#f5f5f3");
    styleAndroidBars(scheme === "dark");
  }, [scheme]);
  return null;
}

export function ThemeSettings({ compact = false }: { compact?: boolean }) {
  const { setColorScheme } = useMantineColorScheme();
  const scheme = useComputedColorScheme("light");
  return <section className={`theme-settings ${compact ? "theme-settings-compact" : ""}`} aria-label="Wygląd aplikacji">
    <Text fw={650} size={compact ? "sm" : "lg"} mb="sm">Motyw aplikacji</Text>
    {!compact && <Text size="sm" c="dimmed" mb="md">Domyślnie jasny. Wybór jest zapamiętywany w tej przeglądarce.</Text>}
    <SegmentedControl fullWidth value={scheme} onChange={(value) => setColorScheme(value === "dark" ? "dark" : "light")} data={[
      { value: "light", label: <Group gap={8} justify="center"><IconSun size={17} /><span>Jasny</span></Group> },
      { value: "dark", label: <Group gap={8} justify="center"><IconMoon size={17} /><span>Ciemny</span></Group> },
    ]} />
  </section>;
}
