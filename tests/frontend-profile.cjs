const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'profile');

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    const state = { profile: { username: 'pi', displayName: '', birthDate: null, age: null, sex: '', avatar: 'user', avatarColor: 'teal', revision: 1,
      today: '2026-10-07', activeWorkout: false, measurements: [], latest: { weight_kg: null, height_cm: null, waist_cm: null } },
      requests: [], applied: new Map(), loseReply: false, status: 200, reads: 0, logout: null };
    function refresh() {
      state.profile.measurements.sort((a, b) => b.measured_on.localeCompare(a.measured_on));
      for (const field of ['weight_kg', 'height_cm', 'waist_cm']) {
        const entry = state.profile.measurements.find((row) => row[field] !== null);
        state.profile.latest[field] = entry ? { value: entry[field], date: entry.measured_on } : null;
      }
    }
    await f.page.route('**/api/auth/logout', async (route) => { state.logout = route.request().headers().authorization; await route.fulfill({ json: { ok: true } }); });
    await f.page.route('**/api/profile**', async (route) => {
      const endpoint = new URL(route.request().url()).pathname;
      if (route.request().method() === 'GET') { state.reads++; return route.fulfill({ json: state.profile }); }
      const body = route.request().postDataJSON();
      state.requests.push({ endpoint, body, auth: route.request().headers().authorization });
      if (state.status !== 200) return route.fulfill({ status: state.status, json: { detail: 'Konflikt wersji. Wczytaj ponownie.' } });
      if (endpoint.endsWith('/measurements')) {
        if (!state.applied.has(body.request_id)) {
          const existing = state.profile.measurements.find((row) => row.id === body.id);
          const entry = { ...body, id: body.id || state.profile.measurements.length + 1, revision: (existing?.revision || 0) + 1, updated_at: '2026-10-07T12:00:00Z' };
          delete entry.request_id;
          if (existing) Object.assign(existing, entry); else state.profile.measurements.push(entry);
          state.applied.set(body.request_id, true); refresh();
        }
        if (state.loseReply) { state.loseReply = false; return route.abort('failed'); }
      } else if (endpoint.endsWith('/security')) {
        state.profile.username = body.username; state.profile.revision++;
        return route.fulfill({ json: { access_token: 'replacement-token', profile: state.profile } });
      } else { Object.assign(state.profile, body, { revision: state.profile.revision + 1, age: body.birthDate ? 26 : null }); }
      await route.fulfill({ json: state.profile });
    });
    async function open(tab = 'Profil', showAnalytics = false) {
      await f.page.goto(baseURL);
      if (showAnalytics) {
        await openTab(f.page, 'Analityka');
        await f.page.getByRole('heading', { name: 'Kalendarz aktywnosci', exact: true }).waitFor();
      }
      await f.page.getByRole('button', { name: 'Moj profil', exact: true }).click();
      await f.page.getByRole('dialog').waitFor();
      await openTab(f.page, tab);
      await f.page.getByLabel(tab === 'Profil' ? 'Nazwa profilu' : tab === 'Pomiary' ? 'Data pomiaru' : 'Obecne haslo', { exact: true }).waitFor();
    }
    try { await run({ ...f, state, open, refresh }); assert.deepEqual(f.errors, []); assert(state.requests.every((r) => r.auth === 'Bearer test-token')); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  try {
    for (const width of [320, 390, 1440]) await test(`Profile header and modal fit ${width}px`, { width }, async ({ page, open }) => {
      await open(); await noOverflow(page);
      const bounds = await page.locator('header button').evaluateAll((buttons) => buttons.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; }));
      assert(bounds.every((r) => r.left >= 0 && r.right <= width));
      await page.screenshot({ path: path.join(output, `profile-${width}.png`), fullPage: true });
      await page.getByRole('tab', { name: 'Pomiary', exact: true }).click(); await noOverflow(page);
      assert.equal(await page.getByText(/Obwod pasa/).count(), 0);
      await page.screenshot({ path: path.join(output, `measurements-empty-${width}.png`), fullPage: true });
      await page.getByRole('tab', { name: 'Konto', exact: true }).click(); await noOverflow(page);
      await page.screenshot({ path: path.join(output, `account-${width}.png`), fullPage: true });
    });
    await test('Personal fields avatar and color save independently of workout', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Nazwa profilu', { exact: true }).fill('Maks');
      await page.getByLabel('Data urodzenia (opcjonalnie)', { exact: true }).fill('2000-04-15');
      await page.getByRole('textbox', { name: 'Plec (opcjonalnie)', exact: true }).click(); await page.getByRole('option', { name: 'Mezczyzna', exact: true }).click();
      await page.getByRole('button', { name: 'Ikonka: Rower', exact: true }).click();
      await page.getByRole('button', { name: 'Kolor: Niebieski', exact: true }).click();
      await page.getByRole('button', { name: 'Zapisz profil', exact: true }).click(); await page.getByText('Profil zapisany.', { exact: true }).waitFor();
      assert.equal(state.profile.avatar, 'bike'); assert.equal(state.profile.avatarColor, 'blue'); assert.equal(state.profile.sex, 'male');
      await page.getByText('26 lat', { exact: true }).waitFor(); assert.equal(state.requests.length, 1);
    });
    await test('Weight-only measurement stores no invented height or waist', {}, async ({ page, state, open }) => {
      await open('Pomiary'); assert(await page.getByRole('button', { name: 'Zapisz pomiar' }).isDisabled());
      await page.getByLabel('Waga (kg)', { exact: true }).fill('81.5');
      await page.getByRole('button', { name: 'Zapisz pomiar' }).click(); await page.getByText('Pomiar zapisany.', { exact: true }).waitFor();
      assert.equal(state.requests[0].body.weight_kg, 81.5); assert.equal(state.requests[0].body.height_cm, null); assert.equal(state.requests[0].body.waist_cm, null);
      await page.getByRole('img', { name: 'Historia pomiarow: Waga' }).waitFor();
      await page.locator('label').filter({ hasText: /^Wzrost$/ }).click();
      await page.getByText('Brak pomiarow: wzrost.', { exact: true }).waitFor();
      await noOverflow(page); await page.screenshot({ path: path.join(output, 'mobile-weight.png'), fullPage: true });
    });
    await test('Editing a measurement sends only editable fields and version', { width: 1440 }, async ({ page, state, open, refresh }) => {
      state.profile.measurements = [{ id: 1, revision: 2, measured_on: '2026-10-01', weight_kg: 82, height_cm: 180, waist_cm: 89, note: 'Rano', updated_at: '2026-10-01T08:00:00Z' }, { id: 2, revision: 1, measured_on: '2026-10-06', weight_kg: 81.5, height_cm: null, waist_cm: 88.5, note: '', updated_at: '' }]; refresh();
      await open('Pomiary'); await page.getByRole('button', { name: 'Popraw pomiar 1', exact: true }).click();
      assert.equal(await page.getByLabel('Waga (kg)', { exact: true }).inputValue(), '82');
      await page.getByLabel('Waga (kg)', { exact: true }).fill('82.5');
      await page.getByRole('button', { name: 'Zapisz pomiar' }).click(); await page.getByText('Pomiar zapisany.', { exact: true }).waitFor();
      assert.equal(state.requests[0].body.revision, 2); assert(!('updated_at' in state.requests[0].body)); assert.equal(state.profile.measurements.length, 2);
      assert.equal(state.requests[0].body.waist_cm, 89); assert.equal(state.profile.measurements.find((row) => row.id === 1).waist_cm, 89);
      await noOverflow(page); await page.screenshot({ path: path.join(output, 'desktop-history.png'), fullPage: true });
    });
    await test('Lost measurement response retries same operation without duplication', {}, async ({ page, state, open }) => {
      state.loseReply = true; await open('Pomiary'); await page.getByLabel('Waga (kg)', { exact: true }).fill('80');
      await page.getByRole('button', { name: 'Zapisz pomiar' }).click(); await page.getByRole('alert').waitFor();
      assert(await page.getByLabel('Waga (kg)', { exact: true }).isDisabled());
      await page.getByRole('button', { name: 'Zapisz pomiar' }).click(); await page.getByText('Pomiar zapisany.', { exact: true }).waitFor();
      assert.equal(state.requests.length, 2); assert.deepEqual(state.requests[0].body, state.requests[1].body); assert.equal(state.profile.measurements.length, 1);
    });
    await test('Saving weight refreshes analytics without a page reload', {}, async ({ page, open }) => {
      let reads = 0;
      await page.route('**/api/analytics**', async (route) => { reads++; await route.fallback(); });
      await open('Pomiary', true); const before = reads; assert(before > 0);
      await page.getByLabel('Waga (kg)', { exact: true }).fill('81');
      const refreshed = page.waitForResponse((response) => response.url().includes('/api/analytics') && response.status() === 200);
      await page.getByRole('button', { name: 'Zapisz pomiar' }).click(); await refreshed;
      assert(reads > before); await page.getByText('Pomiar zapisany.', { exact: true }).waitFor();
    });
    await test('Conflict offers explicit reload and does not claim save', {}, async ({ page, state, open }) => {
      await open(); state.status = 409; await page.getByRole('button', { name: 'Zapisz profil' }).click(); await page.getByRole('alert').waitFor();
      assert.equal(await page.getByText('Profil zapisany.', { exact: true }).count(), 0);
      const reads = state.reads; state.profile.displayName = 'Z innej karty'; state.status = 200;
      await page.getByRole('button', { name: 'Wczytaj aktualne dane', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[role="dialog"] input')?.value === 'Z innej karty'); assert(state.reads > reads);
    });
    await test('Password mismatch and short password cannot be submitted', {}, async ({ page, open, state }) => {
      await open('Konto'); await page.getByLabel('Obecne haslo', { exact: true }).fill('current-private-password');
      await page.getByLabel('Nowe haslo', { exact: true }).fill('short'); await page.getByLabel('Powtorz nowe haslo', { exact: true }).fill('short');
      assert(await page.getByRole('button', { name: 'Zmien dane logowania' }).isDisabled());
      await page.getByLabel('Nowe haslo', { exact: true }).fill('new-private-password'); assert(await page.getByRole('button', { name: 'Zmien dane logowania' }).isDisabled()); assert.equal(state.requests.length, 0);
    });
    await test('Credential change stores replacement session and new username', {}, async ({ page, open, state }) => {
      await open('Konto'); await page.getByLabel('Login', { exact: true }).fill('maks');
      await page.getByLabel('Obecne haslo', { exact: true }).fill('current-private-password');
      await page.getByLabel('Nowe haslo', { exact: true }).fill('new-private-password'); await page.getByLabel('Powtorz nowe haslo', { exact: true }).fill('new-private-password');
      await page.getByRole('button', { name: 'Zmien dane logowania' }).click(); await page.getByText('Dane logowania zmienione. Pozostale sesje sa wylogowane.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), 'replacement-token');
      assert.equal(await page.evaluate(() => localStorage.getItem('training_username')), 'maks');
      assert.equal(await page.getByLabel('Obecne haslo', { exact: true }).inputValue(), ''); assert.equal(state.requests.length, 1);
    });
    await test('Active workout prevents changing login or password', {}, async ({ page, open, state }) => {
      state.profile.activeWorkout = true; await open('Konto'); await page.getByText('Zakoncz aktywny trening przed zmiana danych logowania.', { exact: true }).waitFor();
      assert(await page.getByLabel('Login', { exact: true }).isDisabled()); assert(await page.getByRole('button', { name: 'Zmien dane logowania' }).isDisabled()); assert.equal(state.requests.length, 0);
    });
    await test('Wrong current password keeps login session and entered username', {}, async ({ page, open, state }) => {
      await open('Konto'); state.status = 400;
      await page.getByLabel('Login', { exact: true }).fill('maks'); await page.getByLabel('Obecne haslo', { exact: true }).fill('wrong-current-password');
      await page.getByRole('button', { name: 'Zmien dane logowania' }).click(); await page.getByRole('alert').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), 'test-token');
      assert.equal(await page.getByLabel('Login', { exact: true }).inputValue(), 'maks'); assert.equal(state.profile.username, 'pi');
    });
    await test('Logout revokes current session before local token is removed', {}, async ({ page, state }) => {
      await page.goto(baseURL); const revoked = page.waitForResponse('**/api/auth/logout'); await page.getByRole('button', { name: 'Wyloguj', exact: true }).click(); await page.getByRole('button', { name: 'Zaloguj', exact: true }).waitFor();
      await revoked; assert.equal(state.logout, 'Bearer test-token'); assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), null);
    });
    console.log(`${passed} profile browser tests passed`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
