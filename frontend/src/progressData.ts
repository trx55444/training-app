export type TestPoint = { date: string; value: number; id?: number; timestamp: number };
export type ProgressItem = {
  exercise: string;
  displayName?: string;
  goal?: number;
  target?: number;
  points?: any[];
  lastTest?: any;
  previousTest?: any;
  record?: any;
  change?: { reps: number; percent: number };
  forecast?: { status: string; date?: string; weeksRemaining?: number; perWeek: number | null; sampleCount: number; message: string };
  speed?: string;
  eta?: string;
};

function point(value: any): TestPoint | null {
  const timestamp = typeof value?.date === "string" ? Date.parse(value.date) : NaN;
  return Number.isFinite(timestamp) && Number.isInteger(value?.value) && value.value > 0
    ? { ...value, timestamp } : null;
}

export function progressData(item: ProgressItem) {
  const points = (Array.isArray(item.points) ? item.points : []).map(point).filter((value): value is TestPoint => value !== null)
    .sort((a, b) => a.timestamp - b.timestamp || (a.id || 0) - (b.id || 0));
  const last = point(item.lastTest) || points[points.length - 1] || null;
  const previous = point(item.previousTest) || points[points.length - 2] || null;
  const record = point(item.record) || points.reduce<TestPoint | null>((best, entry) => !best || entry.value > best.value ? entry : best, null);
  const goal = item.goal ?? item.target ?? 0;
  const change = last && previous ? item.change || { reps: last.value - previous.value, percent: (last.value - previous.value) / previous.value * 100 } : null;
  return { points, last, previous, record, goal, change, percent: goal > 0 && last ? Math.min(100, Math.round(last.value / goal * 100)) : null };
}
export type ProgressData = ReturnType<typeof progressData>;
export const number = (value: number) => value.toLocaleString("pl-PL", { maximumFractionDigits: 1 });
export const changeLabel = (change: { reps: number; percent: number }) => change.reps === 0 ? "Bez zmiany" : `${change.reps > 0 ? "+" : ""}${number(change.reps)} powt. (${change.percent > 0 ? "+" : ""}${number(change.percent)}%)`;
