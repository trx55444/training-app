const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'backups');

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    const state = { items: [{ id: 12, createdAt: '2026-10-06T19:00:00+00:00', reason: 'daily', sizeBytes: 65536, restoreCheckedAt: '2026-10-06T19:00:00+00:00' }],
      failCreate: false, failCheck: false, downloadStatus: 200, authenticated: [], checks: 0 };
    await f.page.route('**/api/backups**', async (route) => {
      const endpoint = new URL(route.request().url()).pathname;
      state.authenticated.push(route.request().headers().authorization === 'Bearer test-token');
      if (endpoint.endsWith('/download')) {
        if (state.downloadStatus !== 200) return route.fulfill({ status: state.downloadStatus, json: { detail: 'Kopia nie jest dostepna' } });
        return route.fulfill({ contentType: 'application/x-sqlite3', body: 'verified-backup-download', headers: { 'Cache-Control': 'no-store' } });
      }
      if (endpoint.endsWith('/check')) {
        state.checks++;
        if (state.failCheck) return route.fulfill({ status: 409, json: { detail: 'Kopia nie przeszla testu odtworzenia' } });
        return route.fulfill({ json: { ok: true, counts: { training_events: 241, exercise_state: 4, workout_sessions: 1 } } });
      }
      if (endpoint.endsWith('/create')) {
        if (state.failCreate) return route.fulfill({ status: 500, json: { detail: 'Nie udalo sie utworzyc sprawdzonej kopii' } });
        state.items.unshift({ ...state.items[0], id: 13, reason: 'manual' });
        return route.fulfill({ json: { id: 13, verified: true } });
      }
      return route.fulfill({ json: { items: state.items, dailyEnabled: true, dailyKeep: 30, recentKeep: 20,
        schedule: { last_success_at: '2026-10-06T19:00:00+00:00' } } });
    });
    async function open() {
      await f.page.goto(baseURL);
      await openTab(f.page, 'Kopie');
      await f.page.getByText('30 dziennych + 20 roboczych', { exact: true }).waitFor();
    }
    try {
      await run({ ...f, state, open });
      assert.deepEqual(f.errors, []);
      assert(state.authenticated.every(Boolean), 'Backup calls require an authorization header');
      console.log(`PASS ${name}`); passed++;
    } finally { await f.context.close(); }
  }
  try {
    await test('Desktop list, download bytes, recovery check and manual creation', { width: 1440 }, async ({ page, state, open }) => {
      await open();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'desktop-backups.png'), fullPage: true });
      const received = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Pobierz kopie 12', exact: true }).click();
      const download = await received;
      assert.equal(download.suggestedFilename(), 'training-app-2026-10-06-12.db');
      const target = path.join(output, 'mock-download.db');
      await download.saveAs(target);
      assert.equal(fs.readFileSync(target, 'utf8'), 'verified-backup-download');
      await page.getByRole('button', { name: 'Sprawdz odtwarzanie kopii 12', exact: true }).click();
      await page.getByText('Odtwarzanie sprawdzone', { exact: true }).waitFor();
      await page.getByText('Treningi i testy: 241. Plany: 4. Sesje: 1.', { exact: true }).waitFor();
      assert.equal(state.checks, 1);
      await page.getByRole('button', { name: 'Utworz kopie' }).click();
      await page.getByRole('button', { name: 'Pobierz kopie 13', exact: true }).waitFor();
    });
    await test('Mobile backup controls stay inside viewport', { width: 320 }, async ({ page, open }) => {
      await open(); await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'mobile-backups.png'), fullPage: true });
      await page.getByRole('button', { name: 'Sprawdz odtwarzanie kopii 12', exact: true }).click();
      await page.getByText('Odtwarzanie sprawdzone', { exact: true }).waitFor();
      await noOverflow(page);
    });
    await test('Create and recovery failures remain visible without claiming success', {}, async ({ page, state, open }) => {
      await open(); state.failCreate = true;
      await page.getByRole('button', { name: 'Utworz kopie' }).click();
      await page.getByRole('alert').filter({ hasText: 'Nie udalo sie utworzyc sprawdzonej kopii' }).waitFor();
      assert.equal(state.items.length, 1);
      state.failCheck = true;
      await page.getByRole('button', { name: 'Sprawdz odtwarzanie kopii 12', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Kopia nie przeszla testu odtworzenia' }).waitFor();
      assert.equal(await page.getByText('Odtwarzanie sprawdzone', { exact: true }).count(), 0);
    });
    await test('Expired login blocks downloading and shows a readable error', {}, async ({ page, state, open }) => {
      await open(); state.downloadStatus = 401;
      await page.getByRole('button', { name: 'Pobierz kopie 12', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Sesja wygasla' }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), null);
    });
    await test('Empty backup list is explicit', {}, async ({ page, state, open }) => {
      state.items = []; await open();
      await page.getByText('Brak dostepnych kopii.', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: /Pobierz kopie/ }).count(), 0);
    });
    console.log(`${passed} backup browser scenarios passed`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
