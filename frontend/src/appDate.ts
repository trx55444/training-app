export function formatAppDate(value?: string) {
  if (!value) return "brak terminu";
  return new Date(`${value}T12:00:00`).toLocaleDateString("pl-PL", {
    day: "2-digit", month: "long", year: "numeric",
  });
}

export function warsawDay() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return ["year", "month", "day"].map((key) => parts.find((part) => part.type === key)!.value).join("-");
}

// Calendar-only dates stay independent of browser timezone and DST changes.
export function appWeek(day: string) {
  const start = new Date(`${day}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  return ["Pn", "Wt", "Śr", "Cz", "Pt", "Sb", "Nd"].map((label, index) => {
    const date = new Date(start);
    date.setUTCDate(start.getUTCDate() + index);
    return { label, date: date.toISOString().slice(0, 10), number: date.getUTCDate() };
  });
}
