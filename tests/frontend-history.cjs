const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'history');

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    const state = {
      rows: [
        { id: 1, type: 'test', exercise: 'pushups', displayName: 'Pompki', event_date: '2026-09-03', measured_reps: 22, sets_json: '[]', sets: [], version: 'v1', correctionCount: 0 },
        { id: 2, type: 'workout', exercise: 'squats', displayName: 'Przysiady', event_date: '2026-09-01', measured_reps: null, sets_json: '[16,14,16,18]', sets: [16,14,16,18], setsDisplay: [16,14,16,18,'MAX'], version: 'v1', correctionCount: 0 },
      ],
      previewCalls: [], saveCalls: [], applied: new Map(), changes: [], previewStatus: 200,
      saveStatus: 200, loseReply: false, detailsStatus: 200, latest: true, progressReads: 0, authenticated: [],
    };
    await f.page.route('**/api/history**', handler);
    await f.page.route('**/api/tests', handler);
    await f.page.route('**/api/progress', async (route) => {
      state.progressReads++;
      return route.fulfill({ json: { items: [] } });
    });
    async function handler(route) {
      state.authenticated.push(route.request().headers().authorization === 'Bearer test-token');
      const endpoint = new URL(route.request().url()).pathname;
      const parts = endpoint.split('/');
      const row = state.rows.find((row) => row.id === Number(parts[3]));
      if (endpoint.endsWith('/corrections')) {
        if (state.detailsStatus !== 200) return route.fulfill({ status: state.detailsStatus, json: { detail: 'Brak dostepu' } });
        return route.fulfill({ json: { item: row, changes: state.changes } });
      }
      if (endpoint.endsWith('/preview')) {
        const body = route.request().postDataJSON(); state.previewCalls.push(body);
        if (state.previewStatus !== 200) return route.fulfill({ status: state.previewStatus, json: { detail: 'Najpierw zakoncz aktywny trening. Historia nie zostala zmieniona.' } });
        const after = { ...row, ...(row.type === 'test' ? { measured_reps: body.measured_reps, sets_json: '[]' } : { sets_json: JSON.stringify(body.sets) }) };
        return route.fulfill({ json: { before: row, after, previewToken: 'signed-preview', impact: {
          planChanged: false, latestTest: state.latest && row.type === 'test', currentCycle: '21-25', suggestedCycle: '26-30',
          message: state.latest && row.type === 'test' ? 'Poprawiasz ostatni test MAX, na ktorym oparto cykl. Biezacy plan pozostanie bez zmian.' : 'Biezacy plan pozostanie bez zmian.',
          outcomeMessage: row.type === 'workout' ? 'Ocena wykonania treningu pozostaje bez zmian.' : null,
        } } });
      }
      if (endpoint.endsWith('/correct')) {
        const body = route.request().postDataJSON(); state.saveCalls.push(body);
        if (state.saveStatus !== 200) return route.fulfill({ status: state.saveStatus, json: { detail: 'Korekta nie zostala potwierdzona' } });
        if (!state.applied.has(body.request_id)) {
          const before = { ...row };
          if (row.type === 'test') row.measured_reps = body.measured_reps;
          else { row.sets = body.sets; row.setsDisplay = body.sets; row.sets_json = JSON.stringify(body.sets); }
          row.version = 'v2'; row.correctionCount++;
          state.changes.unshift({ id: state.changes.length + 1, createdAt: '2026-10-07T10:00:00Z', reason: body.reason, before, after: { ...row } });
          state.applied.set(body.request_id, true);
        }
        if (state.loseReply) { state.loseReply = false; return route.abort('failed'); }
        return route.fulfill({ json: { ok: true, planChanged: false } });
      }
      return route.fulfill({ json: { items: endpoint === '/api/tests' ? state.rows.filter((row) => row.type === 'test') : state.rows } });
    }
    async function open(tab = 'Historia', id = 1, primeProgress = false) {
      await f.page.goto(baseURL);
      if (primeProgress) {
        await openTab(f.page, 'Postep');
        await f.page.getByText('Brak wynikow testow MAX.', { exact: true }).waitFor();
      }
      await openTab(f.page, tab);
      await f.page.getByRole('button', { name: `Popraw wynik ${id}`, exact: true }).click();
      await f.page.getByRole('dialog').waitFor();
      await f.page.getByLabel(id === 1 ? 'Wynik MAX' : 'Seria 1', { exact: true }).waitFor();
    }
    try {
      await run({ ...f, state, open });
      assert.deepEqual(f.errors, []);
      assert(state.authenticated.every(Boolean), 'Correction calls must be authenticated');
      console.log(`PASS ${name}`); passed++;
    } finally { await f.context.close(); }
  }
  try {
    await test('Desktop correction updates its table and invalidates retained reports until revisited', { width: 1440 }, async ({ page, state, open }) => {
      await open('Testy', 1, true);
      assert.equal(await page.getByLabel('Wynik MAX', { exact: true }).inputValue(), '22');
      assert.equal(await page.getByLabel('Seria 1', { exact: true }).count(), 0);
      await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByLabel('Powod korekty (opcjonalnie)').fill('Pomylka przy wpisywaniu');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click();
      await page.getByText('Cykl wedlug poprawionego wyniku:', { exact: false }).waitFor();
      assert.equal(state.saveCalls.length, 0);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'desktop-preview.png'), fullPage: true });
      await page.getByRole('button', { name: 'Wroc do edycji' }).click();
      assert.equal(await page.getByLabel('Wynik MAX', { exact: true }).inputValue(), '30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click();
      const reads = state.progressReads;
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByText('Korekta zapisana. Biezacy plan pozostaje bez zmian.', { exact: true }).waitFor();
      assert.equal(state.rows[0].measured_reps, 30);
      assert.equal(state.applied.size, 1);
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      assert.equal(state.progressReads, reads, 'Inactive reports must not fetch in the background');
      await openTab(page, 'Postep');
      await page.getByText('Brak wynikow testow MAX.', { exact: true }).waitFor();
      assert(state.progressReads > reads);
      await openTab(page, 'Testy');
      await page.getByRole('button', { name: 'Popraw wynik 1', exact: true }).click();
      await page.getByText('Poprzednie korekty', { exact: true }).waitFor();
      await page.getByText('22 MAX → 30 MAX', { exact: true }).waitFor();
    });
    await test('Mobile squat correction preserves unknown fifth MAX until entered', { width: 320 }, async ({ page, state, open }) => {
      await open('Historia', 2);
      await page.getByText('Zapis zawiera 4 serie. Wynik piatej serii MAX nie jest znany.', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Seria 5', { exact: true }).count(), 0);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'mobile-sets.png'), fullPage: true });
      await page.getByRole('button', { name: 'Dodaj serie', exact: true }).click();
      assert(await page.getByRole('button', { name: 'Sprawdz zmiany' }).isDisabled());
      await page.getByLabel('Seria 5', { exact: true }).fill('24');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click();
      await page.getByText('Ocena wykonania treningu pozostaje bez zmian.', { exact: true }).waitFor();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'mobile-preview.png'), fullPage: true });
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByText('Korekta zapisana. Biezacy plan pozostaje bez zmian.', { exact: true }).waitFor();
      assert.deepEqual(state.rows[1].sets, [16,14,16,18,24]);
      await noOverflow(page);
    });
    await test('Cancel does not preview or save', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('40');
      await page.getByRole('button', { name: 'Anuluj', exact: true }).click();
      assert.equal(state.previewCalls.length, 0); assert.equal(state.saveCalls.length, 0);
    });
    await test('Empty and zero test MAX cannot be submitted', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('');
      assert(await page.getByRole('button', { name: 'Sprawdz zmiany' }).isDisabled());
      await page.getByLabel('Wynik MAX', { exact: true }).fill('0');
      assert(await page.getByRole('button', { name: 'Sprawdz zmiany' }).isDisabled());
      assert.equal(state.previewCalls.length, 0);
    });
    await test('Active workout blocks preview without changing draft', {}, async ({ page, state, open }) => {
      state.previewStatus = 409;
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click();
      await page.getByRole('alert').filter({ hasText: 'Najpierw zakoncz aktywny trening' }).waitFor();
      assert.equal(await page.getByLabel('Wynik MAX', { exact: true }).inputValue(), '30');
      assert.equal(state.saveCalls.length, 0);
    });
    await test('Save conflict is explicit and does not claim success', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click(); state.saveStatus = 409;
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByRole('alert').filter({ hasText: 'Korekta nie zostala potwierdzona' }).waitFor();
      assert.equal(state.rows[0].measured_reps, 22);
      assert.equal(await page.getByText('Korekta zapisana. Biezacy plan pozostaje bez zmian.', { exact: true }).count(), 0);
      await page.getByRole('button', { name: 'Wroc do edycji' }).click();
      assert.equal(await page.getByLabel('Wynik MAX', { exact: true }).inputValue(), '30');
    });
    await test('Backup failure retains exact correction for retry', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click(); state.saveStatus = 500;
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByRole('alert').waitFor(); assert.equal(state.applied.size, 0);
      state.saveStatus = 200; await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByText('Korekta zapisana. Biezacy plan pozostaje bez zmian.', { exact: true }).waitFor();
      assert.deepEqual(state.saveCalls[0], state.saveCalls[1]);
    });
    await test('Lost reply retry uses same ID and applies only once', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click(); state.loseReply = true;
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByRole('alert').waitFor(); assert.equal(state.applied.size, 1);
      assert(await page.getByRole('button', { name: 'Wroc do edycji' }).isDisabled());
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByText('Korekta zapisana. Biezacy plan pozostaje bez zmian.', { exact: true }).waitFor();
      assert.equal(state.applied.size, 1); assert.equal(state.changes.length, 1);
      assert.deepEqual(state.saveCalls[0], state.saveCalls[1]);
    });
    await test('Expired login during save never confirms correction', {}, async ({ page, state, open }) => {
      await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click(); state.saveStatus = 401;
      await page.getByRole('button', { name: 'Zatwierdz korekte' }).click();
      await page.getByRole('alert').filter({ hasText: 'Sesja wygasla' }).waitFor();
      assert.equal(state.applied.size, 0);
      assert.equal(await page.evaluate(() => localStorage.getItem('training_token')), null);
    });
    await test('Legacy single-series test defaults to its actual MAX', {}, async ({ page, state, open }) => {
      state.rows[0].measured_reps = null; state.rows[0].sets_json = '[20]';
      await open('Testy'); assert.equal(await page.getByLabel('Wynik MAX', { exact: true }).inputValue(), '20');
    });
    await test('Historical test preview does not suggest changing current cycle', {}, async ({ page, state, open }) => {
      state.latest = false; await open(); await page.getByLabel('Wynik MAX', { exact: true }).fill('30');
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click();
      await page.getByText('Biezacy plan pozostanie bez zmian.', { exact: true }).waitFor();
      assert.equal(await page.getByText('Cykl wedlug poprawionego wyniku:', { exact: false }).count(), 0);
    });
    await test('Series removal edits only explicit draft and last series cannot be removed', {}, async ({ page, state, open }) => {
      await open('Historia', 2);
      for (let length = 4; length > 1; length--) await page.getByRole('button', { name: `Usun serie ${length}`, exact: true }).click();
      assert(await page.getByRole('button', { name: 'Usun serie 1', exact: true }).isDisabled());
      assert.deepEqual(state.rows[1].sets, [16,14,16,18]);
      await page.getByRole('button', { name: 'Sprawdz zmiany' }).click();
      assert.deepEqual(state.previewCalls[0].sets, [16]);
    });
    await test('Empty history on phone is explicit and contained', { width: 320 }, async ({ page, state }) => {
      state.rows = []; await page.goto(baseURL);
      await page.getByRole('tab', { name: 'Historia', exact: true }).click();
      await page.getByText('Brak zapisow.', { exact: true }).first().waitFor();
      await noOverflow(page);
    });
    console.log(`${passed} history browser scenarios passed`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
