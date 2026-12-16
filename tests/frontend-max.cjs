const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');
const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'max-reference');
const reference = { lastTest: { date: '2026-10-01', value: 22 }, record: { date: '2026-09-01', value: 30 } };
const testItem = { exercise: 'pushups', displayName: 'Pompki', sets: [], restSeconds: 0, isTest: true, testReference: reference };

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, { items: [testItem], ...options });
    try { await run(f); assert.deepEqual(f.errors, []); console.log(`PASS ${name}`); passed++; }
    finally { await f.context.close(); }
  }
  async function check(region, last = 22, record = 30) {
    await region.getByText('Ostatni MAX', { exact: true }).waitFor();
    await region.getByText('Rekord MAX', { exact: true }).waitFor();
    await region.getByText(`${last} powt.`, { exact: true }).waitFor();
    if (record !== last) await region.getByText(`${record} powt.`, { exact: true }).waitFor();
    await region.getByText(`Nowy rekord od ${record + 1} powtorzen.`, { exact: true }).waitFor();
  }
  try {
    for (const width of [320, 390, 1440]) await test(`Last MAX and record are distinct before and during a test at ${width}px`, { width }, async ({ page, start, state }) => {
      await page.goto(baseURL);
      await page.getByRole('heading', { name: 'Ćwiczenia na dziś', exact: true }).waitFor();
      await check(page.getByRole('region', { name: 'Wyniki MAX: Pompki', exact: true }));
      assert.equal(await page.getByRole('tab', { name: 'Waga', exact: true }).count(), 0);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `today-${width}.png`), fullPage: true });
      await start();
      await check(page.getByRole('region', { name: 'Wyniki MAX: Pompki', exact: true }));
      assert.equal(await page.getByLabel('Wynik', { exact: true }).inputValue(), '', 'History is a reference, never a prefilled test result');
      assert.equal(state.writes.length, 0);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, `test-${width}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Zapisz i wyjdz', exact: true }).click();
      await page.getByRole('button', { name: 'Rozpocznij trening', exact: true }).waitFor();
      await start();
      await check(page.getByRole('region', { name: 'Wyniki MAX: Pompki', exact: true }));
    });
    await test('A first test has an explicit empty history and no invented zero record', { items: [{ ...testItem, testReference: { lastTest: null, record: null } }] }, async ({ page, start }) => {
      await start();
      const region = page.getByRole('region', { name: 'Wyniki MAX: Pompki', exact: true });
      await region.getByText(/Pierwszy test MAX/).waitFor();
      assert.equal(await region.getByText('0 powt.', { exact: true }).count(), 0);
    });
    await test('Each test step keeps its own exercise record and user-entered result', { items: [testItem, { ...testItem, exercise: 'pullups', displayName: 'Podciaganie', testReference: { lastTest: { date: '2026-10-01', value: 8 }, record: { date: '2026-09-01', value: 11 } } }] }, async ({ page, start, state }) => {
      await start();
      await page.getByLabel('Wynik', { exact: true }).fill('24');
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await check(page.getByRole('region', { name: 'Wyniki MAX: Podciaganie', exact: true }), 8, 11);
      assert.equal(await page.getByLabel('Wynik', { exact: true }).inputValue(), '');
      assert.equal(state.progress.done[0].value, 24);
    });
    await test('The plan includes the same MAX reference without starting a session', {}, async ({ page, state }) => {
      await page.route('**/api/plan', route => route.fulfill({ json: { date: '2026-10-23', items: [{ ...testItem, pendingTest: true, status: 'test_due', sets: [], nextAvailableOn: '2026-10-23', testReference: reference }] } }));
      await page.goto(baseURL);
      await page.getByRole('tab', { name: 'Plan', exact: true }).click();
      await check(page.getByRole('tabpanel', { name: 'Plan', exact: true }).getByRole('region', { name: 'Wyniki MAX: Pompki', exact: true }));
      assert.equal(state.starts, 0);
    });
    console.log(`${passed} MAX reference scenarios passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
