const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const { openTab } = require('./navigate.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'exercise-details');
const items = [
  { exercise: 'pushups', displayName: 'Pompki', goal: 100, points: [{ date: '2026-08-01', value: 30, id: 1 }, { date: '2026-08-04', value: 15, id: 2 }, { date: '2026-09-03', value: 22, id: 3 }], forecast: { status: 'insufficient', message: 'Za mało aktualnych pomiarów do prognozy.', perWeek: null, sampleCount: 0 } },
  { exercise: 'pullups', displayName: 'Podciąganie', goal: 50, points: [{ date: '2026-08-04', value: 9, id: 4 }, { date: '2026-09-03', value: 6, id: 5 }] },
  { exercise: 'squats', displayName: 'Przysiady', goal: 300, points: [{ date: '2026-09-03', value: 65, id: 6 }] },
  { exercise: 'abs', displayName: 'Brzuszki', goal: 300, points: [] },
];

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    const state = { items: structuredClone(items), reads: 0, writes: [], assets: [] };
    f.page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/') && request.method() !== 'GET') state.writes.push(url.pathname);
      if (url.pathname.endsWith('.js')) state.assets.push(url.pathname);
    });
    await f.page.route('**/api/progress', route => { state.reads++; return route.fulfill({ json: { items: state.items } }); });
    async function open() { await f.page.goto(baseURL); await openTab(f.page, 'Postep'); await f.page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).waitFor(); }
    async function details(name = 'Pompki') { await f.page.getByRole('button', { name: `Szczegóły: ${name}`, exact: true }).click(); await f.page.getByRole('region', { name: `Szczegóły: ${name}`, exact: true }).waitFor(); }
    try { await run({ ...f, state, open, details }); assert.deepEqual(f.errors, []); assert.deepEqual(state.writes, []); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  try {
    for (const width of [320, 390, 768, 1440]) await test(`Overview and exercise details fit ${width}px`, { width }, async ({ page, open, details, state }) => {
      await open();
      assert.equal(await page.locator('svg.recharts-surface').count(), 0);
      assert(!state.assets.some(asset => /(?:ExerciseDetail|LineChart)[-.]/.test(asset)), 'Chart bundle waits for an exercise selection');
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `overview-${width}.png`), fullPage: true });
      await details();
      const detail = page.getByRole('region', { name: 'Szczegóły: Pompki', exact: true });
      await detail.locator('.recharts-line-dots circle').last().waitFor();
      await detail.getByText('22 / 100', { exact: true }).waitFor();
      await detail.locator('.exercise-detail-metrics').getByText('30 powt.', { exact: true }).waitFor();
      await detail.getByText('+7 powt. (+46,7%)', { exact: true }).waitFor();
      assert.equal(await detail.locator('.recharts-line-dots circle').count(), 3);
      const history = detail.getByRole('region', { name: 'Historia testów: Pompki' });
      assert.deepEqual(await history.locator('tbody tr td:first-child').allTextContents(), ['3.09.2026', '4.08.2026', '1.08.2026']);
      assert.deepEqual(await history.locator('tbody tr td:last-child').allTextContents(), ['+7', '-15', '—']);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `details-${width}.png`), fullPage: true });
      assert.equal(state.reads, 1, 'Details reuse the fetched test data');
    });
    await test('Returning restores the trigger focus and changing exercise keeps records separate', {}, async ({ page, open, details, state }) => {
      await open(); await details();
      await page.getByRole('textbox', { name: 'Wybierz ćwiczenie', exact: true }).click();
      await page.getByRole('option', { name: 'Podciąganie', exact: true }).click();
      const detail = page.getByRole('region', { name: 'Szczegóły: Podciąganie', exact: true });
      await detail.getByText('6 / 50', { exact: true }).waitFor();
      await detail.locator('.exercise-detail-metrics').getByText('9 powt.', { exact: true }).waitFor();
      await detail.getByText('-3 powt. (-33,3%)', { exact: true }).waitFor();
      assert.equal(await detail.locator('.exercise-detail-metrics').getByText('30 powt.', { exact: true }).count(), 0);
      await page.getByRole('button', { name: 'Wszystkie ćwiczenia', exact: true }).click();
      await page.waitForFunction(() => document.activeElement?.id === 'progress-detail-pullups');
      assert.equal(state.reads, 1);
    });
    await test('Selected exercise survives navigation and refresh replaces its actual values', {}, async ({ page, open, details, state }) => {
      await open(); await details();
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      assert.equal(await page.locator('svg.recharts-surface').count(), 0);
      await openTab(page, 'Postep');
      await page.getByRole('region', { name: 'Szczegóły: Pompki' }).getByText('22 / 100', { exact: true }).waitFor();
      assert.equal(state.reads, 1);
      state.items[0].points.push({ date: '2026-10-01', value: 24, id: 8 });
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      await page.getByRole('region', { name: 'Szczegóły: Pompki' }).getByText('24 / 100', { exact: true }).waitFor();
      assert.equal(state.reads, 2);
    });
    await test('History expands in batches and keeps chronological deltas', {}, async ({ page, open, details, state }) => {
      state.items[0].points = Array.from({ length: 15 }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, '0')}`, value: i + 1, id: i + 1 }));
      await open(); await details();
      const history = page.getByRole('region', { name: 'Historia testów: Pompki' });
      assert.equal(await history.locator('tbody tr').count(), 10);
      await history.getByRole('button', { name: 'Pokaż kolejne 10 testów' }).click();
      assert.equal(await history.locator('tbody tr').count(), 15);
      assert.equal(await history.locator('tbody tr').last().locator('td').last().innerText(), '—');
      assert.equal(state.reads, 1);
    });
    await test('Empty and single-test exercises never invent comparisons or a zero record', {}, async ({ page, open, details }) => {
      await open(); await details('Brzuszki');
      const empty = page.getByRole('region', { name: 'Szczegóły: Brzuszki' });
      await empty.getByText('Brak testu', { exact: true }).waitFor();
      assert.equal(await empty.locator('svg.recharts-surface').count(), 0);
      assert.equal(await empty.getByText('0 powt.', { exact: true }).count(), 0);
      await page.getByRole('textbox', { name: 'Wybierz ćwiczenie', exact: true }).click();
      await page.getByRole('option', { name: 'Przysiady', exact: true }).click();
      const single = page.getByRole('region', { name: 'Szczegóły: Przysiady' });
      await single.getByText('Brak porównania', { exact: true }).waitFor();
      await single.locator('.recharts-line-dots circle').waitFor();
      assert.equal(await single.locator('.recharts-line-dots circle').count(), 1);
    });
    console.log(`${passed} exercise detail scenarios passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
