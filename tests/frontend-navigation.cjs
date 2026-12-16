const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'navigation');

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    const calls = [], assets = [], warnings = [];
    const state = { value: 22, delay: 0, status: 200, version: 0, hold: null };
    f.page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/')) calls.push({ path: url.pathname, query: url.search, method: request.method() });
      else if (url.pathname.endsWith('.js')) assets.push(url.pathname);
    });
    f.page.on('console', (message) => { if (/width.*height|height.*width/i.test(message.text())) warnings.push(message.text()); });
    await f.page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url()), endpoint = url.pathname;
      const value = state.value, status = state.status, version = state.version;
      let data;
      if (endpoint === '/api/progress') {
        if (state.hold) await state.hold;
        if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay));
        data = { items: [{ exercise: 'pushups', displayName: 'Pompki', goal: 100,
          points: [{ id: 1, date: '2026-10-01', value }], lastTest: { date: '2026-10-01', value } }] };
      } else if (endpoint === '/api/dashboard') data = { date: '2026-10-08', today: [{ exercise: 'pushups', displayName: 'Pompki', sets: [10, 12, 15], restSeconds: 60 }] };
      else if (endpoint === '/api/plan') data = { date: '2026-10-08', items: [] };
      else if (endpoint === '/api/history' || endpoint === '/api/tests') data = { items: [{ id: 1, event_date: '2026-10-01', displayName: 'Pompki', type: 'test', measured_reps: value }] };
      else if (endpoint === '/api/analytics') {
        const year = url.searchParams.get('year') || '2026';
        data = { today: '2026-10-08', range: { mode: url.searchParams.get('mode') || 'year', start: `${year}-01-01`, end: `${year}-10-08`, days: 281 },
          availableYears: [2026, 2025], activeDays: 0, workoutDays: 0, testDays: 0, completedExerciseEntries: 0,
          calendarDays: [], weekly: [], perExercise: [], weight: { points: [], count: 0, first: null, last: null, change: null } };
      } else if (endpoint === '/api/backups') data = { items: [], dailyEnabled: true, dailyKeep: 30, recentKeep: 20, schedule: {} };
      else if (endpoint === '/api/profile') data = { displayName: `Profil ${version}`, avatar: 'user', avatarColor: 'teal' };
      else data = {};
      try { await route.fulfill({ status: endpoint === '/api/progress' ? status : 200, json: data }); }
      catch (error) { if (!/closed|aborted|handled/i.test(error.message)) throw error; }
    });
    const count = (endpoint) => calls.filter((call) => call.path === endpoint).length;
    async function tab(name) { await openTab(f.page, name); }
    async function open() {
      await f.page.goto(baseURL);
      await f.page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
    }
    try {
      await run({ ...f, state, calls, assets, count, open, tab, warnings });
      assert.deepEqual(f.errors, []);
      assert.deepEqual(warnings, [], 'Hidden charts should not measure a zero-sized panel');
      console.log(`PASS ${name}`); passed++;
    } finally { await f.context.close(); }
  }
  try {
    await test('Startup requests only dashboard and profile; heavy modules wait for a visit', {}, async ({ open, page, calls, assets }) => {
      await open(); await page.waitForTimeout(200);
      assert.deepEqual(calls.map((call) => call.path).sort(), ['/api/dashboard', '/api/profile']);
      assert(!assets.some((asset) => /(?:ProgressView|AnalyticsView|UserProfile|HistoryCorrection|LineChart)[-.]/.test(asset)), assets);
    });
    await test('Repeated tab switches reuse data and remount charts at visible dimensions', { width: 1440 }, async ({ open, tab, page, count }) => {
      await open(); await tab('Postep');
      const panel = page.getByRole('tabpanel', { name: 'Postęp', exact: true });
      await panel.getByText('22 / 100', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click();
      await panel.locator('svg.recharts-surface').waitFor();
      for (let index = 0; index < 8; index++) {
        await tab('Historia'); await page.getByRole('tabpanel', { name: 'Historia' }).getByText('22', { exact: true }).waitFor();
        await tab('Postep'); await panel.getByText('22 / 100', { exact: true }).waitFor();
        assert.equal(await panel.getByRole('status').count(), 0);
        await panel.locator('svg.recharts-surface').waitFor();
      }
      assert.equal(count('/api/progress'), 1); assert.equal(count('/api/history'), 1);
      await noOverflow(page); await page.screenshot({ path: path.join(output, 'desktop-cached-progress.png'), fullPage: true });
    });
    await test('Returning during a slow request does not restart it or lose its reply', {}, async ({ open, tab, page, state, count }) => {
      state.delay = 650; await open(); await tab('Postep');
      for (let attempt = 0; !count('/api/progress') && attempt < 100; attempt++) await page.waitForTimeout(20);
      assert.equal(count('/api/progress'), 1);
      await tab('Dzisiaj'); await tab('Postep');
      await page.getByText('22 / 100', { exact: true }).waitFor(); assert.equal(count('/api/progress'), 1);
    });
    await test('Analytics filters and selected calendar month survive tab switches', { width: 390 }, async ({ open, tab, page, count }) => {
      await open(); await tab('Analityka');
      const panel = page.getByRole('tabpanel', { name: 'Analityka', exact: true });
      await panel.getByRole('heading', { name: 'Kalendarz aktywnosci' }).waitFor();
      await panel.getByRole('textbox', { name: 'Rok', exact: true }).click();
      await page.getByRole('option', { name: '2025', exact: true }).click();
      await panel.getByText(/1 stycznia 2025 - 8 pa.dziernika 2025/).waitFor();
      await panel.getByRole('button', { name: 'Poprzedni miesiac', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('input[aria-label="Miesiac kalendarza"]')?.value === 'Wrzesien 2025');
      const selected = await panel.getByRole('textbox', { name: 'Miesiac kalendarza', exact: true }).inputValue();
      const before = count('/api/analytics');
      await tab('Dzisiaj'); await tab('Analityka');
      assert.equal(await panel.getByRole('textbox', { name: 'Rok', exact: true }).inputValue(), '2025');
      assert.equal(await panel.getByRole('textbox', { name: 'Miesiac kalendarza', exact: true }).inputValue(), selected);
      assert.equal(count('/api/analytics'), before);
      await noOverflow(page); await page.screenshot({ path: path.join(output, 'mobile-retained-analytics.png'), fullPage: true });
    });
    await test('Refresh updates the visible tab and invalidates inactive tabs without fetching them', {}, async ({ open, tab, page, state, count }) => {
      await open(); await tab('Postep'); await page.getByText('22 / 100', { exact: true }).waitFor();
      await tab('Testy'); await page.getByRole('tabpanel', { name: 'Testy MAX' }).getByText('22', { exact: true }).waitFor();
      state.value = 30;
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      await page.getByRole('tabpanel', { name: 'Testy MAX' }).getByText('30', { exact: true }).waitFor();
      assert.equal(count('/api/progress'), 1); assert.equal(count('/api/tests'), 2);
      await tab('Postep'); await page.getByText('30 / 100', { exact: true }).waitFor();
      assert.equal(count('/api/progress'), 2);
    });
    await test('An invalidated slow response cannot replace newer data', {}, async ({ open, tab, page, state, count }) => {
      state.delay = 600; await open(); await tab('Postep');
      await page.waitForTimeout(150); state.delay = 0; state.value = 30;
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      await page.getByText('30 / 100', { exact: true }).waitFor();
      await page.waitForTimeout(650);
      assert.equal(await page.getByText('22 / 100', { exact: true }).count(), 0);
      assert.equal(count('/api/progress'), 2);
    });
    await test('Errors stay explicit on a revisit and retry fetches a fresh result', {}, async ({ open, tab, page, state, count }) => {
      state.status = 503; await open(); await tab('Postep');
      await page.getByRole('alert').waitFor(); await tab('Dzisiaj'); await tab('Postep');
      assert.equal(count('/api/progress'), 1);
      state.status = 200; await page.getByRole('button', { name: 'Ponow', exact: true }).click();
      await page.getByText('22 / 100', { exact: true }).waitFor(); assert.equal(count('/api/progress'), 2);
    });
    await test('Backups remain mounted on a revisit and are refreshed on demand', {}, async ({ open, tab, page, count }) => {
      await open(); await tab('Kopie'); await page.getByText('Brak dostepnych kopii.', { exact: true }).waitFor();
      await tab('Dzisiaj'); await tab('Kopie'); assert.equal(count('/api/backups'), 1);
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      await page.getByText('Brak dostepnych kopii.', { exact: true }).waitFor(); assert.equal(count('/api/backups'), 2);
    });
    await test('Warsaw midnight invalidates a retained plan instead of leaving yesterday cached', {}, async ({ page, open, tab, count }) => {
      await page.clock.install({ time: new Date('2026-10-08T21:59:30Z') });
      await open(); await tab('Plan'); await page.getByRole('heading', { name: 'Plan treningowy', exact: true }).waitFor();
      await page.clock.fastForward(61000);
      await page.waitForTimeout(150);
      assert.equal(count('/api/dashboard'), 2); assert.equal(count('/api/plan'), 2);
    });
    await test('Returning after a hidden minute refreshes visible data without polling hidden tabs', {}, async ({ page, open, tab, count, state }) => {
      await page.clock.install({ time: new Date('2026-10-08T10:00:00Z') });
      await open(); await tab('Postep'); await page.getByText('22 / 100', { exact: true }).waitFor();
      await page.evaluate(() => { window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
      await page.clock.fastForward(61000);
      assert.equal(count('/api/progress'), 1); assert.equal(count('/api/dashboard'), 1);
      state.value = 30;
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      await page.getByText('30 / 100', { exact: true }).waitFor();
      assert.equal(count('/api/progress'), 2); assert.equal(count('/api/dashboard'), 2);
      assert.equal(count('/api/history'), 0);
    });
    await test('Logging out drops retained private views before a new login', {}, async ({ open, tab, page }) => {
      await open(); await tab('Postep'); await page.getByText('22 / 100', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Wyloguj', exact: true }).click();
      await page.getByRole('heading', { name: 'Logowanie', exact: true }).waitFor();
      assert.equal(await page.locator('[role="tabpanel"]').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), null);
    });
    console.log(`${passed} navigation scenarios passed; screenshots: ${output}`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
