const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'plan');
const items = [
  { exercise: 'pushups', displayName: 'Pompki', cycle: '21-25', dayIndex: 2, cycleDays: 6, nextAvailableOn: '2026-10-25', daysUntil: 0, overdueDays: 0, pendingTest: false, status: 'ready', statusLabel: 'Gotowy', sets: [14, 18, 14, 14, 20], restSeconds: 60, lastEvent: { date: '2026-10-23', type: 'workout', success: true }, reason: 'Dzien 2 jest dostepny dzisiaj.' },
  { exercise: 'pullups', displayName: 'Podciąganie', cycle: '6-8', dayIndex: 1, cycleDays: 6, nextAvailableOn: '2026-10-24', daysUntil: 0, overdueDays: 1, pendingTest: true, status: 'overdue', statusLabel: 'Test zaległy', sets: [], lastEvent: { date: '2026-10-21', type: 'workout', success: true }, testReference: { lastTest: { date: '2026-10-01', value: 7 }, record: { date: '2026-09-01', value: 9 } } },
  { exercise: 'squats', displayName: 'Przysiady', cycle: '61-70', dayIndex: 6, cycleDays: 6, nextAvailableOn: '2026-10-28', daysUntil: 3, pendingTest: false, status: 'rest', statusLabel: 'Odpoczynek', sets: [30, 35, 30, 30, 40], restSeconds: 90 },
  { exercise: 'abs', displayName: 'Brzuszki', cycle: '31-40', dayIndex: 1, cycleDays: 6, nextAvailableOn: '2026-10-27', daysUntil: 2, pendingTest: false, status: 'rest', statusLabel: 'Odpoczynek', failureStreak: 1, sets: [20, 24, 20, 20, 28], restSeconds: 45 },
];

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    const state = { items: structuredClone(items), status: 200, writes: [], reads: 0 };
    f.page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') state.writes.push(request.url()); });
    await f.page.route('**/api/plan', route => { state.reads++; return route.fulfill({ status: state.status, json: state.status === 200 ? { date: '2026-10-25', items: state.items } : { detail: 'Plan chwilowo niedostępny' } }); });
    async function open() { await f.page.goto(baseURL); await f.page.getByRole('tab', { name: 'Plan', exact: true }).click(); }
    try { await run({ ...f, state, open }); assert.deepEqual(f.errors, []); assert.deepEqual(state.writes, [], 'Browsing the plan must never change the plan or start a workout'); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  try {
    for (const width of [320, 390, 768, 1440]) await test(`Timeline and selected program fit ${width}px`, { width }, async ({ page, open }) => {
      await open();
      await page.getByRole('heading', { name: 'Plan treningowy', exact: true }).waitFor();
      const detail = page.getByRole('region', { name: 'Plan: Pompki', exact: true });
      await detail.getByText('1 / 6', { exact: true }).waitFor();
      await detail.getByRole('progressbar', { name: 'Ukończone dni cyklu: 1 z 6' }).waitFor();
      assert.equal(await detail.locator('[aria-current="step"]').innerText(), '2');
      const timeline = page.getByRole('region', { name: 'Najbliższe kroki ćwiczeń' });
      assert.deepEqual(await timeline.getByRole('button').evaluateAll(buttons => buttons.map(button => button.dataset.exercise)), ['pullups', 'pushups', 'abs', 'squats']);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `plan-${width}.png`), fullPage: true });
    });
    await test('Overdue MAX keeps its real date and waits for a result before choosing a cycle', {}, async ({ page, open }) => {
      await open(); await page.getByRole('button', { name: 'Szczegóły planu: Podciąganie', exact: true }).click();
      const detail = page.getByRole('region', { name: 'Plan: Podciąganie', exact: true });
      await detail.getByText('6 / 6', { exact: true }).waitFor();
      await detail.getByText('Po teście: nowy cykl', { exact: true }).waitFor();
      await detail.getByRole('region', { name: 'Wyniki MAX: Podciąganie' }).getByText('7 powt.', { exact: true }).waitFor();
      const waiting = page.getByRole('region', { name: 'Czeka na wykonanie', exact: true });
      await waiting.getByText('Czeka od 24 października 2026', { exact: true }).waitFor();
      assert.equal(await detail.getByText('Teraz: regeneracja', { exact: true }).count(), 0);
    });
    await test('Rest shows the next availability and keeps progress visible on a restarted cycle', {}, async ({ page, open }) => {
      await open(); await page.getByRole('button', { name: 'Szczegóły planu: Przysiady, odpoczynek', exact: true }).click();
      const squat = page.getByRole('region', { name: 'Plan: Przysiady', exact: true });
      await squat.getByRole('heading', { name: 'Odpoczynek od przysiadów' }).waitFor();
      await squat.getByText('Dziś bez tego ćwiczenia. Trening od 28 października 2026.', { exact: true }).waitFor();
      assert.equal(await squat.getByText('SERIE NA NASTĘPNY TRENING', { exact: true }).count(), 0);
      assert.equal(await squat.getByRole('button', { name: 'Przejdź do dzisiejszej sesji' }).count(), 0);
      await page.getByRole('button', { name: 'Szczegóły planu: Brzuszki, odpoczynek', exact: true }).click();
      const abs = page.getByRole('region', { name: 'Plan: Brzuszki', exact: true });
      await abs.getByText('0 / 6', { exact: true }).waitFor();
      await abs.getByText('Powtórka cyklu po nieudanym treningu.', { exact: true }).waitFor();
      await abs.getByText('Dziś bez tego ćwiczenia. Trening od 27 października 2026.', { exact: true }).waitFor();
    });
    await test('Pending MAX shows rest until its availability date, then shows the test', { width: 320 }, async ({ page, open, state }) => {
      const pushups = state.items[0];
      Object.assign(pushups, { status: 'rest', statusLabel: 'Odpoczynek', pendingTest: true, nextAvailableOn: '2026-10-26', sets: [] });
      await open();
      const rest = page.getByRole('region', { name: 'Odpoczynek', exact: true });
      const row = rest.getByRole('button', { name: 'Szczegóły planu: Pompki, odpoczynek', exact: true });
      await row.getByText('Odpoczynek od pompek', { exact: true }).waitFor();
      await row.getByText('Test MAX od 26 października 2026', { exact: true }).waitFor();
      const detail = page.getByRole('region', { name: 'Plan: Pompki', exact: true });
      await detail.getByRole('heading', { name: 'Odpoczynek od pompek' }).waitFor();
      await detail.getByText('Dziś bez tego ćwiczenia. Test MAX od 26 października 2026.', { exact: true }).waitFor();
      assert.equal(await detail.getByText('1 × MAX', { exact: true }).count(), 0);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'rest-pending-max-320.png'), fullPage: true });
      Object.assign(pushups, { status: 'test_due', statusLabel: 'Test gotowy', nextAvailableOn: '2026-10-25' });
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      await detail.getByText('1 × MAX', { exact: true }).waitFor();
      assert.equal(await detail.getByRole('heading', { name: 'Odpoczynek od pompek' }).count(), 0);
      await detail.getByRole('button', { name: 'Przejdź do dzisiejszej sesji' }).waitFor();
    });
    await test('Selection survives tab switches and refreshed data replaces the selected program', {}, async ({ page, open, state }) => {
      await open(); await page.getByRole('button', { name: 'Szczegóły planu: Brzuszki' }).click();
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      await page.getByRole('tab', { name: 'Plan', exact: true }).click();
      await page.getByRole('region', { name: 'Plan: Brzuszki' }).getByText('0 / 6', { exact: true }).waitFor();
      assert.equal(state.reads, 1);
      state.items[3].dayIndex = 2; state.items[3].failureStreak = 0;
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      const detail = page.getByRole('region', { name: 'Plan: Brzuszki' });
      await detail.getByText('1 / 6', { exact: true }).waitFor();
      assert.equal(await detail.getByText('Powtórka cyklu po nieudanym treningu.', { exact: true }).count(), 0);
    });
    await test('Read failure shows retry and empty data shows an explicit empty plan', {}, async ({ page, open, state }) => {
      state.status = 503; await open();
      await page.getByRole('alert').getByText('Plan chwilowo niedostępny', { exact: true }).waitFor();
      assert.equal(await page.getByRole('region', { name: 'Najbliższe kroki ćwiczeń' }).count(), 0);
      state.status = 200; state.items = [];
      await page.getByRole('button', { name: 'Ponow', exact: true }).click();
      await page.getByRole('heading', { name: 'Brak ustalonego planu', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Przejdź do Dzisiaj', exact: true }).click();
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
    });
    await test('First MAX with a provisional cycle and missing date never claims a completed cycle', {}, async ({ page, open, state }) => {
      state.items = [{ exercise: 'pushups', displayName: 'Pompki', pendingTest: true, status: 'test_due', cycle: '0-5', dayIndex: 1, cycleDays: 6, lastEvent: null, testReference: { lastTest: null, record: null }, sets: [] }];
      await open();
      await page.getByText('Termin do ustalenia', { exact: true }).waitFor();
      await page.getByText('Cykl ustalany po teście · Test MAX', { exact: true }).waitFor();
      await page.getByText('Zacznij od testu MAX. Dobierzemy program do rzeczywistego wyniku.', { exact: true }).waitFor();
      assert.equal(await page.getByRole('progressbar').count(), 0);
      assert.equal(await page.getByText(/NaN|Invalid Date/).count(), 0);
      await noOverflow(page);
    });
    console.log(`${passed} plan browser scenarios passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
