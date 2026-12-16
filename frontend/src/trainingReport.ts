import { jsPDF } from "jspdf";

// These are the same validated observations returned by /api/analytics.
// Exercise entries and calendar days are separate units throughout the report.
type Point = { date: string; value: number; id?: number };
type Entry = { date: string; exercise: string; type: string; sets: number[] | null; value: number | null; success: number | null };
type ExerciseSummary = {
  exercise: string; displayName: string; totalReps: number | null; trainingDays: number;
  workouts: number; tests: number; bestSet: number | null; bestTest: number | null;
  incompleteWorkouts?: number;
  maxComparison: { count: number; first: Point | null; last: Point | null; change: number | null };
};
export type TrainingReportData = {
  today: string;
  range: { start: string; end: string; days: number };
  activeDays: number; workoutDays: number; testDays: number; completedExerciseEntries: number;
  calendarDays: { date: string; workout: boolean; test: boolean; entries: Entry[] }[];
  perExercise: ExerciseSummary[];
  weight: { count: number; first: Point | null; last: Point | null; change: number | null; points: Point[] };
};

const names: Record<string, string> = { pushups: "Pompki", pullups: "Podciąganie", squats: "Przysiady", abs: "Brzuszki" };
const ink = "#242629";
const muted = "#586168";
const accent = "#b23c15";
const border = "#dfe2e4";
const number = (value: number | null | undefined, digits = 1) => value == null ? "-" : value.toLocaleString("pl-PL", { maximumFractionDigits: digits });
const signed = (value: number, digits = 1) => {
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits;
  return `${rounded > 0 ? "+" : ""}${number(rounded === 0 ? 0 : rounded, digits)}`;
};
const date = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" });
const dayNumber = (value: string) => Date.parse(`${value}T12:00:00Z`) / 86400000;
const label = (item: ExerciseSummary) => names[item.exercise] || item.displayName.slice(0, 80);

let fonts: Promise<string[]> | undefined;
function reportFonts() {
  if (!fonts) fonts = Promise.all([
    new URL("./assets/fonts/Manrope-Regular.ttf", import.meta.url).href,
    new URL("./assets/fonts/BarlowCondensed-SemiBold.ttf", import.meta.url).href,
  ].map(async (url) => {
    const response = await fetch(url).catch(() => { throw new Error("Nie udało się pobrać czcionki raportu. Sprawdź połączenie i spróbuj ponownie."); });
    if (!response.ok) throw new Error("Nie udało się pobrać czcionki raportu. Odśwież aplikację i spróbuj ponownie.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 4 || new DataView(bytes.buffer).getUint32(0) !== 0x00010000) throw new Error("Odśwież dostęp do aplikacji, aby pobrać raport.");
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return btoa(binary);
  })).catch((error) => { fonts = undefined; throw error; });
  return fonts;
}

function activityAnalysis(data: TrainingReportData) {
  const weekly = data.workoutDays * 7 / data.range.days;
  const text: string[] = [];
  if (data.workoutDays) text.push(`Średnia tygodniowa liczba dni z treningiem wynosi ${number(weekly)}.`);
  const days = data.calendarDays.map((item) => item.date).sort();
  let longestGap = 0;
  let gapStart = "", gapEnd = "";
  for (let index = 1; index < days.length; index++) {
    const gap = dayNumber(days[index]) - dayNumber(days[index - 1]) - 1;
    if (gap > longestGap) { longestGap = gap; gapStart = days[index - 1]; gapEnd = days[index]; }
  }
  if (longestGap) text.push(`Najdłuższy odstęp między zapisami aktywności obejmował ${longestGap} ${longestGap === 1 ? "dzień" : "dni"} bez wpisu, pomiędzy ${date(gapStart)} a ${date(gapEnd)}.`);
  if (!data.activeDays) text.push("Brak zapisów aktywności w wybranym okresie.");
  return text;
}

function maxAnalysis(item: ExerciseSummary) {
  const summary = item.maxComparison;
  if (!summary?.last) return `${label(item)}. Brak zapisanego wyniku MAX w tym okresie.`;
  if (summary.change == null) return `${label(item)}. Zapisane wyniki MAX pochodzą z jednego dnia (${summary.count}). Ostatni wynik to ${number(summary.last.value)} powtórzeń. Porównanie w czasie wymaga testów z różnych dni.`;
  const change = summary.change;
  const direction = change > 0 ? "Wynik wzrósł" : "Wynik spadł";
  const outcome = change === 0 ? `Wynik pozostał na poziomie ${number(summary.last.value)} powtórzeń.`
    : `${direction} z ${number(summary.first?.value)} do ${number(summary.last.value)} powtórzeń.`;
  const percentage = change !== 0 && summary.first && summary.first.value > 0 ? ` (${signed(change / summary.first.value * 100)}%)` : "";
  return `${label(item)}. ${outcome} Zmiana wynosi ${signed(change)} powtórzeń${percentage}. Liczba testów w porównaniu wynosi ${summary.count}.`;
}

function weightAnalysis(points: Point[]) {
  if (!points.length) return ["Brak zapisanych pomiarów wagi w wybranym okresie."];
  const first = points[0], last = points[points.length - 1];
  const text: string[] = [];
  if (first.date === last.date) {
    text.push(`Pomiary pochodzą z jednego dnia. Ostatni pomiar to ${number(last.value)} kg. Ocena zmiany w czasie wymaga pomiarów z różnych dni.`);
  } else {
    text.push(`Od ${date(first.date)} do ${date(last.date)} masa ciała zmieniła się z ${number(first.value)} do ${number(last.value)} kg, czyli o ${signed(last.value - first.value)} kg.`);
  }
  // Latest observation per calendar day prevents repeated measurements from
  // changing either week's average by receiving extra statistical weight.
  const daily = [...new Map(points.map((point) => [point.date, point])).values()];
  const beginning = daily.filter((point) => dayNumber(point.date) < dayNumber(first.date) + 7);
  const ending = daily.filter((point) => dayNumber(point.date) > dayNumber(last.date) - 7);
  if (dayNumber(last.date) - dayNumber(first.date) >= 13 && beginning.length >= 2 && ending.length >= 2) {
    const average = (values: Point[]) => values.reduce((sum, point) => sum + point.value, 0) / values.length;
    const initial = average(beginning), final = average(ending);
    text.push(`Średnia z ${beginning.length} dni pomiarowych w pierwszym tygodniu pomiarów (${date(beginning[0].date)} - ${date(beginning[beginning.length - 1].date)}) wynosi ${number(initial)} kg. Średnia z ${ending.length} dni w ostatnim tygodniu (${date(ending[0].date)} - ${date(last.date)}) wynosi ${number(final)} kg. Różnica średnich wynosi ${signed(final - initial)} kg.`);
  } else {
    text.push("Do porównania średniej z pierwszego i ostatniego tygodnia potrzeba dwóch niepokrywających się tygodni, z co najmniej dwoma dniami pomiarowymi w każdym.");
  }
  text.push("Waga opisuje masę ciała. Ocena składu ciała wymaga osobnych pomiarów.");
  return text;
}

/** A compact, selectable-text PDF. Every number comes from the selected period. */
export async function createTrainingReport(data: TrainingReportData) {
  const fontData = await reportFonts();
  const document = new jsPDF({ unit: "mm", format: "a4", compress: true });
  document.addFileToVFS("Manrope.ttf", fontData[0]);
  document.addFont("Manrope.ttf", "Manrope", "normal");
  document.addFileToVFS("Barlow.ttf", fontData[1]);
  document.addFont("Barlow.ttf", "Barlow", "normal");
  document.setProperties({ title: "Raport treningowy", subject: `${data.range.start} - ${data.range.end}`, author: "Training App", creator: "Training App" });
  const left = 18, width = 174, bottom = 276;
  let y = 22;

  function textStyle(size = 10, color = ink, heading = false) {
    document.setFont(heading ? "Barlow" : "Manrope", "normal");
    document.setFontSize(size);
    document.setTextColor(color);
  }
  function space(height: number) {
    if (y + height > bottom) { document.addPage(); y = 24; }
  }
  function paragraph(text: string, color = muted) {
    textStyle(9.5, color);
    const lines = document.splitTextToSize(text, width);
    const height = lines.length * 4.8;
    space(height + 4);
    document.text(lines, left, y, { lineHeightFactor: 1.43 });
    y += height + 4;
  }
  function heading(text: string, contentHeight = 12) {
    space(contentHeight + 15);
    y += 6;
    textStyle(18, ink, true);
    document.text(text, left, y);
    y += 9;
  }
  function cards(items: { name: string; value: string }[]) {
    space(25);
    const cardWidth = (width - (items.length - 1) * 4) / items.length;
    items.forEach((item, index) => {
      const x = left + index * (cardWidth + 4);
      document.setFillColor("#f5f5f3");
      document.roundedRect(x, y - 1, cardWidth, 23, 2, 2, "F");
      textStyle(8, muted);
      document.text(item.name, x + 4, y + 5);
      textStyle(20, ink, true);
      document.text(item.value, x + 4, y + 15);
    });
    y += 30;
  }
  function table(headers: string[], rows: string[][], widths: number[]) {
    const header = () => {
      textStyle(8.3, muted);
      document.setFillColor("#f5f5f3");
      document.rect(left, y - 4, width, 10, "F");
      let x = left;
      headers.forEach((value, index) => { document.text(value, x + 2, y + 1); x += widths[index]; });
      y += 12;
    };
    space(28);
    header();
    rows.forEach((row) => {
      textStyle(9);
      const lines = row.map((value, index) => document.splitTextToSize(value, widths[index] - 4));
      const height = Math.max(...lines.map((value) => value.length)) * 4.5 + 6;
      if (y + height > bottom) { document.addPage(); y = 24; header(); textStyle(9); }
      let x = left;
      lines.forEach((value, index) => { document.text(value, x + 2, y, { lineHeightFactor: 1.4 }); x += widths[index]; });
      y += height;
      document.setDrawColor(border);
      document.setLineWidth(0.2);
      document.line(left, y - 4, left + width, y - 4);
    });
    y += 3;
  }
  function chart(points: { date: string; value: number }[], unit: string, bars = false) {
    if (!points.length) return;
    const height = bars ? 32 : 52;
    space(height + 15);
    const x = left + 15, plotWidth = width - 19, top = y;
    const values = points.map((point) => point.value);
    let low = bars ? 0 : Math.min(...values), high = Math.max(...values);
    if (low === high) { low = bars ? 0 : low - 0.5; high += bars ? 1 : 0.5; }
    const padding = bars ? 0 : (high - low) * 0.12;
    low -= padding; high += padding;
    const first = dayNumber(points[0].date), last = dayNumber(points[points.length - 1].date);
    const position = (point: Point) => ({
      x: x + (last === first ? plotWidth / 2 : (dayNumber(point.date) - first) / (last - first) * plotWidth),
      y: top + height - (point.value - low) / (high - low) * height,
    });
    for (let index = 0; index < 3; index++) {
      const lineY = top + height * index / 2;
      document.setDrawColor(border); document.setLineWidth(0.2);
      document.line(x, lineY, x + plotWidth, lineY);
      textStyle(8, muted);
      document.text(number(high - (high - low) * index / 2), x - 3, lineY + 1, { align: "right" });
    }
    document.setDrawColor(accent); document.setFillColor(accent); document.setLineWidth(0.65);
    points.forEach((point, index) => {
      const current = position(point);
      if (bars) {
        const barWidth = Math.min(5, plotWidth / Math.max(1, points.length) * 0.6);
        document.rect(Math.max(x, Math.min(x + plotWidth - barWidth, current.x - barWidth / 2)), current.y, barWidth, top + height - current.y, "F");
      } else {
        if (index) { const previous = position(points[index - 1]); document.line(previous.x, previous.y, current.x, current.y); }
        if (points.length <= 60) document.circle(current.x, current.y, 0.8, "F");
      }
    });
    textStyle(8, muted);
    document.text(date(points[0].date), x, top + height + 6);
    if (first !== last) document.text(date(points[points.length - 1].date), x + plotWidth, top + height + 6, { align: "right" });
    document.text(unit, x, top - 3);
    y += height + 16;
  }

  textStyle(11, accent, true); document.text("TRAINING APP", left, y);
  y += 13;
  textStyle(31, ink, true); document.text("Raport treningowy", left, y);
  y += 9;
  textStyle(11); document.text(`${date(data.range.start)} - ${date(data.range.end)}`, left, y);
  y += 7;
  textStyle(8, muted);
  document.text(`Wygenerowano ${new Date().toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", dateStyle: "short", timeStyle: "short" })}`, left, y);
  y += 13;
  cards([
    { name: "Dni z treningiem", value: number(data.workoutDays) },
    { name: "Dni z testem MAX", value: number(data.testDays) },
    { name: "Wpisy ćwiczeń", value: number(data.completedExerciseEntries) },
    { name: "Dni aktywne", value: `${number(data.activeDays)} / ${number(data.range.days)}` },
  ]);
  heading("Regularność treningów");
  activityAnalysis(data).forEach((text) => paragraph(text));
  const weekly = new Map<string, number>();
  data.calendarDays.filter((item) => item.workout).forEach((item) => {
    const current = new Date(`${item.date}T12:00:00Z`);
    current.setUTCDate(current.getUTCDate() - (current.getUTCDay() + 6) % 7);
    const key = current.toISOString().slice(0, 10);
    weekly.set(key, (weekly.get(key) || 0) + 1);
  });
  if (data.workoutDays) {
    const week = new Date(`${data.range.start}T12:00:00Z`);
    week.setUTCDate(week.getUTCDate() - (week.getUTCDay() + 6) % 7);
    const weeks: Point[] = [];
    while (week.toISOString().slice(0, 10) <= data.range.end) {
      const key = week.toISOString().slice(0, 10);
      weeks.push({ date: key, value: weekly.get(key) || 0 });
      week.setUTCDate(week.getUTCDate() + 7);
    }
    chart(weeks, "dni z treningiem w tygodniu", true);
    paragraph("Tygodnie na brzegach wykresu obejmują dni wybranego okresu.");
  }
  heading("Zapisana praca treningowa", 70);
  table(["Ćwiczenie", "Dni treningowe", "Wpisy", "Powtórzenia", "Najlepsza seria"], data.perExercise.map((item) => [
    label(item), number(item.trainingDays), number(item.workouts), number(item.totalReps), number(item.bestSet),
  ]), [35, 35, 24, 39, 41]);
  const measuredExercises = data.perExercise.filter((item) => item.maxComparison?.last);
  if (measuredExercises.length) {
    document.addPage(); y = 24;
    heading("Wyniki testów MAX", 90);
    paragraph("Porównanie pierwszego i ostatniego testu z wybranego okresu. Rekord dotyczy tego samego okresu.");
    table(["Ćwiczenie", "Pierwszy MAX", "Ostatni MAX", "Zmiana", "Rekord"], data.perExercise.map((item) => {
      const summary = item.maxComparison;
      const point = (value: Point | null) => value ? `${number(value.value)} powt.\n${date(value.date)}` : "-";
      return [label(item), point(summary?.first), point(summary?.last), summary?.change == null ? "-" : `${signed(summary.change)} powt.`, number(item.bestTest)];
    }), [34, 42, 42, 30, 26]);
    measuredExercises.forEach((item) => paragraph(maxAnalysis(item)));
  } else {
    heading("Wyniki testów MAX");
    paragraph("Brak zapisanych wyników testów MAX w wybranym okresie.");
  }

  const weightPoints = [...(data.weight.points || [])].sort((a, b) => a.date.localeCompare(b.date) || (a.id || 0) - (b.id || 0));
  if (weightPoints.length && data.activeDays) { document.addPage(); y = 24; }
  space(90);
  textStyle(28, ink, true); document.text("Waga", left, y); y += 13;
  const firstWeight = weightPoints[0], lastWeight = weightPoints[weightPoints.length - 1];
  const weightChange = firstWeight && lastWeight && firstWeight.date !== lastWeight.date ? lastWeight.value - firstWeight.value : null;
  cards([
    { name: "Pierwszy pomiar", value: firstWeight ? `${number(firstWeight.value)} kg` : "-" },
    { name: "Ostatni pomiar", value: lastWeight ? `${number(lastWeight.value)} kg` : "-" },
    { name: "Zmiana masy", value: weightChange == null ? "-" : `${signed(weightChange)} kg` },
    { name: "Liczba pomiarów", value: number(weightPoints.length) },
  ]);
  if (weightPoints.length) chart(weightPoints, "masa ciała (kg)");
  weightAnalysis(weightPoints).forEach((text) => paragraph(text));
  const failed = data.calendarDays.flatMap((day) => day.entries).filter((entry) => entry.type === "workout" && entry.success === 0).length;
  const incomplete = data.perExercise.reduce((sum, item) => sum + (item.incompleteWorkouts || 0), 0);
  if (failed) paragraph(`Wpisy ćwiczeń oznaczone jako nieudana próba: ${failed}. Są uwzględnione w liczbie wykonanych ćwiczeń i zapisanych powtórzeń.`);
  if (incomplete) paragraph(`Niepełne zapisy ćwiczeń: ${incomplete}. Suma powtórzeń obejmuje zachowane serie. Brakujące wyniki pozostają nieustalone.`);
  paragraph("Liczba dni treningowych oznacza różne daty z treningiem. Wpisy ćwiczeń liczą każde ćwiczenie osobno. Dzień z treningiem i testem jest jednym dniem aktywnym.");

  const pages = document.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    document.setPage(page);
    document.setDrawColor(border); document.setLineWidth(0.2); document.line(left, 283, left + width, 283);
    textStyle(8, muted);
    document.text(`Training App · ${date(data.range.start)} - ${date(data.range.end)}`, left, 289);
    document.text(`${page} / ${pages}`, left + width, 289, { align: "right" });
  }
  return { blob: document.output("blob"), filename: `training-report-${data.range.start}_${data.range.end}.pdf` };
}

export async function downloadTrainingReport(blob: Blob, filename: string) {
  if ((window as any).Capacitor?.getPlatform?.() === "android") {
    const { saveAndroidFile } = await import("./nativePlatform");
    await saveAndroidFile(blob, filename);
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
