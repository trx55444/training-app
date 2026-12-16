const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'analytics');
const names = { pushups: 'Pompki', pullups: 'Podciaganie', squats: 'Przysiady', abs: 'Brzuszki' };
function comparison(points) {
  points.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const first = points[0] || null, last = points.at(-1) || null;
  return { count: points.length, first, last, change: first && first.date !== last.date ? Math.round((last.value - first.value) * 10) / 10 : null };
}
function response(params, rows, weights) {
  const mode = params.get('mode') || 'year', year = params.get('year') || '2026', month = (params.get('month') || '10').padStart(2, '0');
  const start = mode === 'range' ? params.get('start') : mode === 'month' ? `${year}-${month}-01` : `${year}-01-01`;
  const requestedEnd = mode === 'range' ? params.get('end') : mode === 'month' ? `${year}-${month}-${new Date(Number(year), Number(month), 0).getDate()}` : `${year}-12-31`;
  const end = requestedEnd < '2026-10-08' ? requestedEnd : '2026-10-08';
  const filtered = rows.filter((row) => row.date >= start && row.date <= end);
  const calendar = new Map();
  for (const entry of filtered) {
    if (!calendar.has(entry.date)) calendar.set(entry.date, { date: entry.date, workout: false, test: false, entries: [] });
    const day = calendar.get(entry.date); day[entry.type] = true; day.entries.push(entry);
  }
  const calendarDays = [...calendar.values()].sort((a, b) => a.date.localeCompare(b.date));
  const perExercise = Object.entries(names).map(([exercise, displayName]) => {
    const entries = filtered.filter((row) => row.exercise === exercise), workouts = entries.filter((row) => row.type === 'workout'), tests = entries.filter((row) => row.type === 'test');
    const values = workouts.flatMap((row) => row.sets || []), totalReps = values.reduce((sum, value) => sum + value, 0), trainingDays = new Set(workouts.map((row) => row.date)).size;
    return { exercise, displayName, totalReps, workouts: workouts.length, tests: tests.length, trainingDays,
      averagePerTrainingDay: trainingDays ? totalReps / trainingDays : null, averagePerWorkout: workouts.length ? totalReps / workouts.length : null,
      bestSet: values.length ? Math.max(...values) : null, bestTest: tests.length ? Math.max(...tests.map((row) => row.value || 0)) : null,
      maxComparison: comparison(tests.filter((row) => row.value > 0).map(({ id, date, value }) => ({ id, date, value }))) };
  });
  const cursor = new Date(`${start}T12:00:00Z`); cursor.setUTCDate(cursor.getUTCDate() - (cursor.getUTCDay() + 6) % 7);
  const weekly = [];
  while (cursor.toISOString().slice(0, 10) <= end) {
    const date = cursor.toISOString().slice(0, 10), week = { date, ...Object.fromEntries(Object.keys(names).map((key) => [key, 0])) };
    const next = new Date(cursor); next.setUTCDate(next.getUTCDate() + 7);
    for (const row of filtered) if (row.type === 'workout' && row.date >= date && row.date < next.toISOString().slice(0, 10)) week[row.exercise] += row.sets.reduce((sum, value) => sum + value, 0);
    weekly.push(week); cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  const points = weights.filter((row) => row.date >= start && row.date <= end && row.value !== null);
  return { today: '2026-10-08', year: 2026, range: { mode, start, end, days: Math.round((new Date(end) - new Date(start)) / 86400000) + 1 }, availableYears: [2026, 2025, 2024, 2023],
    activeDays: calendarDays.length, workoutDays: calendarDays.filter((row) => row.workout).length, testDays: calendarDays.filter((row) => row.test).length,
    completedExerciseEntries: filtered.filter((row) => row.type === 'workout').length, perExercise, weekly, calendarDays, weight: { ...comparison(points), points } };
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    await f.page.clock.install({ time: new Date('2026-10-08T10:00:00Z') });
    const state = { status: 200, calls: [], writes: [], delay: 0, weights: [{ id: 1, date: '2026-10-01', value: 82 }, { id: 2, date: '2026-10-08', value: 81.5 }], rows: [
      { id: 1, date: '2026-10-08', type: 'workout', exercise: 'pushups', displayName: 'Pompki', sets: [10, 12, 10, 10, 15], value: null, success: 1 },
      { id: 2, date: '2026-10-08', type: 'test', exercise: 'pullups', displayName: 'Podciaganie', sets: null, value: 9, success: 1 },
      { id: 3, date: '2026-10-07', type: 'workout', exercise: 'abs', displayName: 'Brzuszki', sets: [5, 6, 6, 5, 5, 8], value: null, success: 0 },
      { id: 4, date: '2026-10-01', type: 'test', exercise: 'pushups', displayName: 'Pompki', sets: null, value: 22, success: 1 },
      { id: 5, date: '2026-09-29', type: 'workout', exercise: 'squats', displayName: 'Przysiady', sets: [16, 14, 16, 18, 25], value: null, success: 1 },
      { id: 6, date: '2025-12-31', type: 'test', exercise: 'abs', displayName: 'Brzuszki', sets: null, value: 40, success: 1 },
      { id: 7, date: '2024-02-29', type: 'workout', exercise: 'abs', displayName: 'Brzuszki', sets: [5, 6], value: null, success: 1 },
    ] };
    f.page.on('request', (request) => { if (request.url().includes('/api/') && request.method() !== 'GET') state.writes.push(request.url()); });
    await f.page.route('**/api/analytics**', async (route) => {
      assert.equal(route.request().headers().authorization, 'Bearer test-token');
      assert.equal(route.request().method(), 'GET');
      const params = new URL(route.request().url()).searchParams; state.calls.push(params.toString());
      const payload = response(params, state.rows, state.weights), delay = state.delay;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        if (state.status !== 200) return await route.fulfill({ status: state.status, json: { detail: 'Nie udalo sie pobrac okresu' } });
        await route.fulfill({ json: payload });
      } catch (error) { if (!f.page.isClosed() && !/closed|aborted|handled/i.test(error.message)) throw error; }
    });
    const panel = f.page.getByRole('tabpanel', { name: 'Analityka', exact: true });
    async function open() {
      await f.page.goto(baseURL); await openTab(f.page, 'Analityka');
      await panel.getByRole('heading', { name: 'Kalendarz aktywnosci', exact: true }).waitFor();
    }
    async function choose(label, option) {
      await panel.getByRole('textbox', { name: label, exact: true }).click(); await f.page.getByRole('option', { name: option, exact: true }).click();
    }
    async function mode(label) { await panel.getByLabel('Rodzaj okresu', { exact: true }).locator('label').filter({ hasText: new RegExp(`^${label}$`) }).click(); }
    try { await run({ ...f, state, panel, open, choose, mode }); assert.deepEqual(f.errors, []); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  try {
    async function downloadReport(page, panel, filename) {
      const download = page.waitForEvent('download');
      await panel.getByRole('button', { name: 'Pobierz raport PDF', exact: true }).click();
      const file = await download;
      assert.equal(file.suggestedFilename(), filename);
      const destination = path.join(output, filename);
      await file.saveAs(destination);
      assert.equal(fs.readFileSync(destination).subarray(0, 5).toString(), '%PDF-');
      return execFileSync('pdftotext', [destination, '-'], { encoding: 'utf8' });
    }
    await test('PDF includes actual MAX improvement, decline and weight change without any writes', {}, async ({ page, panel, state, open }) => {
      state.rows.push({ id: 8, date: '2026-10-08', type: 'test', exercise: 'pushups', value: 25 },
        { id: 9, date: '2026-09-01', type: 'test', exercise: 'pullups', value: 15 });
      await open();
      const text = await downloadReport(page, panel, 'training-report-2026-01-01_2026-10-08.pdf');
      for (const expected of ['Raport treningowy', '22 powt.', '25 powt.', '+3 powt.', '-6 powt.', '+13,6%', 'Wynik spadł', '82 kg', '81,5 kg', '-0,5 kg']) assert(text.includes(expected), expected);
      assert.deepEqual(state.writes, []);
    });
    await test('PDF uses the applied range while draft dates remain unapplied', { width: 320 }, async ({ page, panel, open, mode }) => {
      await open(); await mode('Zakres');
      await panel.getByRole('button', { name: '2026-10-08: Trening i test', exact: true }).waitFor();
      await panel.getByLabel('Od', { exact: true }).fill('2026-10-07');
      await downloadReport(page, panel, 'training-report-2026-10-01_2026-10-08.pdf');
      await panel.getByRole('button', { name: 'Zastosuj', exact: true }).click();
      await panel.getByText('2 / 2', { exact: true }).waitFor();
      const text = await downloadReport(page, panel, 'training-report-2026-10-07_2026-10-08.pdf');
      assert(!text.includes('22 powt.'));
      assert(text.includes('Pomiary pochodzą z jednego dnia'));
      await noOverflow(page);
    });
    await test('PDF with an empty period explains missing data', {}, async ({ page, panel, open, choose }) => {
      await open(); await choose('Rok', '2023');
      await panel.getByText('0 / 365', { exact: true }).waitFor();
      const text = await downloadReport(page, panel, 'training-report-2023-01-01_2023-12-31.pdf');
      assert(text.includes('Brak zapisów aktywności'));
      assert(text.includes('Brak zapisanych pomiarów wagi'));
      assert(!text.includes('Wynik wzrósł'));
    });
    await test('PDF averages use separate weeks and one latest observation per date', {}, async ({ page, panel, state, open }) => {
      state.weights = [
        { id: 1, date: '2026-09-01', value: 80 }, { id: 2, date: '2026-09-02', value: 82 }, { id: 3, date: '2026-09-03', value: 84 },
        { id: 4, date: '2026-10-01', value: 78 }, { id: 5, date: '2026-10-02', value: 200 }, { id: 6, date: '2026-10-02', value: 79 }, { id: 7, date: '2026-10-03', value: 80 },
      ];
      await open();
      const text = await downloadReport(page, panel, 'training-report-2026-01-01_2026-10-08.pdf');
      assert(text.replace(/\s+/g, ' ').includes('Różnica średnich wynosi -3 kg.'));
    });
    await test('PDF font download failure is visible and can be retried', {}, async ({ page, panel, open }) => {
      await open();
      await page.route('**/assets/Manrope-Regular-*.ttf', (route) => route.abort('failed'));
      await panel.getByRole('button', { name: 'Pobierz raport PDF', exact: true }).click();
      await panel.getByRole('alert').getByText(/Nie udało się pobrać czcionki raportu/).waitFor();
      await page.unroute('**/assets/Manrope-Regular-*.ttf');
      await downloadReport(page, panel, 'training-report-2026-01-01_2026-10-08.pdf');
    });
    for (const width of [320, 390, 1440]) await test(`Calendar, series and per-exercise totals fit ${width}px`, { width }, async ({ page, panel, open }) => {
      await open(); await panel.getByRole('button', { name: '2026-10-08: Trening i test', exact: true }).click();
      await panel.getByText('1: 10 | 2: 12 | 3: 10 | 4: 10 | 5: 15', { exact: true }).waitFor();
      await panel.getByText('9 powtorzen MAX', { exact: true }).waitFor();
      await noOverflow(page);
      assert.equal(await panel.getByRole('button', { name: '2026-10-09: Poza okresem', exact: true }).isDisabled(), true);
      assert.equal(await panel.getByRole('img', { name: 'Tygodniowe powtorzenia osobno dla kazdego cwiczenia' }).locator('.recharts-line-curve').count(), 4);
      await panel.getByRole('region', { name: 'Waga w wybranym okresie' }).getByText('Zmiana: -0,5 kg', { exact: true }).waitFor();
      await page.screenshot({ path: path.join(output, `calendar-${width}.png`), fullPage: true });
    });
    await test('No-record day remains neutral and unsuccessful attempt is visible', {}, async ({ panel, open }) => {
      await open(); await panel.getByRole('button', { name: '2026-10-06: Brak zapisu', exact: true }).click();
      await panel.getByText('Brak zapisanego treningu ani testu w tym dniu.', { exact: true }).waitFor();
      await panel.getByRole('button', { name: '2026-10-07: Trening', exact: true }).click();
      await panel.getByText('Zapis oznaczony jako nieudany.', { exact: true }).waitFor();
    });
    await test('Month selection updates every report and disables outside navigation', {}, async ({ panel, open, mode, choose, state }) => {
      await open(); await mode('Miesiac'); await choose('Miesiac', 'Wrzesien');
      await panel.getByRole('button', { name: '2026-09-29: Trening', exact: true }).waitFor();
      assert(await panel.getByRole('button', { name: 'Poprzedni miesiac', exact: true }).isDisabled());
      assert(await panel.getByRole('button', { name: 'Nastepny miesiac', exact: true }).isDisabled());
      assert.equal(await panel.getByText('1 / 30', { exact: true }).count(), 1);
      assert(state.calls.some((query) => query === 'mode=month&year=2026&month=9'));
      assert.equal(await panel.getByRole('button', { name: /^2026-10/ }).count(), 0);
    });
    await test('Past year and month navigation use actual history dates', {}, async ({ panel, open, choose }) => {
      await open(); await choose('Rok', '2025'); await panel.getByRole('button', { name: '2025-12-31: Test', exact: true }).click();
      await panel.getByText('40 powtorzen MAX', { exact: true }).waitFor();
      assert.equal(await panel.getByText('1 / 365', { exact: true }).count(), 1);
      await panel.getByRole('button', { name: 'Poprzedni miesiac', exact: true }).click();
      await panel.getByRole('button', { name: '2025-11-30: Brak zapisu', exact: true }).waitFor();
      assert.equal(await panel.getByText('40 powtorzen MAX', { exact: true }).count(), 0);
    });
    await test('Leap February displays 29 days and correct denominator', {}, async ({ panel, open, mode, choose }) => {
      await open(); await choose('Rok', '2024'); await mode('Miesiac'); await choose('Miesiac', 'Luty');
      await panel.getByRole('button', { name: '2024-02-29: Trening', exact: true }).waitFor();
      assert.equal(await panel.getByText('1 / 29', { exact: true }).count(), 1);
      assert.equal(await panel.getByRole('button', { name: /^2024-02-/ }).count(), 29);
    });
    await test('Custom range applies only on submit and excludes outside dates', { width: 320 }, async ({ page, panel, open, mode, state }) => {
      await open(); await mode('Zakres'); await panel.getByRole('button', { name: '2026-10-08: Trening i test', exact: true }).waitFor();
      const calls = state.calls.length;
      await panel.getByLabel('Od', { exact: true }).fill('2026-09-29'); await panel.getByLabel('Do', { exact: true }).fill('2026-10-01');
      assert.equal(state.calls.length, calls);
      await panel.getByRole('button', { name: 'Zastosuj', exact: true }).click(); await panel.getByText('2 / 3', { exact: true }).waitFor();
      assert(await panel.getByRole('button', { name: '2026-10-02: Poza okresem', exact: true }).isDisabled());
      await panel.getByRole('button', { name: 'Poprzedni miesiac', exact: true }).click(); await panel.getByRole('button', { name: '2026-09-29: Trening', exact: true }).click();
      await panel.getByText('1: 16 | 2: 14 | 3: 16 | 4: 18 | 5: 25', { exact: true }).waitFor();
      assert(await panel.getByRole('button', { name: '2026-09-28: Poza okresem', exact: true }).isDisabled());
      await noOverflow(page); await page.screenshot({ path: path.join(output, 'custom-range-320.png'), fullPage: true });
    });
    await test('Reversed and future range cannot be applied', {}, async ({ panel, open, mode, state }) => {
      await open(); await mode('Zakres'); await panel.getByRole('button', { name: '2026-10-08: Trening i test', exact: true }).waitFor();
      await panel.getByLabel('Od', { exact: true }).fill('2026-10-08'); await panel.getByLabel('Do', { exact: true }).fill('2026-10-07');
      assert(await panel.getByRole('button', { name: 'Zastosuj', exact: true }).isDisabled());
      await panel.getByLabel('Do', { exact: true }).fill('2026-10-09'); assert(await panel.getByRole('button', { name: 'Zastosuj', exact: true }).isDisabled());
      assert(!state.calls.some((query) => query.includes('2026-10-09')));
    });
    await test('Empty period keeps calendar neutral and has no fake MAX records', {}, async ({ panel, open, state }) => {
      state.rows = []; await open(); await panel.getByText('Brak zapisanej aktywnosci w tym okresie.', { exact: true }).waitFor();
      await panel.getByText('Brak zapisanych serii treningowych w tym okresie.', { exact: true }).waitFor();
      assert.equal(await panel.locator('.calendar-workout,.calendar-test,.calendar-mixed').count(), 0);
      assert.equal(await panel.getByText('0 / 281', { exact: true }).count(), 1);
    });
    await test('Error and retry preserve chosen filter without showing stale totals', {}, async ({ panel, page, open, mode, state }) => {
      await open(); state.status = 500; await mode('Miesiac'); await panel.getByRole('alert').waitFor();
      assert.equal(await panel.getByRole('heading', { name: 'Kalendarz aktywnosci', exact: true }).count(), 0);
      state.status = 200; await panel.getByRole('button', { name: 'Sprobuj ponownie', exact: true }).click();
      await panel.getByRole('button', { name: '2026-10-08: Trening i test', exact: true }).waitFor();
      assert.equal(state.calls.at(-1), 'mode=month&year=2026&month=10'); await noOverflow(page);
    });
    await test('Late previous response cannot overwrite the new selected year', {}, async ({ panel, open, state, choose }) => {
      await open(); state.delay = 300; await choose('Rok', '2025'); state.delay = 0; await choose('Rok', '2024');
      await panel.getByText('1 / 366', { exact: true }).waitFor(); await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(await panel.getByText('1 / 365', { exact: true }).count(), 0);
    });
    await test('Calendar navigation and selection never write training or start sessions', {}, async ({ panel, state, open, choose }) => {
      await open(); await panel.getByRole('button', { name: 'Poprzedni miesiac', exact: true }).click();
      await panel.getByRole('button', { name: '2026-09-29: Trening', exact: true }).click(); await choose('Miesiac kalendarza', 'Styczen 2026');
      assert.deepEqual(state.writes, []); assert.equal(state.calls.length, 1);
    });
    await test('Weight first and last dates, neutral change and proportional time axis', { width: 1440 }, async ({ page, panel, state, open }) => {
      state.weights.splice(1, 0, { id: 3, date: '2026-10-02', value: 83 });
      await open(); const weight = panel.getByRole('region', { name: 'Waga w wybranym okresie' });
      await weight.getByText('82 kg', { exact: true }).waitFor(); await weight.getByText('81,5 kg', { exact: true }).waitFor();
      for (const date of ['2026-10-01', '2026-10-08']) {
        const label = new Date(date + 'T12:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });
        assert.equal(await weight.getByText(label, { exact: true }).count(), 1);
      }
      const dots = await weight.locator('.recharts-line-dot').evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('cx'))));
      assert.equal(dots.length, 3); assert(Math.abs((dots[1] - dots[0]) / (dots[2] - dots[0]) - 1 / 7) < 0.01);
      const delta = weight.getByText('Zmiana: -0,5 kg', { exact: true });
      assert.equal(await delta.evaluate((node) => node.style.color), '');
      await weight.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, 'weight-viewport-1440.png') });
      await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(output, 'weight-and-max-1440.png'), fullPage: true });
    });
    await test('MAX compares chronological tests separately, not best series', {}, async ({ panel, state, open }) => {
      state.rows.push({ id: 8, date: '2026-10-08', type: 'test', exercise: 'pushups', value: 25 }, { id: 9, date: '2026-10-04', type: 'test', exercise: 'pushups', value: 40 });
      await open(); const max = panel.getByRole('group', { name: 'Zmiana MAX: Pompki' });
      await max.getByText('22 powt.', { exact: true }).waitFor(); await max.getByText('25 powt.', { exact: true }).waitFor();
      await max.getByText('Zmiana: +3 powt.', { exact: true }).waitFor();
      assert.equal(await max.getByText('40 powt.', { exact: true }).count(), 0);
      await panel.getByRole('group', { name: 'Zmiana MAX: Podciaganie' }).getByText('Jeden test MAX', { exact: true }).waitFor();
      assert.equal(await panel.getByRole('group', { name: 'Zmiana MAX: Brzuszki' }).getByText(/Zmiana:/).count(), 0);
    });
    await test('Single weight and same-day MAX do not fabricate change', { width: 320 }, async ({ page, panel, state, open }) => {
      state.weights = [state.weights[0]];
      state.rows.push({ id: 9, date: '2026-10-01', type: 'test', exercise: 'pushups', value: 25 });
      await open(); const weight = panel.getByRole('region', { name: 'Waga w wybranym okresie' });
      await weight.getByText('Jeden pomiar', { exact: true }).waitFor(); assert.equal(await weight.getByText(/Zmiana:/).count(), 0);
      const max = panel.getByRole('group', { name: 'Zmiana MAX: Pompki' });
      await max.getByText('Testy z jednego dnia', { exact: true }).waitFor(); assert.equal(await max.getByText(/Zmiana:/).count(), 0);
      await noOverflow(page); await page.screenshot({ path: path.join(output, 'single-results-320.png'), fullPage: true });
    });
    await test('Changing period refreshes weight and MAX, including weight-only year', {}, async ({ panel, state, open, mode, choose }) => {
      state.weights.push({ id: 3, date: '2023-05-01', value: 80 });
      await open(); await mode('Miesiac'); await choose('Miesiac', 'Wrzesien');
      await panel.getByRole('region', { name: 'Waga w wybranym okresie' }).getByText('Brak pomiarow wagi w tym okresie.', { exact: true }).waitFor();
      assert.equal(await panel.getByRole('region', { name: 'Porownanie testow MAX' }).getByText(/Brak wynikow testu MAX/).count(), 4);
      await mode('Rok'); await choose('Rok', '2023');
      await panel.getByRole('region', { name: 'Waga w wybranym okresie' }).getByText('80 kg', { exact: true }).waitFor();
      await panel.getByText('0 / 365', { exact: true }).waitFor(); assert.deepEqual(state.writes, []);
    });
    await test('Weight gain and unchanged MAX display signed and zero results honestly', {}, async ({ panel, state, open }) => {
      state.weights[1].value = 83;
      state.rows.push({ id: 8, date: '2026-10-08', type: 'test', exercise: 'pushups', value: 22 });
      await open(); await panel.getByRole('region', { name: 'Waga w wybranym okresie' }).getByText('Zmiana: +1 kg', { exact: true }).waitFor();
      await panel.getByRole('group', { name: 'Zmiana MAX: Pompki' }).getByText('Zmiana: 0 powt.', { exact: true }).waitFor();
    });
    console.log(`${passed} analytics browser tests passed`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
