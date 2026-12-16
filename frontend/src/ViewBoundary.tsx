import React from "react";
import { Button, Stack, Text } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";

export class ViewBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  declare props: { children: React.ReactNode };
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <Stack role="alert" py="lg">
      <Text c="var(--training-negative)">Nie udalo sie wczytac widoku.</Text>
      <Button variant="light" leftSection={<IconRefresh size={18} />} onClick={() => window.location.reload()} w="fit-content">Odswiez strone</Button>
    </Stack>;
    return this.props.children;
  }
}
