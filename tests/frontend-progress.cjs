const { openTab } = require('./navigate.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('./browser.cjs');
const { fixture, noOverflow } = require('./frontend-workout.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'progress');
const point = (date, value, id) => ({ date, value, id });
function item(exercise, displayName, goal, points) {
  const lastTest = points.at(-1) || null;
  const previousTest = points.at(-2) || null;
  const record = points.reduce((best, value) => !best || value.value > best.value ? value : best, null);
  const difference = previousTest ? lastTest.value - previousTest.value : null;
  return { exercise, displayName, goal, points, lastTest, previousTest, record,
    current: lastTest?.value || 0, testCount: points.length,
    change: previousTest ? { reps: difference, percent: Math.round(difference / previousTest.value * 1000) / 10 } : null,
    speed: 'brak danych', eta: 'brak danych' };
}
const items = [
  item('pushups', 'Pompki', 100, [point('2026-08-01', 30, 1), point('2026-08-04', 15, 2), point('2026-09-03', 22, 3)]),
  item('pullups', 'Podciaganie', 50, [point('2026-08-04', 9, 4), point('2026-09-03', 6, 5)]),
  item('squats', 'Przysiady', 300, [point('2026-09-03', 65, 6)]),
  item('abs', 'Brzuszki', 300, []),
];

function forecast(status, message, extra = {}) {
  return { status, message, date: null, weeksRemaining: null, perWeek: null, sampleCount: 0, ...extra };
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    f.progressResponse = { items };
    f.progressStatus = 200;
    await f.page.route('**/api/progress', async (route) => {
      if (f.waitResponse) await f.waitResponse;
      await route.fulfill({ status: f.progressStatus, json: f.progressResponse });
    });
    f.open = async () => {
      await f.page.goto(baseURL);
      await openTab(f.page, 'Postep');
    };
    try {
      await run(f);
      assert.deepEqual(f.errors, []);
      console.log(`PASS ${name}`);
      passed++;
    } finally { await f.context.close(); }
  }
  try {
    await test('Desktop compares real MAX tests and keeps record separate from latest', { width: 1440 }, async ({ page, open }) => {
      await open();
      const pushups = page.getByRole('region', { name: 'Postep: Pompki' });
      await pushups.getByText('22 / 100', { exact: true }).waitFor();
      await pushups.getByText('+7 powt. (+46,7%)', { exact: true }).waitFor();
      assert.equal(await pushups.getByText('Poprzedni test', { exact: true }).locator('..').getByText('15', { exact: true }).count(), 1);
      assert.equal(await pushups.getByText('Rekord MAX', { exact: true }).locator('..').getByText('30', { exact: true }).count(), 1);
      const pullups = page.getByRole('region', { name: 'Postep: Podciaganie' });
      await pullups.getByText('-3 powt. (-33,3%)', { exact: true }).waitFor();
      await page.getByRole('region', { name: 'Postep: Przysiady' }).getByText('Brak poprzedniego testu', { exact: true }).waitFor();
      const empty = page.getByRole('region', { name: 'Postep: Brzuszki' });
      assert.equal(await empty.locator('svg.recharts-surface').count(), 0);
      await empty.getByText('Brak testow MAX', { exact: true }).waitFor();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'desktop-progress.png'), fullPage: true });
    });
    await test('Chart displays dates, real time gaps and localized tooltip', { width: 1440 }, async ({ page, open }) => {
      await open();
      await page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click();
      const pushups = page.getByRole('region', { name: 'Szczegóły: Pompki', exact: true });
      await pushups.locator('.recharts-line-dots .recharts-dot').last().waitFor();
      const dots = await pushups.locator('.recharts-line-dots .recharts-dot').evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('cx'))));
      assert.equal(dots.length, 3);
      assert(Math.abs((dots[1] - dots[0]) / (dots[2] - dots[1]) - 3 / 30) < 0.001, 'Dates must be spaced by elapsed time, not equal categories');
      const axis = pushups.locator('.recharts-xAxis');
      assert((await axis.textContent()).includes('01.08.26'));
      assert((await axis.textContent()).includes('03.09.26'));
      await pushups.locator('.recharts-line-dots .recharts-dot').last().hover();
      await pushups.locator('.recharts-tooltip-wrapper').getByText('03.09.26', { exact: true }).waitFor();
      await pushups.locator('.recharts-tooltip-wrapper').getByText('Powtorzenia', { exact: false }).waitFor();
    });
    for (const width of [320, 390]) {
      await test(`Phone ${width}px keeps comparison and date labels within viewport`, { width }, async ({ page, open }) => {
        await open();
        const pushups = page.getByRole('region', { name: 'Postep: Pompki' });
        await pushups.getByText('+7 powt. (+46,7%)', { exact: true }).waitFor();
        await noOverflow(page);
        assert.equal(await page.locator('svg.recharts-surface').count(), 0, 'Overview does not render charts');
        await page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click();
        await page.locator('.recharts-line-dots .recharts-dot').last().waitFor();
        assert.equal(await page.locator('.recharts-line-dots .recharts-dot').count(), 3, 'Only the selected exercise is plotted');
        await page.screenshot({ path: path.join(output, `phone-${width}-progress.png`), fullPage: true });
      });
    }
    await test('Unchanged result is explicit and never shown as improvement', {}, async (f) => {
      f.progressResponse = { items: [item('abs', 'Brzuszki', 300, [point('2026-08-04', 40, 1), point('2026-09-03', 40, 2)])] };
      await f.open();
      await f.page.getByText('Bez zmiany', { exact: true }).waitFor();
      assert.equal(await f.page.getByText('+0', { exact: false }).count(), 0);
    });
    await test('Same-day tests render two measured dots with a readable date', {}, async (f) => {
      f.progressResponse = { items: [item('pushups', 'Pompki', 100, [point('2026-09-03', 20, 1), point('2026-09-03', 22, 2)])] };
      await f.open();
      await f.page.getByText('+2 powt. (+10%)', { exact: true }).waitFor();
      await f.page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click();
      await f.page.locator('.recharts-line-dots .recharts-dot').last().waitFor();
      assert.equal(await f.page.locator('.recharts-line-dots .recharts-dot').count(), 2);
      assert((await f.page.locator('.recharts-xAxis').textContent()).includes('03.09.26'));
      await noOverflow(f.page);
    });
    await test('Loading, server failure and retry do not show fake zero results', {}, async (f) => {
      let release;
      f.waitResponse = new Promise((resolve) => { release = resolve; });
      f.progressStatus = 500;
      f.progressResponse = { detail: 'Testowy blad postepu' };
      await f.open();
      await f.page.getByRole('status', { name: 'Wczytywanie postepu' }).waitFor();
      assert.equal(await f.page.getByRole('region', { name: 'Postep: Pompki' }).count(), 0);
      release();
      await f.page.getByRole('alert').getByText('Testowy blad postepu', { exact: true }).waitFor();
      f.progressStatus = 200;
      f.progressResponse = { items };
      await f.page.getByRole('button', { name: 'Ponow', exact: true }).click();
      await f.page.getByText('22 / 100', { exact: true }).waitFor();
    });
    await test('Empty response shows an explicit state instead of blank charts', {}, async (f) => {
      f.progressResponse = { items: [] };
      await f.open();
      await f.page.getByText('Brak wynikow testow MAX.', { exact: true }).waitFor();
      assert.equal(await f.page.locator('svg.recharts-surface').count(), 0);
    });
    for (const width of [320, 1440]) {
      await test(`ETA ${width}px shows an approximate date, weeks and recent rate`, { width }, async (f) => {
        const measured = item('pushups', 'Pompki', 100, [point('2026-09-01', 10, 1), point('2026-09-15', 20, 2), point('2026-09-29', 30, 3)]);
        measured.forecast = forecast('estimated', 'Szacunek przy utrzymaniu tempa', {
          date: '2027-01-05', weeksRemaining: 14, perWeek: 5, sampleCount: 3,
        });
        f.progressResponse = { items: [measured] };
        await f.open();
        await f.page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click();
        await f.page.getByRole('button', { name: 'Prognoza do celu', exact: true }).click();
        await f.page.getByText('Ok. 05 stycznia 2027', { exact: true }).waitFor();
        await f.page.getByText('Za ok. 14 tyg.', { exact: true }).waitFor();
        await f.page.getByText('5 powt. / tydz.', { exact: true }).waitFor();
        await f.page.getByText('Testow z roznych dni: 3', { exact: true }).waitFor();
        await noOverflow(f.page);
        await f.page.screenshot({ path: path.join(output, `eta-${width}.png`), fullPage: true });
      });
    }
    await test('No date is invented for every blocked ETA status', { width: 320 }, async (f) => {
      const messages = [
        ['no_tests', 'Brak testow MAX'],
        ['insufficient', 'Potrzeba 3 testow z roznych dni'],
        ['declining', 'Ostatni wynik spadl'],
        ['flat', 'Ostatni wynik bez wzrostu'],
        ['unstable', 'Trend nie jest jeszcze stabilny'],
        ['short_span', 'Zbyt krotki okres pomiarow'],
        ['stale', 'Ostatni test jest nieaktualny'],
        ['distant', 'Cel poza horyzontem 180 dni'],
        ['expired', 'Termin prognozy minal; potrzebny nowy pomiar'],
        ['future_test', 'Data testu jest w przyszlosci'],
      ];
      f.progressResponse = { items: messages.map(([status, message], index) => ({
        ...item(`test-${index}`, `Cwiczenie ${index}`, 100, []),
        forecast: forecast(status, message), eta: '1300 tyg.',
      })) };
      await f.open();
      for (const [index, [, message]] of messages.entries()) {
        await f.page.getByRole('button', { name: `Szczegóły: Cwiczenie ${index}`, exact: true }).click();
        await f.page.getByRole('button', { name: 'Prognoza do celu', exact: true }).click();
        const card = f.page.getByRole('region', { name: `Szczegóły: Cwiczenie ${index}`, exact: true });
        await card.getByText('ETA do celu', { exact: true }).locator('..').getByText(message, { exact: true }).waitFor();
        assert.equal(await card.getByText('1300 tyg.', { exact: true }).count(), 0);
        await f.page.getByRole('button', { name: 'Wszystkie ćwiczenia', exact: true }).click();
      }
      assert.equal(await f.page.getByText(/^Za ok\./).count(), 0);
      await noOverflow(f.page);
      await f.page.screenshot({ path: path.join(output, 'eta-blocked-320.png'), fullPage: true });
    });
    await test('A completed goal is recognized from one MAX test without an ETA', {}, async (f) => {
      f.progressResponse = { items: [{ ...item('pushups', 'Pompki', 100, [point('2026-09-29', 100, 1)]),
        forecast: forecast('achieved', 'Cel osiagniety w tescie') }] };
      await f.open();
      await f.page.getByRole('button', { name: 'Szczegóły: Pompki', exact: true }).click();
      await f.page.getByRole('button', { name: 'Prognoza do celu', exact: true }).click();
      await f.page.getByText('Cel osiagniety w tescie', { exact: true }).waitFor();
      assert.equal(await f.page.getByText(/^Za ok\./).count(), 0);
      await noOverflow(f.page);
    });
    console.log(`${passed} progress browser scenarios passed; screenshots: ${output}`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
