const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'weight');

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    await f.page.clock.install({ time: new Date('2026-10-13T10:00:00Z') });
    const state = { status: 200, readStatus: 200, loseReply: false, delay: 0, requests: [], applied: new Map(), reads: 0,
      profile: { username: 'pi', displayName: 'Maks', birthDate: null, sex: '', avatar: 'user', avatarColor: 'teal', revision: 1,
        today: '2026-10-13', activeWorkout: false, measurements: [
          { id: 2, revision: 1, measured_on: '2026-10-12', weight_kg: 82, height_cm: null, waist_cm: null, note: '' },
          { id: 1, revision: 1, measured_on: '2026-10-02', weight_kg: 82.5, height_cm: null, waist_cm: null, note: '' },
        ], latest: {} } };
    const writes = [], assets = [], warnings = [];
    function latest() {
      state.profile.measurements.sort((a, b) => b.measured_on.localeCompare(a.measured_on));
      for (const field of ['weight_kg', 'height_cm', 'waist_cm']) {
        const entry = state.profile.measurements.find((entry) => typeof entry[field] === 'number');
        state.profile.latest[field] = entry ? { value: entry[field], date: entry.measured_on } : null;
      }
    }
    latest();
    f.page.on('request', (request) => {
      if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(new URL(request.url()).pathname);
      else if (request.url().endsWith('.js')) assets.push(new URL(request.url()).pathname);
    });
    f.page.on('console', (message) => { if (/width.*height|height.*width/i.test(message.text())) warnings.push(message.text()); });
    await f.page.route('**/api/profile**', async (route) => {
      if (route.request().method() === 'GET') {
        state.reads++;
        return route.fulfill({ status: state.readStatus, json: state.readStatus === 200 ? state.profile : { detail: 'Nie udalo sie pobrac pomiarow.' } });
      }
      assert.equal(route.request().headers().authorization, 'Bearer test-token');
      const payload = route.request().postDataJSON(); state.requests.push(payload);
      if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay));
      if (state.status !== 200) return route.fulfill({ status: state.status, json: { detail: state.status === 409 ? 'Pomiar zostal zmieniony. Wczytaj go ponownie.' : 'Nie udalo sie zabezpieczyc pomiarow.' } });
      const original = state.applied.get(payload.request_id);
      if (original) assert.deepEqual(payload, original);
      else {
        const existing = state.profile.measurements.find((entry) => entry.measured_on === payload.measured_on);
        if (existing) {
          assert.equal(payload.id, existing.id); assert.equal(payload.revision, existing.revision);
          Object.assign(existing, payload, { revision: existing.revision + 1 });
          delete existing.request_id;
        } else {
          assert.equal(payload.id, undefined); assert.equal(payload.revision, undefined);
          const entry = { ...payload, id: 10 + state.profile.measurements.length, revision: 1 };
          delete entry.request_id; state.profile.measurements.push(entry);
        }
        state.applied.set(payload.request_id, payload); latest();
      }
      if (state.loseReply) { state.loseReply = false; return route.abort('failed'); }
      return route.fulfill({ json: state.profile });
    });
    await f.page.route('**/api/analytics**', async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const year = params.get('year') || '2026';
      const mode = params.get('mode') || 'year';
      const start = mode === 'range' ? params.get('start') : `${year}-01-01`;
      const end = mode === 'range' ? params.get('end') : year === '2026' ? state.profile.today : `${year}-12-31`;
      const points = state.profile.measurements.filter(entry => typeof entry.weight_kg === 'number' && entry.measured_on >= start && entry.measured_on <= end
        && new Date(entry.measured_on).toISOString().slice(0, 10) === entry.measured_on)
        .map(entry => ({ id: entry.id, date: entry.measured_on, value: entry.weight_kg })).sort((a, b) => a.date.localeCompare(b.date));
      const first = points[0] || null, last = points.at(-1) || null;
      return route.fulfill({ json: { today: state.profile.today, range: { mode, start, end, days: 286 },
        availableYears: [2026, 1965], calendarDays: [], perExercise: [], weekly: [], activeDays: 0, workoutDays: 0, testDays: 0, completedExerciseEntries: 0,
        weight: { points, count: points.length, first, last, change: points.length > 1 ? last.value - first.value : null } } });
    });
    const panel = f.page.getByRole('region', { name: 'Waga', exact: true });
    const input = panel.getByLabel('Waga dzisiaj (kg)', { exact: true });
    const analytics = f.page.getByRole('tabpanel', { name: 'Analityka', exact: true });
    const history = analytics.getByRole('region', { name: 'Waga w wybranym okresie', exact: true });
    async function open() {
      await f.page.goto(baseURL);
      await panel.getByRole('heading', { name: 'Waga', exact: true }).waitFor();
      assert.equal(await f.page.getByRole('tab', { name: 'Waga', exact: true }).count(), 0, 'No separate Weight tab');
      assert(!assets.some(asset => /(?:AnalyticsView|LineChart)[-.]/.test(asset)), 'Charts wait for Analytics');
      if (state.readStatus === 200) await f.page.waitForFunction(() => !document.querySelector('input[inputmode="decimal"]')?.disabled);
    }
    async function chart() {
      await panel.getByRole('button', { name: 'Historia wagi w Analityce', exact: true }).click();
      await history.getByRole('heading', { name: 'Waga', exact: true }).waitFor();
    }
    try {
      await run({ ...f, state, panel, input, open, chart, history, analytics, writes, assets, latest });
      assert.deepEqual(f.errors, []); assert.deepEqual(warnings, []);
      assert(writes.every((endpoint) => endpoint === '/api/profile/measurements'), 'Weight controls must not write training, plan or account data');
      console.log(`PASS ${name}`); passed++;
    } finally { await f.context.close(); }
  }
  try {
    for (const width of [320, 390, 768, 1440]) await test(`Today has a compact daily input without charts and fits ${width}px`, { width }, async ({ open, page, panel, input, assets, chart }) => {
      await open(); await noOverflow(page);
      assert.equal(await input.inputValue(), '', 'Yesterday is a placeholder, not a new measurement');
      assert(await input.isVisible()); assert(await panel.getByRole('button', { name: 'Zapisz wage', exact: true }).isDisabled());
      assert(await page.getByRole('heading', { name: 'Pompki', exact: true }).isVisible());
      assert.equal(await panel.locator('svg.recharts-surface').count(), 0);
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert(await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).isVisible());
      await page.screenshot({ path: path.join(output, `daily-weight-${width}.png`), fullPage: true });
    });
    await test('One daily weight updates its plot and analytics without invented height or waist', {}, async ({ open, page, input, panel, state, chart, history }) => {
      await open(); await input.fill('81,7');
      await panel.getByRole('button', { name: 'Zapisz wage', exact: true }).click(); await panel.getByText('Waga zapisana.', { exact: true }).waitFor();
      assert.equal(state.requests[0].weight_kg, 81.7); assert.equal(state.requests[0].measured_on, '2026-10-13');
      assert.equal(state.requests[0].height_cm, null); assert.equal(state.requests[0].waist_cm, null);
      await panel.getByRole('button', { name: 'Popraw wage', exact: true }).waitFor();
      await chart(); await history.getByText('81,7 kg', { exact: true }).waitFor();
      await history.getByRole('row').filter({ hasText: '13.10.2026' }).filter({ hasText: '81,7' }).waitFor();
      await noOverflow(page); await page.mouse.move(1, 1); await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(output, 'weight-saved-chart.png'), fullPage: true });
    });
    for (const weight of [81.5, null]) await test(`Existing daily row (${weight === null ? 'height only' : 'with weight'}) is edited without deleting other measurements`, {}, async ({ state, latest, open, panel, input }) => {
      state.profile.measurements.unshift({ id: 3, revision: 7, measured_on: '2026-10-13', weight_kg: weight, height_cm: 180, waist_cm: 90, note: 'Pomiar rano' }); latest();
      await open(); assert.equal(await input.inputValue(), weight === null ? '' : '81,5');
      await input.fill('81,9'); await panel.getByRole('button', { name: weight === null ? 'Zapisz wage' : 'Popraw wage', exact: true }).click();
      await panel.getByText('Waga zapisana.', { exact: true }).waitFor();
      assert.equal(state.requests[0].id, 3); assert.equal(state.requests[0].revision, 7);
      assert.equal(state.requests[0].height_cm, 180); assert.equal(state.requests[0].waist_cm, 90); assert.equal(state.requests[0].note, 'Pomiar rano');
      assert.equal(state.profile.measurements.length, 3);
    });
    await test('Repeated submits are locked to one operation while saving', {}, async ({ open, panel, input, state }) => {
      state.delay = 200; await open(); await input.fill('81,7');
      await panel.locator('form').evaluate((form) => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      await panel.getByText('Waga zapisana.', { exact: true }).waitFor(); assert.equal(state.requests.length, 1);
    });
    await test('Lost reply retries the same measurement once instead of adding a duplicate', {}, async ({ open, input, panel, state }) => {
      state.loseReply = true; await open(); await input.fill('81,7');
      await panel.getByRole('button', { name: 'Zapisz wage', exact: true }).click(); await panel.getByRole('alert').waitFor();
      assert(await input.isDisabled()); assert.equal(await panel.getByText('Waga zapisana.', { exact: true }).count(), 0);
      await panel.getByRole('button', { name: 'Ponow zapis wagi', exact: true }).click();
      await panel.getByText('Waga zapisana.', { exact: true }).waitFor();
      assert.deepEqual(state.requests[0], state.requests[1]); assert.equal(state.applied.size, 1); assert.equal(state.profile.measurements.length, 3);
    });
    await test('Backup failure keeps the exact pending value and never claims success', {}, async ({ open, input, panel, state }) => {
      state.status = 500; await open(); await input.fill('81,7'); await panel.getByRole('button', { name: 'Zapisz wage' }).click();
      await panel.getByRole('alert').waitFor(); assert.equal(state.applied.size, 0); assert(await input.isDisabled());
      state.status = 200; await panel.getByRole('button', { name: 'Ponow zapis wagi' }).click(); await panel.getByText('Waga zapisana.').waitFor();
      assert.deepEqual(state.requests[0], state.requests[1]);
    });
    await test('Conflict requires refreshing the row before a reviewed edit', {}, async ({ open, input, panel, state, latest }) => {
      await open(); await input.fill('81,7'); state.status = 409;
      await panel.getByRole('button', { name: 'Zapisz wage' }).click(); await panel.getByRole('alert').waitFor();
      assert(await input.isDisabled());
      state.profile.measurements.unshift({ id: 3, revision: 4, measured_on: '2026-10-13', weight_kg: 82.1, height_cm: null, waist_cm: null, note: '' }); latest();
      state.status = 200;
      await panel.getByRole('button', { name: 'Wczytaj aktualne pomiary', exact: true }).click();
      await input.waitFor(); await fWait(input, '82,1');
      await input.fill('81,8'); await panel.getByRole('button', { name: 'Popraw wage' }).click(); await panel.getByText('Waga zapisana.').waitFor();
      assert.equal(state.requests[1].id, 3); assert.equal(state.requests[1].revision, 4);
    });
    await test('Empty, zero and out-of-range inputs cannot be submitted', {}, async ({ open, input, panel, state }) => {
      await open();
      for (const value of ['', '0', '9', '501']) {
        await input.fill(value); assert(await panel.getByRole('button', { name: 'Zapisz wage' }).isDisabled());
      }
      assert.equal(state.requests.length, 0);
    });
    await test('Failed profile read shows a retry, not an empty successful history', {}, async ({ open, input, panel, state }) => {
      state.readStatus = 503; await open(); await panel.getByRole('alert').waitFor();
      assert(await input.isDisabled()); assert(await panel.getByRole('button', { name: 'Historia wagi w Analityce' }).isDisabled());
      state.readStatus = 200; await panel.getByRole('button', { name: 'Wczytaj aktualne pomiary' }).click(); await fWaitEnabled(input);
    });
    await test('Analytics history uses chronological weights and keeps its period across visits', {}, async ({ open, page, state, latest, chart, history, analytics }) => {
      state.profile.measurements.push({ id: 3, revision: 1, measured_on: '2026-08-01', weight_kg: 83, height_cm: null, waist_cm: null, note: '' },
        { id: 4, revision: 1, measured_on: '2026-10-13', weight_kg: null, height_cm: 180, waist_cm: null, note: '' }); latest();
      await open(); await chart();
      const dots = await history.locator('.recharts-line-dots circle').evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('cx'))));
      assert.equal(dots.length, 3); assert(dots[1] - dots[0] > (dots[2] - dots[1]) * 5);
      await analytics.getByLabel('Rodzaj okresu', { exact: true }).locator('label').filter({ hasText: 'Zakres' }).click();
      await analytics.getByLabel('Od', { exact: true }).fill('2026-10-01');
      await analytics.getByLabel('Do', { exact: true }).fill('2026-10-13');
      await analytics.getByRole('button', { name: 'Zastosuj', exact: true }).click();
      await history.getByRole('row').filter({ hasText: '12.10.2026' }).waitFor();
      assert.equal(await history.getByRole('row').filter({ hasText: '1.08.2026' }).count(), 0);
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click(); await chart();
      assert.equal(await analytics.getByLabel('Od', { exact: true }).inputValue(), '2026-10-01');
      await noOverflow(page);
    });
    await test('History shortcut opens Analytics at weight and editing opens measurements', {}, async ({ open, page, chart, history }) => {
      await open(); await chart();
      const box = await history.boundingBox(); assert(box.y >= 65 && box.y < 120, 'Shortcut scrolls directly to weight');
      await history.getByRole('button', { name: 'Edytuj pomiary', exact: true }).click();
      await page.getByRole('dialog').getByLabel('Data pomiaru', { exact: true }).waitFor();
      assert.equal(await page.getByRole('tab', { name: 'Pomiary', exact: true }).getAttribute('aria-selected'), 'true');
    });
    await test('Midnight before the refresh tick cannot silently backdate a new daily measurement', {}, async ({ open, page, input, panel, state }) => {
      await page.clock.setSystemTime(new Date('2026-10-13T21:59:50Z')); await open(); await input.fill('81,7');
      await page.clock.fastForward(20000);
      await panel.getByRole('button', { name: 'Zapisz wage' }).click(); await panel.getByRole('alert').filter({ hasText: 'Zmienil sie dzien' }).waitFor();
      assert.equal(state.requests.length, 0);
      state.profile.today = '2026-10-14'; await panel.getByRole('button', { name: 'Wczytaj aktualne pomiary' }).click(); await fWaitEnabled(input);
      await input.fill('81,8'); await panel.getByRole('button', { name: 'Zapisz wage' }).click(); await panel.getByText('Waga zapisana.').waitFor();
      assert.equal(state.requests[0].measured_on, '2026-10-14');
    });
    await test('Daily save invalidates retained analytics and the next visit shows the new weight', {}, async ({ page, open, input, panel, state }) => {
      let reads = 0;
      await page.route('**/api/analytics**', async (route) => {
        reads++;
        const points = state.profile.measurements.filter((entry) => entry.weight_kg !== null).slice().reverse()
          .map((entry) => ({ id: entry.id, date: entry.measured_on, value: entry.weight_kg }));
        return route.fulfill({ json: { today: state.profile.today, range: { mode: 'year', start: '2026-01-01', end: state.profile.today, days: 286 },
          availableYears: [2026], calendarDays: [], perExercise: [], weekly: [], activeDays: 0, workoutDays: 0, testDays: 0, completedExerciseEntries: 0,
          weight: { points, count: points.length, first: points[0], last: points.at(-1), change: points.at(-1).value - points[0].value } } });
      });
      await open(); await openTab(page, 'Analityka');
      const analytics = page.getByRole('tabpanel', { name: 'Analityka', exact: true });
      await analytics.getByRole('heading', { name: 'Kalendarz aktywnosci', exact: true }).waitFor();
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      await input.fill('81,7'); await panel.getByRole('button', { name: 'Zapisz wage' }).click(); await panel.getByText('Waga zapisana.').waitFor();
      assert.equal(reads, 1, 'Do not fetch inactive analytics');
      await openTab(page, 'Analityka');
      await analytics.getByText('81,7 kg', { exact: true }).waitFor(); assert.equal(reads, 2);
    });
    await test('Empty Analytics history becomes a single measured chart point after a daily save', {}, async ({ open, page, input, panel, state, latest, chart, history }) => {
      state.profile.measurements = []; latest(); await open(); await chart();
      await history.getByText('Brak pomiarow wagi w tym okresie.', { exact: true }).waitFor();
      assert.equal(await history.locator('svg.recharts-surface').count(), 0);
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      await input.fill('81,7'); await panel.getByRole('button', { name: 'Zapisz wage' }).click(); await panel.getByText('Waga zapisana.').waitFor();
      await chart(); await history.locator('.recharts-line-dots circle').waitFor(); assert.equal(await history.locator('.recharts-line-dots circle').count(), 1);
    });
    await test('A lost reply retried after midnight keeps the original measurement date and ID', {}, async ({ open, page, input, panel, state }) => {
      await page.clock.setSystemTime(new Date('2026-10-13T21:59:50Z')); state.loseReply = true;
      await open(); await input.fill('81,7'); await panel.getByRole('button', { name: 'Zapisz wage' }).click(); await panel.getByRole('alert').waitFor();
      state.profile.today = '2026-10-14'; await page.clock.fastForward(61000);
      await page.getByRole('button', { name: 'Odswiez', exact: true }).click();
      await panel.getByRole('button', { name: 'Ponow zapis wagi' }).waitFor();
      await panel.getByRole('button', { name: 'Ponow zapis wagi' }).click();
      await panel.getByRole('status').filter({ hasText: '13.10.2026' }).waitFor();
      assert.deepEqual(state.requests[0], state.requests[1]); assert.equal(state.requests[1].measured_on, '2026-10-13');
      assert.equal(state.applied.size, 1); assert.equal(await input.inputValue(), '');
    });
    await test('Analytics supports old measurement years and omits invalid dates', {}, async ({ open, page, state, latest, chart, history, analytics }) => {
      state.profile.measurements.push({ id: 3, revision: 1, measured_on: '1965-02-01', weight_kg: 84, height_cm: null, waist_cm: null, note: '' },
        { id: 4, revision: 1, measured_on: '2026-02-31', weight_kg: 89, height_cm: null, waist_cm: null, note: '' }); latest();
      await open(); await chart();
      assert.equal(await history.getByRole('row').filter({ hasText: '89' }).count(), 0);
      await analytics.getByRole('textbox', { name: 'Rok', exact: true }).click();
      await page.getByRole('option', { name: '1965', exact: true }).click();
      await history.getByText('84 kg', { exact: true }).waitFor();
      assert.equal(await history.locator('.recharts-line-dots circle').count(), 1);
    });
    await test('A daily input draft survives opening Analytics and returning to Today', {}, async ({ open, page, input, panel, chart, state }) => {
      await open(); await input.fill('81,7'); await chart();
      await page.getByRole('tab', { name: 'Dzisiaj', exact: true }).click();
      assert.equal(await input.inputValue(), '81,7'); assert.equal(state.requests.length, 0);
      await panel.getByRole('button', { name: 'Zapisz wage', exact: true }).click();
      await panel.getByText('Waga zapisana.', { exact: true }).waitFor();
    });
    await test('Analytics history lists newest measurements first and expands past 20 rows', {}, async ({ open, state, latest, chart, history }) => {
      for (let day = 1; day <= 25; day++) state.profile.measurements.push({ id: 100 + day, revision: 1, measured_on: `2026-08-${String(day).padStart(2, '0')}`, weight_kg: 83, height_cm: null, waist_cm: null, note: '' });
      latest(); await open(); await chart();
      assert.equal(await history.getByRole('row').count(), 21);
      assert((await history.getByRole('row').nth(1).innerText()).includes('12.10.2026'));
      await history.getByRole('button', { name: 'Pokaz kolejne 20 pomiarow', exact: true }).click();
      assert.equal(await history.getByRole('row').count(), 28);
      assert.equal(await history.getByRole('button', { name: 'Pokaz kolejne 20 pomiarow', exact: true }).count(), 0);
    });
    console.log(`${passed} daily weight scenarios passed; screenshots: ${output}`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });

async function fWait(input, value) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await input.inputValue() === value && await input.isEnabled()) return;
    await input.page().waitForTimeout(20);
  }
  assert.equal(await input.inputValue(), value); assert(await input.isEnabled());
}
async function fWaitEnabled(input) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await input.isEnabled()) return;
    await input.page().waitForTimeout(20);
  }
  assert(await input.isEnabled());
}
