const assert = require('node:assert/strict');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';

async function androidFixture(browser, options = {}) {
  const f = await fixture(browser, options);
  await f.page.addInitScript(({ loggedOut }) => {
    if (loggedOut) localStorage.removeItem('training_token');
    window.androidBridge = {};
    let sequence = 0;
    const listeners = new Map();
    const state = window.__android = { calls: [], minimized: 0, authenticated: 0, awake: [], backups: [], bars: [], failAccess: false,
      conflict: false, failNetwork: false, delay: 0, appearance: [],
      fire(event, data = {}) { for (const value of [...listeners.values()]) if (value.event === event) value.callback(data); } };
    const methods = (names) => names.map((name) => ({ name, rtype: 'promise' }));
    window.Capacitor = {
      PluginHeaders: [
        { name: 'TrainingServer', methods: methods(['request', 'authenticate', 'keepAwake', 'saveBackup', 'appearance']) },
        { name: 'SystemBars', methods: methods(['setStyle']) },
        { name: 'App', methods: [...methods(['minimizeApp', 'removeListener']), { name: 'addListener', rtype: 'callback' }] },
      ],
      nativeCallback(plugin, method, options, callback) {
        const id = `native-${++sequence}`;
        listeners.set(id, { event: options.eventName, callback }); return id;
      },
      async nativePromise(plugin, method, options = {}) {
        if (method === 'removeListener') { listeners.delete(options.callbackId); return; }
        if (method === 'minimizeApp') { state.minimized++; return; }
        if (method === 'setStyle') { state.bars.push(options.style); return; }
        if (method === 'appearance') { state.appearance.push(options.dark); return; }
        if (method === 'keepAwake') { state.awake.push(options.enabled); return; }
        if (method === 'saveBackup') { state.backups.push(options); return; }
        if (method === 'authenticate') { state.authenticated++; state.failAccess = false; return; }
        if (plugin !== 'TrainingServer' || method !== 'request') throw new Error(`Unexpected native call: ${plugin}.${method}`);
        state.calls.push(options);
        if (state.failNetwork) throw new Error('Brak połączenia testowego');
        if (state.failAccess && options.path.includes('workout-session/progress')) return { status: 302, contentType: 'text/html', body: '', binary: false };
        if (state.conflict && options.path.includes('workout-session/progress')) return { status: 409, contentType: 'application/json', body: '{"detail":"Stale revision"}', binary: false };
        // Only synthetic API routes on the local test server can be requested.
        if (!options.path.startsWith('/api/')) throw new Error('Unexpected API origin');
        const response = await fetch(options.path, { method: options.method, body: options.body,
          headers: { 'Content-Type': 'application/json', Authorization: options.token || '' } });
        const contentType = response.headers.get('content-type') || '';
        const binary = options.binary && response.ok && contentType.includes('application/x-sqlite3');
        const body = binary ? btoa(String.fromCharCode(...new Uint8Array(await response.arrayBuffer()))) : await response.text();
        if (state.delay && options.path.startsWith('/api/profile')) await new Promise((resolve) => setTimeout(resolve, state.delay));
        return { status: response.status, contentType, body, binary };
      },
    };
  }, { loggedOut: Boolean(options.loggedOut) });
  return f;
}

(async () => {
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await androidFixture(browser, options);
    try { await run(f); assert.deepEqual(f.errors, []); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  const back = (page) => page.evaluate(() => window.__android.fire('backButton'));
  try {
    await test('Android connects to Cloudflare explicitly before account login; Back minimizes login', { loggedOut: true }, async ({ page }) => {
      await page.goto(baseURL);
      await page.getByRole('button', { name: 'Połącz z Lenovo', exact: true }).click();
      assert.equal(await page.evaluate(() => window.__android.authenticated), 1);
      assert.equal(await page.evaluate(() => window.__android.calls.length), 0);
      await back(page); assert.equal(await page.evaluate(() => window.__android.minimized), 1);
      await noOverflow(page);
    });
    await test('Native Back returns from Plan to Today and minimizes without any workout writes', {}, async ({ page, state }) => {
      await page.goto(baseURL);
      await page.getByRole('tab', { name: 'Plan', exact: true }).click();
      await page.getByRole('heading', { name: 'Plan treningowy', exact: true }).waitFor();
      await back(page);
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      await back(page);
      assert.equal(await page.evaluate(() => window.__android.minimized), 1);
      assert.equal(state.starts, 0); assert.equal(state.writes.length, 0);
    });
    await test('Native Back closes a profile dialog before navigating or minimizing', {}, async ({ page }) => {
      await page.goto(baseURL);
      await page.getByRole('button', { name: 'Moj profil', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      await back(page);
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__android.minimized), 0);
    });
    await test('Native Back in a workout uses save-and-exit and releases screen lock', {}, async ({ page, start, state }) => {
      await start();
      await page.waitForFunction(() => window.__android.awake.includes(true));
      await back(page);
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      assert.equal(state.writes.length, 1); assert.equal(state.completions, 0);
      assert.equal(state.writes[0].current_step_index, 0);
      await page.waitForFunction(() => window.__android.awake.at(-1) === false);
      assert.equal(await page.evaluate(() => window.__android.minimized), 0);
    });
    await test('Renewing Cloudflare resumes exactly the same queued workout request', {}, async ({ page, start, state }) => {
      await start(); await page.evaluate(() => { window.__android.failAccess = true; });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      const access = page.getByRole('dialog', { name: 'Dostęp do Lenovo' });
      await access.waitFor();
      const before = await page.evaluate(() => window.__android.calls.filter((call) => call.path.endsWith('/progress')).map((call) => JSON.parse(call.body).request_id));
      assert.equal(state.writes.length, 0);
      await access.getByRole('button', { name: 'Połącz z Lenovo', exact: true }).click();
      await access.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.body.innerText.includes('Zapisano na serwerze'));
      const after = await page.evaluate(() => window.__android.calls.filter((call) => call.path.endsWith('/progress')).map((call) => JSON.parse(call.body).request_id));
      assert.equal(state.writes.length, 1); assert.equal(after.length, 2); assert.equal(before[0], after[1]);
      assert.equal(state.completions, 0);
    });
    await test('Cloudflare renewal never clears a revision conflict or repeats a rejected write', {}, async ({ page, start, state }) => {
      await start(); await page.evaluate(() => { window.__android.conflict = true; });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zapis wymaga sprawdzenia', { exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('training-access-restored')));
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.__android.calls.filter((call) => call.path.endsWith('/progress')).length), 1);
      assert.equal(state.writes.length, 0);
    });
    await test('Cloudflare renewal never clears an expired Training App account', {}, async ({ page, start, state }) => {
      await start(); state.errorCode = 401;
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zaloguj sie ponownie', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), null);
      await page.evaluate(() => window.dispatchEvent(new Event('training-access-restored')));
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.__android.calls.filter((call) => call.path.endsWith('/progress')).length), 1);
      assert.equal(state.writes.length, 0);
    });
    await test('Pending Android results survive reopening and replay before any new session starts', {}, async ({ page, start, state }) => {
      await start(); await page.evaluate(() => { window.__android.failNetwork = true; });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zapis czeka na polaczenie', { exact: true }).waitFor();
      const before = await page.evaluate(() => JSON.parse(localStorage.getItem('training_workout_99')).queue[0].id);
      await page.reload();
      await page.getByRole('button', { name: 'Wznow trening', exact: true }).click();
      await page.getByRole('timer', { name: 'Pozostaly czas przerwy' }).waitFor();
      assert.equal(state.starts, 1); assert.equal(state.writes.length, 1);
      assert.equal(state.writes[0].request_id, before); assert.equal(state.completions, 0);
    });
    await test('Native backup downloads preserve all binary bytes and use Android document picker', {}, async ({ page }) => {
      const bytes = Buffer.from([83,81,76,105,116,101,32,102,111,114,109,97,116,32,51,0,255,128]);
      await page.route('**/api/backups', (route) => route.fulfill({ json: { items: [{ id: 7, createdAt: '2026-10-29T12:00:00', sizeBytes: bytes.length }], schedule: {} } }));
      await page.route('**/api/backups/7/download', (route) => route.fulfill({ status: 200, contentType: 'application/x-sqlite3', body: bytes }));
      await page.goto(baseURL);
      await page.getByRole('button', { name: 'Ustawienia i kopie', exact: true }).click();
      await page.getByRole('button', { name: 'Pobierz najnowsza kopie', exact: true }).click();
      await page.waitForFunction(() => window.__android.backups.length === 1);
      const saved = await page.evaluate(() => window.__android.backups[0]);
      assert.equal(saved.filename, 'training-app-2026-10-29-7.db'); assert.deepEqual(Buffer.from(saved.data, 'base64'), bytes);
    });
    await test('Android report uses the document picker and preserves the PDF bytes', {}, async ({ page }) => {
      await page.route('**/api/analytics**', (route) => route.fulfill({ json: {
        today: '2026-10-08', range: { start: '2026-10-01', end: '2026-10-08', days: 8 }, availableYears: [2026],
        activeDays: 0, workoutDays: 0, testDays: 0, completedExerciseEntries: 0, calendarDays: [], weekly: [], perExercise: [],
        weight: { count: 0, points: [], first: null, last: null, change: null },
      } }));
      await page.goto(baseURL);
      await page.getByRole('tab', { name: 'Wyniki', exact: true }).click();
      await page.getByRole('tab', { name: 'Analityka', exact: true }).click();
      await page.getByRole('button', { name: 'Pobierz raport PDF', exact: true }).click();
      await page.waitForFunction(() => window.__android.backups.length === 1);
      const saved = await page.evaluate(() => window.__android.backups[0]);
      assert.equal(saved.filename, 'training-report-2026-10-01_2026-10-08.pdf');
      assert.equal(Buffer.from(saved.data, 'base64').subarray(0, 5).toString(), '%PDF-');
    });
    await test('Android keeps the light default and updates system bars with selected dark theme', { loggedOut: true }, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' }); await page.goto(baseURL);
      await page.waitForFunction(() => window.__android.bars.includes('LIGHT'));
      assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
      await page.getByText('Ciemny', { exact: true }).click();
      await page.waitForFunction(() => window.__android.bars.at(-1) === 'DARK');
      await page.reload();
      await page.waitForFunction(() => window.__android.bars.at(-1) === 'DARK');
    });
    await test('Android resume refreshes the existing workout timer against wall time', {}, async ({ page, start, state }) => {
      await page.clock.install({ time: new Date('2026-10-29T12:00:00Z') }); await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer', { name: 'Pozostaly czas przerwy' }).waitFor();
      await page.clock.fastForward(65000);
      await page.evaluate(() => window.__android.fire('appStateChange', { isActive: true }));
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(state.starts, 1); assert.equal(state.completions, 0);
    });
    console.log(`${passed} Android integration checks passed`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
