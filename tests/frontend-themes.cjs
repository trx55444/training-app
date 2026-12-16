const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const { openTab } = require('./navigate.cjs');
const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'themes');
const key = 'training_color_scheme';

async function scheme(page, value) {
  await page.waitForFunction(value => document.documentElement.dataset.mantineColorScheme === value, value);
}
async function settings(page) { await openTab(page, 'Kopie'); await page.getByRole('region', { name: 'Wygląd aplikacji', exact: true }).waitFor(); }
async function choose(page, label) { await page.locator('.theme-settings:visible').getByText(label, { exact: true }).click(); }
async function contrast(locator) {
  const [fg, bg] = await locator.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
  function luminance(color) {
    const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  }
  const a = luminance(fg), b = luminance(bg);
  assert((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `Primary button needs readable contrast: ${fg} on ${bg}`);
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    try { await run(f); assert.deepEqual(f.errors, []); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  try {
    for (const os of ['light', 'dark']) await test(`First visit uses light even with ${os} OS preferences`, {}, async ({ page }) => {
      await page.emulateMedia({ colorScheme: os });
      await page.goto(baseURL); await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      await scheme(page, 'light');
      await contrast(page.getByRole('button', { name: 'Rozpocznij trening', exact: true }));
      await settings(page); assert(await page.getByRole('radio', { name: 'Jasny', exact: true }).isChecked());
    });
    await test('Explicit choices persist across reload and replace the default', {}, async ({ page }) => {
      await page.goto(baseURL); await settings(page);
      await choose(page, 'Ciemny'); await scheme(page, 'dark');
      assert.equal(await page.evaluate(key => localStorage.getItem(key), key), 'dark');
      await page.reload(); await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor(); await scheme(page, 'dark');
      await settings(page); await choose(page, 'Jasny');
      await page.reload(); await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor(); await scheme(page, 'light');
    });
    await test('Theme changes synchronize with another open tab', {}, async ({ page, context }) => {
      await page.goto(baseURL); await settings(page);
      const other = await context.newPage(); await other.goto(baseURL); await scheme(other, 'light');
      await choose(page, 'Ciemny'); await scheme(other, 'dark');
      await choose(page, 'Jasny'); await scheme(other, 'light');
    });
    for (const saved of ['auto', 'invalid']) await test(`Unrecognized explicit choice ${saved} falls back to light`, {}, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.addInitScript(({ key, saved }) => localStorage.setItem(key, saved), { key, saved });
      await page.goto(baseURL); await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor(); await scheme(page, 'light');
    });
    await test('Login exposes the theme choice and retains it while logging out', {}, async ({ page }) => {
      await page.goto(baseURL); await settings(page);
      await choose(page, 'Ciemny');
      await page.getByRole('button', { name: 'Wyloguj', exact: true }).click();
      await page.getByRole('heading', { name: 'Logowanie', exact: true }).waitFor(); await scheme(page, 'dark');
      await choose(page, 'Jasny'); await scheme(page, 'light');
    });
    await test('Blocked theme storage still permits a live switch without crashing', {}, async ({ page }) => {
      await page.addInitScript(key => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) { if (name === key) throw new Error('Blocked theme storage'); return original.call(this, name, value); };
      }, key);
      await page.goto(baseURL); await settings(page);
      await choose(page, 'Ciemny'); await scheme(page, 'dark');
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
    });
    for (const color of ['light', 'dark']) for (const width of [390, 1440]) await test(`${color} dashboard, plan and chart remain readable at ${width}px`, { width }, async ({ page }) => {
      await page.addInitScript(({ key, color }) => localStorage.setItem(key, color), { key, color });
      await page.route('**/api/plan', route => route.fulfill({ json: { date: '2026-10-25', items: [{ exercise: 'pushups', displayName: 'Pompki', cycle: '21-25', dayIndex: 2, cycleDays: 6, nextAvailableOn: '2026-10-25', status: 'ready', statusLabel: 'Gotowy', sets: [14, 18, 14, 14, 20], restSeconds: 60 }] } }));
      await page.route('**/api/progress', route => route.fulfill({ json: { items: [{ exercise: 'pushups', displayName: 'Pompki', goal: 100, points: [{ date: '2026-08-01', value: 15 }, { date: '2026-08-15', value: 20 }, { date: '2026-09-03', value: 22 }] }] } }));
      await page.goto(baseURL); await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor(); await scheme(page, color);
      await contrast(page.getByRole('button', { name: 'Rozpocznij trening', exact: true })); await noOverflow(page);
      await page.screenshot({ path: path.join(output, `today-${color}-${width}.png`), fullPage: true });
      await page.getByRole('tab', { name: 'Plan', exact: true }).click(); await page.getByRole('region', { name: 'Plan: Pompki' }).waitFor(); await noOverflow(page);
      await page.screenshot({ path: path.join(output, `plan-${color}-${width}.png`), fullPage: true });
      await openTab(page, 'Postep'); await page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click(); await page.locator('svg.recharts-surface').waitFor(); await noOverflow(page);
      const stroke = await page.locator('.recharts-line-curve').getAttribute('stroke');
      assert.equal(stroke, 'var(--training-accent)');
      await page.screenshot({ path: path.join(output, `details-${color}-${width}.png`), fullPage: true });
      assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), color === 'dark' ? '#17191c' : '#f5f5f3');
    });
    await test('Changing theme during rest preserves the active step, results and deadline', {}, async ({ page, start, state }) => {
      await start(); await scheme(page, 'light'); await contrast(page.getByRole('button', { name: 'Zrobione', exact: true }));
      await page.screenshot({ path: path.join(output, 'workout-light.png'), fullPage: true });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click(); await page.getByRole('timer').waitFor();
      const deadline = state.progress.restUntil, index = state.index, done = JSON.stringify(state.progress.done);
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      await choose(page, 'Ciemny'); await scheme(page, 'dark');
      await page.keyboard.press('Escape'); await page.getByRole('timer').waitFor();
      assert.equal(state.progress.restUntil, deadline); assert.equal(state.index, index); assert.equal(JSON.stringify(state.progress.done), done);
      await page.screenshot({ path: path.join(output, 'rest-dark.png'), fullPage: true });
      await page.getByRole('button', { name: 'Pomin przerwe', exact: true }).click();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor(); await contrast(page.getByRole('button', { name: 'Zrobione', exact: true }));
      await page.screenshot({ path: path.join(output, 'workout-dark.png'), fullPage: true });
    });
    console.log(`${passed} theme browser scenarios passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
