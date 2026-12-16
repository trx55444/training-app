const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const { openTab } = require('./navigate.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'redesign');
const items = [
  { exercise: 'pushups', displayName: 'Pompki', sets: [14, 18, 14, 14, 20], restSeconds: 60, dayLabel: 'Dzień 2 · Cykl 3' },
  { exercise: 'abs', displayName: 'Brzuszki', sets: [24, 30, 24, 24, 35], restSeconds: 60, dayLabel: 'Dzień 4 · Cykl 2' },
];

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, { items, ...options });
    await f.page.route('**/api/profile', route => route.fulfill({ json: {
      displayName: 'Max', today: '2026-10-25', avatar: 'user', avatarColor: 'lime',
      latest: { weight_kg: { date: '2026-10-24', value: 81.5 } }, measurements: [],
    } }));
    await f.page.route('**/api/dashboard', route => route.fulfill({ json: { date: '2026-10-25', today: options.items || items, ...options.dashboard } }));
    try { await run(f); assert.deepEqual(f.errors, []); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  try {
    for (const width of [320, 390, 768, 1440]) await test(`Dashboard and workout remain usable at ${width}px`, { width }, async ({ page, start }) => {
      await page.goto(baseURL);
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      await page.getByText('81,5 kg', { exact: true }).waitFor();
      const navigation = page.getByRole('navigation', { name: 'Nawigacja główna' });
      assert.deepEqual(await navigation.getByRole('tab').allTextContents(), ['Dzisiaj', 'Plan', 'Wyniki', 'Historia']);
      assert.equal(await page.getByRole('button', { name: 'Zrob backup', exact: true }).count(), 0);
      assert.equal(await page.locator('.exercise-row').count(), 2);
      assert.equal(await page.locator('.today-week time').count(), 7);
      assert.equal(await page.locator('.today-week [aria-current="date"] time').getAttribute('datetime'), '2026-10-25');
      assert.equal(await page.locator('.today-week time').first().getAttribute('datetime'), '2026-10-19');
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `today-${width}.png`), fullPage: true });
      if (width < 750) {
        const bounds = await navigation.boundingBox();
        const viewport = page.viewportSize();
        assert(bounds.y + bounds.height <= viewport.height + 1, 'Bottom navigation stays in the viewport');
      }
      await openTab(page, 'Kopie');
      await page.getByRole('heading', { name: 'Kopie bezpieczenstwa', exact: true }).waitFor();
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      await start();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `workout-${width}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `rest-${width}.png`), fullPage: true });
    });
    for (const width of [390, 1440]) await test(`Primary navigation supports the keyboard at ${width}px`, { width }, async ({ page }) => {
      await page.goto(baseURL);
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      const primary = page.getByRole('navigation', { name: 'Nawigacja główna' });
      const today = primary.getByRole('tab', { name: 'Dzisiaj', exact: true });
      await today.focus();
      await today.press(width > 750 ? 'ArrowDown' : 'ArrowRight');
      await page.getByRole('heading', { name: 'Plan treningowy', exact: true }).waitFor();
      assert.equal(await primary.getByRole('tab', { name: 'Plan', exact: true }).getAttribute('aria-selected'), 'true');
      await primary.getByRole('tab', { name: 'Wyniki', exact: true }).click();
      await page.getByRole('tab', { name: 'Analityka', exact: true }).click();
      assert.equal(await primary.getByRole('tab', { name: 'Wyniki', exact: true }).getAttribute('aria-selected'), 'true');
      await noOverflow(page);
    });
    await test('Empty dashboard has no invented duration and cannot start a session', { width: 390, items: [] }, async ({ page }) => {
      await page.goto(baseURL);
      await page.getByRole('heading', { name: 'Dzisiaj bez treningu.', exact: true }).waitFor();
      assert(await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).isDisabled());
      assert.equal(await page.locator('.session-metrics strong').last().innerText(), '—');
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'empty-mobile.png'), fullPage: true });
    });
    for (const width of [390, 1440]) await test(`Completed training survives reload at ${width}px`, { width, items: [], dashboard: { completedToday: true } }, async ({ page }) => {
      await page.goto(baseURL);
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.getByRole('heading', { name: 'Dzisiejszy trening ukończony.', exact: true }).waitFor();
        await page.getByText('Ukończony', { exact: true }).waitFor();
        assert.equal(await page.getByRole('heading', { name: 'Dzisiaj bez treningu.', exact: true }).count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).count(), 0);
        assert(await page.getByRole('button', { name: 'Zobacz swoje wyniki', exact: true }).isEnabled());
        await noOverflow(page);
        if (!attempt) await page.reload();
      }
      await page.screenshot({ path: path.join(output, `completed-${width}.png`), fullPage: true });
    });
    await test('An available workout stays actionable after an earlier abs-only session', { items: [items[0]], dashboard: { completedToday: false } }, async ({ page }) => {
      await page.goto(baseURL);
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      assert.equal(await page.getByRole('heading', { name: 'Dzisiejszy trening ukończony.', exact: true }).count(), 0);
      assert.equal(await page.locator('.exercise-row[data-exercise="pushups"]').count(), 1);
      assert.equal(await page.locator('.exercise-row[data-exercise="abs"]').count(), 0);
      await page.reload();
      await page.locator('.exercise-row[data-exercise="pushups"]').waitFor();
      assert(await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).isEnabled());
    });
    await test('A mixed pushups and abs MAX session preserves both results before completing the day', { items: [
      { exercise: 'pushups', displayName: 'Pompki', sets: [5], restSeconds: 60 },
      { exercise: 'abs', displayName: 'Brzuszki', sets: [], restSeconds: 0, isTest: true },
    ] }, async ({ page, start, state }) => {
      const mixed = [{ exercise: 'pushups', displayName: 'Pompki', sets: [5], restSeconds: 60 },
        { exercise: 'abs', displayName: 'Brzuszki', sets: [], restSeconds: 0, isTest: true }];
      await page.route('**/api/dashboard', route => route.fulfill({ json: {
        date: '2026-11-04', today: state.complete ? [] : mixed, completedToday: Boolean(state.complete),
      } }));
      await start();
      await page.getByRole('button', { name: 'Zapisz wynik', exact: true }).click();
      await page.getByRole('button', { name: 'Pomin przerwe', exact: true }).click();
      await page.getByRole('heading', { name: 'Test', exact: true }).waitFor();
      assert.equal(await page.getByLabel('Wynik', { exact: true }).inputValue(), '');
      await page.getByLabel('Wynik', { exact: true }).fill('60');
      await page.getByRole('button', { name: 'Zakoncz trening', exact: true }).click();
      await page.getByRole('button', { name: 'Wroc do panelu', exact: true }).click();
      await page.getByRole('heading', { name: 'Dzisiejszy trening ukończony.', exact: true }).waitFor();
      assert.equal(state.completions, 1);
      assert.deepEqual(Object.values(state.complete.progress.done).map(({ exercise, kind, value }) => ({ exercise, kind, value })), [
        { exercise: 'pushups', kind: 'set', value: 5 }, { exercise: 'abs', kind: 'test', value: 60 },
      ]);
    });
    await test('Active session takes priority over completion message', { items: [], dashboard: { completedToday: true, activeSession: { id: 99 } } }, async ({ page }) => {
      await page.goto(baseURL);
      await page.getByRole('heading', { name: 'Dokończ trening.', exact: true }).waitFor();
      assert(await page.getByRole('button', { name: 'Wznow trening', exact: true }).isEnabled());
      assert.equal(await page.getByRole('heading', { name: 'Dzisiejszy trening ukończony.', exact: true }).count(), 0);
    });
    await test('Returning from saved workout shows completion after reload', { items: [{ exercise: 'pushups', displayName: 'Pompki', sets: [5], restSeconds: 60 }] }, async ({ page, start, state }) => {
      await page.route('**/api/dashboard', route => route.fulfill({ json: { date: '2026-10-25', today: state.complete ? [] : [{ exercise: 'pushups', displayName: 'Pompki', sets: [5], restSeconds: 60 }], completedToday: Boolean(state.complete) } }));
      await start();
      await page.getByRole('button', { name: 'Zakoncz trening', exact: true }).click();
      await page.getByRole('button', { name: 'Wroc do panelu', exact: true }).click();
      await page.getByRole('heading', { name: 'Dzisiejszy trening ukończony.', exact: true }).waitFor();
      await page.reload();
      await page.getByRole('heading', { name: 'Dzisiejszy trening ukończony.', exact: true }).waitFor();
      assert.equal(state.completions, 1);
    });
    console.log(`${passed} redesign scenarios passed; screenshots: ${output}`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
