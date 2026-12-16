const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { launchBrowser } = require('./browser.cjs');

const baseURL = process.env.TRAINING_TEST_URL || 'http://127.0.0.1:5178';
const output = path.join(__dirname, '..', 'test-results', 'workout');
const item = { exercise: 'pushups', displayName: 'Pompki', sets: [10, 11, 12], restSeconds: 60 };

async function fixture(browser, { width = 390, height = 844, progress = {}, index = 0, cached, insecure = false, realAudio = false, noAudio = false, items = [item] } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(({ cached, insecure, realAudio, noAudio }) => {
    localStorage.setItem('training_token', 'test-token');
    if (cached) localStorage.setItem('training_workout_99', JSON.stringify(cached));
    window.__audio = [];
    window.__wake = { acquired: 0, released: 0 };
    window.__hidden = false;
    Object.defineProperty(document, 'visibilityState', { get: () => window.__hidden ? 'hidden' : 'visible' });
    if (insecure) Object.defineProperty(window, 'isSecureContext', { value: false });
    Object.defineProperty(navigator, 'wakeLock', { value: {
      async request() {
        window.__wake.acquired++;
        const lock = new EventTarget();
        lock.release = async () => { window.__wake.released++; lock.dispatchEvent(new Event('release')); };
        return lock;
      },
    } });
    if (noAudio) {
      window.AudioContext = undefined;
      window.webkitAudioContext = undefined;
    } else if (!realAudio) {
      window.AudioContext = class extends EventTarget {
        constructor() { super(); this.state = 'suspended'; this.currentTime = 0; this.destination = {}; window.__audioContext = this; }
        async resume() { if (window.__audioBlocked) throw new Error('Activation required'); this.state = 'running'; this.dispatchEvent(new Event('statechange')); }
        suspend() { this.state = 'suspended'; this.dispatchEvent(new Event('statechange')); }
        createOscillator() {
          const record = { frequency: 0, start: null, stops: [] };
          window.__audio.push(record);
          return {
            frequency: { set value(value) { record.frequency = value; } },
            connect() {}, disconnect() {}, start(value) { record.start = value; },
            stop(value) { record.stops.push(value ?? 'cancelled'); },
          };
        }
        createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
      };
    }
  }, { cached, insecure, realAudio, noAudio });
  const state = { progress, index, writes: [], complete: null, failSave: false, revision: 0,
    errorCode: 0, loseReply: false, loseComplete: false, completions: 0, starts: 0, lastRequest: null };
  await page.route('**/api/**', async (route) => {
    const endpoint = new URL(route.request().url()).pathname;
    let result = {};
    if (endpoint === '/api/dashboard') result = { today: items };
    else if (endpoint === '/api/workout-session/start') {
      state.starts++;
      result = { session: { id: 99, revision: state.revision, current_step_index: state.index, payload: { items }, progress: state.progress } };
    }
    else if (endpoint === '/api/workout-session/progress') {
      if (state.failSave) return route.fulfill({ status: 500, json: { detail: 'Testowy blad zapisu' } });
      if (state.errorCode) return route.fulfill({ status: state.errorCode, json: { detail: 'Testowy konflikt' } });
      const body = route.request().postDataJSON();
      if (body.request_id === state.lastRequest) return route.fulfill({ json: { ok: true, revision: state.revision } });
      if (body.expected_revision !== state.revision) return route.fulfill({ status: 409, json: { detail: 'Stale revision' } });
      state.writes.push(body);
      state.progress = body.progress;
      state.index = body.current_step_index;
      state.revision++;
      state.lastRequest = body.request_id;
      if (state.loseReply) { state.loseReply = false; return route.abort('failed'); }
      result = { ok: true, revision: state.revision };
    } else if (endpoint === '/api/workout-session/complete') {
      if (state.failSave) return route.fulfill({ status: 500, json: { detail: 'Testowy blad zapisu' } });
      if (!state.complete) state.completions++;
      state.complete = route.request().postDataJSON();
      if (state.loseComplete) { state.loseComplete = false; state.failSave = true; return route.abort('failed'); }
      result = { summary: { backupVerified: true, items: [] } };
    } else if (endpoint === '/api/plan' || endpoint === '/api/progress') result = { items: [] };
    else if (endpoint === '/api/history' || endpoint === '/api/tests') result = { items: [] };
    else if (endpoint === '/api/analytics') result = { weekly: [], perExercise: [] };
    await route.fulfill({ json: result });
  });
  async function start() {
    await page.goto(baseURL);
    await page.getByRole('button', { name: /Rozpocznij trening|Wznow trening/ }).click();
    await page.getByRole('heading', { name: 'Trening w toku' }).waitFor();
  }
  return { context, page, state, errors, start };
}

async function noOverflow(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Page overflows horizontally');
}

module.exports = { fixture, noOverflow };
if (require.main === module) (async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchBrowser();
  let passed = 0;
  async function test(name, options, run) {
    const f = await fixture(browser, options);
    try {
      await run(f);
      assert.deepEqual(f.errors, []);
      console.log(`PASS ${name}`);
      passed++;
    } finally { await f.context.close(); }
  }
  try {
    await test('Deadline timer catches up after suspended callbacks; one alarm', {}, async ({ page, start, state }) => {
      await page.clock.install();
      await start();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'mobile-work.png'), fullPage: true });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      assert.equal(await page.getByRole('timer').innerText(), '1:00');
      assert(state.progress.restUntil);
      assert.equal(await page.evaluate(() => window.__audio.length), 3);
      await page.clock.fastForward(45000);
      assert.equal(await page.getByRole('timer').innerText(), '0:15');
      await page.screenshot({ path: path.join(output, 'mobile-rest.png'), fullPage: true });
      await page.clock.fastForward(16000);
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(await page.getByRole('timer').count(), 0);
      assert.equal(await page.evaluate(() => window.__audio.length), 3);
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('training_workout_99')).restUntil === null);
      const saved = page.waitForResponse((response) => response.url().endsWith('/api/workout-session/progress') && response.request().postDataJSON().progress.restUntil === null);
      await page.clock.runFor(750);
      await saved;
      assert.equal(state.progress.restUntil, null);
    });
    await test('Sound preferences persist; skip cancels and persists timer', { width: 320 }, async ({ page, start, state }) => {
      await start();
      await noOverflow(page);
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      const slider = page.getByRole('slider', { name: 'Glosnosc sygnalu' });
      await slider.focus();
      await slider.press('End');
      await page.getByRole('button', { name: 'Odsluchaj sygnal' }).click();
      await page.waitForFunction(() => window.__audio.length === 3);
      await page.screenshot({ path: path.join(output, 'mobile-settings.png'), fullPage: true });
      await page.getByText('Sygnal na koniec przerwy', { exact: true }).click();
      assert(!await page.getByRole('switch', { name: 'Sygnal na koniec przerwy' }).isChecked());
      assert(await page.getByRole('button', { name: 'Odsluchaj sygnal' }).isDisabled());
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      assert.equal(await page.evaluate(() => window.__audio.length), 3);
      await page.getByRole('button', { name: 'Wlacz sygnal', exact: true }).click();
      await page.waitForFunction(() => window.__audio.length === 6);
      await page.getByRole('button', { name: 'Pomin przerwe' }).click();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(state.progress.restUntil, null);
      assert(await page.evaluate(() => window.__audio.slice(3).every((node) => node.stops.includes('cancelled'))));
      await page.reload();
      await page.getByRole('button', { name: 'Rozpocznij trening' }).click();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(await page.getByRole('timer').count(), 0);
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      assert.equal(await slider.getAttribute('aria-valuenow'), '100');
      await noOverflow(page);
    });
    await test('Rest resumes with real remaining time and save/exit', {
      index: 1, progress: { done: { 0: { ...item, value: 10 } }, restUntil: new Date(Date.now() + 30000).toISOString() },
    }, async ({ page, start, state }) => {
      await start();
      await page.getByRole('timer').waitFor();
      assert.match(await page.getByRole('timer').innerText(), /^0:2[5-9]$|^0:30$/);
      const deadline = state.progress.restUntil;
      await page.getByRole('button', { name: 'Zapisz i wyjdz' }).click();
      await page.getByRole('button', { name: 'Rozpocznij trening' }).waitFor();
      assert.equal(state.progress.restUntil, deadline);
      await page.waitForFunction(() => window.__wake.released > 0);
    });
    await test('Stale cached rest from another step is ignored', {
      index: 1, progress: { savedAt: new Date().toISOString() },
      cached: { index: 0, restUntil: new Date(Date.now() + 60000).toISOString(), savedAt: new Date(Date.now() + 5000).toISOString() },
    }, async ({ page, start }) => {
      await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(await page.getByRole('timer').count(), 0);
    });
    await test('Newer cache with explicit cleared rest wins over stale server', {
      index: 1, progress: { savedAt: new Date(Date.now() - 5000).toISOString(), restUntil: new Date(Date.now() + 60000).toISOString() },
      cached: { index: 1, restUntil: null, savedAt: new Date().toISOString() },
    }, async ({ page, start }) => {
      await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(await page.getByRole('timer').count(), 0);
    });
    await test('Failed skip keeps rest and shows save error', {}, async ({ page, start, state }) => {
      await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      state.failSave = true;
      await page.getByRole('button', { name: 'Pomin przerwe' }).click();
      await page.getByText('Zapis czeka na polaczenie', { exact: true }).waitFor();
      assert.equal(await page.getByRole('timer').count(), 1);
      assert(state.progress.restUntil);
    });
    await test('Wake lock releases on hiding, reacquires on return and switches off', {}, async ({ page, start }) => {
      await start();
      await page.waitForFunction(() => window.__wake.acquired === 1);
      await page.evaluate(() => { window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
      await page.waitForFunction(() => window.__wake.released === 1);
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      await page.waitForFunction(() => window.__wake.acquired === 2);
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      await page.getByText('Utrzymuj wlaczony ekran', { exact: true }).click();
      await page.waitForFunction(() => window.__wake.released === 2);
    });
    await test('Browser history lifecycle releases and reacquires screen lock', {}, async ({ page, start }) => {
      await start();
      await page.waitForFunction(() => window.__wake.acquired === 1);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      await page.waitForFunction(() => window.__wake.released === 1);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await page.waitForFunction(() => window.__wake.acquired === 2);
    });
    await test('Returning while the old screen-lock request is settling reacquires it', {}, async ({ context, page, start }) => {
      await context.addInitScript(() => {
        const request = navigator.wakeLock.request.bind(navigator.wakeLock);
        navigator.wakeLock.request = async () => {
          const lock = await request();
          if (window.__wake.acquired !== 1) return lock;
          const release = lock.release;
          lock.release = async () => {
            await release();
            await new Promise((resolve) => { window.__resolveRelease = resolve; });
          };
          return new Promise((resolve) => { window.__resolveWake = () => resolve(lock); });
        };
      });
      await start();
      await page.waitForFunction(() => Boolean(window.__resolveWake));
      await page.evaluate(() => { window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); window.__resolveWake(); });
      await page.waitForFunction(() => Boolean(window.__resolveRelease));
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); window.__resolveRelease(); });
      await page.waitForFunction(() => window.__wake.acquired === 2);
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      await page.getByText('Ekran pozostaje wlaczony', { exact: true }).waitFor();
    });
    await test('Suspended audio is rescheduled using real remaining rest time', {}, async ({ page, start }) => {
      await page.clock.install();
      await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      await page.waitForFunction(() => window.__audio.length === 3);
      await page.evaluate(() => { window.__audioContext.suspend(); window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
      assert(await page.evaluate(() => window.__audio.every((tone) => tone.stops.includes('cancelled'))));
      await page.clock.fastForward(45000);
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      await page.waitForFunction(() => window.__audio.length === 6);
      const signal = await page.evaluate(() => window.__audio.slice(3));
      assert(signal[0].start > 14 && signal[0].start <= 15, 'Audio clock must not keep the old 60s delay');
      await page.clock.fastForward(16000);
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__audio.length), 6);
    });
    await test('Returning after rest expiry does not play stale suspended alarm', {}, async ({ page, start }) => {
      await page.clock.install();
      await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      await page.evaluate(() => { window.__audioContext.suspend(); window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
      await page.clock.fastForward(90000);
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__audio.length), 3);
      assert(await page.evaluate(() => window.__audio.every((tone) => tone.stops.includes('cancelled'))));
    });
    await test('Blocked audio can be restored with a user action during rest', {}, async ({ page, start }) => {
      await start();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      await page.evaluate(() => { window.__audioBlocked = true; window.__audioContext.suspend(); window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
      await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
      await page.getByRole('button', { name: 'Przywroc sygnal' }).waitFor();
      await page.getByRole('button', { name: 'Przywroc sygnal' }).click();
      await page.getByRole('alert').filter({ hasText: 'Przegladarka zablokowala dzwiek' }).waitFor();
      assert.equal(await page.getByRole('timer').count(), 1);
      await page.evaluate(() => { window.__audioBlocked = false; });
      await page.getByRole('button', { name: 'Przywroc sygnal' }).click();
      await page.waitForFunction(() => window.__audio.length === 6);
      assert.equal(await page.getByRole('button', { name: 'Przywroc sygnal' }).count(), 0);
      assert.equal(await page.getByRole('alert').count(), 0);
    });
    await test('HTTP capability shows honest HTTPS requirement', { insecure: true }, async ({ page, start }) => {
      await start();
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      await page.getByText('Dostepne po wlaczeniu HTTPS', { exact: true }).waitFor();
      assert(await page.getByRole('switch', { name: 'Utrzymuj wlaczony ekran' }).isDisabled());
      assert.equal(await page.evaluate(() => window.__wake.acquired), 0);
    });
    await test('MAX default, edited result, finish summary and screen release', { width: 1440, index: 2,
      progress: { done: { 0: { kind: 'set', exercise: 'pushups', value: 10 }, 1: { kind: 'set', exercise: 'pushups', value: 11 } } },
    }, async ({ page, start, state }) => {
      await start();
      const input = page.getByRole('textbox', { name: 'Ile zrobiles?' });
      assert.equal(await input.inputValue(), '12');
      await input.fill('25');
      await page.screenshot({ path: path.join(output, 'desktop-max.png'), fullPage: true });
      await page.getByRole('button', { name: 'Zakoncz trening' }).click();
      await page.getByRole('heading', { name: 'Trening zapisany' }).waitFor();
      assert.equal(state.complete.progress.done[2].value, 25);
      await page.waitForFunction(() => window.__wake.released === 1);
      await noOverflow(page);
    });
    await test('Unsupported audio produces feedback instead of crash', { noAudio: true }, async ({ page, start }) => {
      await start();
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      await page.getByRole('button', { name: 'Odsluchaj sygnal' }).click();
      await page.getByRole('alert').filter({ hasText: 'Przegladarka zablokowala dzwiek' }).waitFor();
    });
    await test('Lost progress reply is replayed once and advances safely', {}, async ({ page, start, state }) => {
      await start();
      state.loseReply = true;
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zapis czeka na polaczenie', { exact: true }).waitFor();
      assert(await page.getByRole('button', { name: 'Zrobione', exact: true }).isDisabled());
      await page.getByRole('button', { name: 'Ponow zapis' }).click();
      await page.getByRole('timer').waitFor();
      assert.equal(state.writes.filter((body) => body.current_step_index === 1).length, 1);
    });
    await test('Offline result survives reload and retries before continuing', {}, async ({ page, start, state }) => {
      await start();
      state.failSave = true;
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zapis czeka na polaczenie', { exact: true }).waitFor();
      const cache = await page.evaluate(() => JSON.parse(localStorage.getItem('training_workout_99')));
      assert.equal(cache.done[0].value, 10);
      assert.equal(cache.queue.at(-1).kind, 'advance');
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'mobile-pending-save.png'), fullPage: true });
      state.failSave = false;
      const starts = state.starts;
      await start();
      await page.getByRole('timer').waitFor();
      assert.equal(state.starts, starts, 'Must resume the existing local session');
      assert.equal(state.progress.done[0].value, 10);
    });
    await test('Offline MAX draft is saved locally then synchronized', { index: 2,
      progress: { done: { 0: { kind: 'set', exercise: 'pushups', value: 10 }, 1: { kind: 'set', exercise: 'pushups', value: 11 } } },
    }, async ({ page, start, context, state }) => {
      await start();
      await context.setOffline(true);
      await page.getByRole('textbox', { name: 'Ile zrobiles?' }).fill('27');
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('training_workout_99')).draft.maxSetValue === 27);
      await page.getByText('Offline - zapis lokalny', { exact: true }).waitFor();
      await page.waitForTimeout(800);
      await context.setOffline(false);
      await page.getByText('Zapisano na serwerze', { exact: true }).waitFor();
      assert.equal(state.progress.draft.maxSetValue, 27);
    });
    await test('MAX draft survives reload before the 700ms save debounce', { index: 2,
      progress: { done: { 0: { kind: 'set', exercise: 'pushups', value: 10 }, 1: { kind: 'set', exercise: 'pushups', value: 11 } } },
    }, async ({ page, start, state }) => {
      await page.clock.install({ time: new Date('2026-10-07T12:00:00Z') });
      await page.clock.pauseAt(new Date('2026-10-07T12:00:01Z'));
      await start();
      state.failSave = true;
      await page.getByRole('textbox', { name: 'Ile zrobiles?' }).fill('31');
      const cache = await page.evaluate(() => JSON.parse(localStorage.getItem('training_workout_99')));
      assert.equal(cache.queue.at(-1).checkpoint.draft.maxSetValue, 31);
      const starts = state.starts;
      await page.reload();
      state.failSave = false;
      await page.getByRole('button', { name: 'Wznow trening' }).click();
      await page.clock.resume();
      await page.getByText('Zapisano na serwerze', { exact: true }).waitFor();
      assert.equal(await page.getByRole('textbox', { name: 'Ile zrobiles?' }).inputValue(), '31');
      assert.equal(state.progress.draft.maxSetValue, 31);
      assert.equal(state.starts, starts);
      assert.equal(state.completions, 0);
    });
    await test('Hiding the phone flushes the durable draft without waiting for debounce', { index: 2,
      progress: { done: { 0: { kind: 'set', exercise: 'pushups', value: 10 }, 1: { kind: 'set', exercise: 'pushups', value: 11 } } },
    }, async ({ page, start, state }) => {
      await page.clock.install({ time: new Date('2026-10-07T12:00:00Z') });
      await page.clock.pauseAt(new Date('2026-10-07T12:00:01Z'));
      await start();
      await page.getByRole('textbox', { name: 'Ile zrobiles?' }).fill('29');
      const saved = page.waitForResponse((response) => response.url().endsWith('/api/workout-session/progress') && response.request().postDataJSON().progress.draft?.maxSetValue === 29);
      await page.evaluate(() => { window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
      await saved;
      assert.equal(state.progress.draft.maxSetValue, 29);
      assert.equal(state.completions, 0);
    });
    await test('Landscape phone layout keeps MAX and rest controls within the screen', { width: 844, height: 390 }, async ({ page, start }) => {
      await start();
      await noOverflow(page);
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('timer').waitFor();
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'phone-landscape-rest.png'), fullPage: true });
      await page.getByRole('button', { name: 'Pomin przerwe' }).click();
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByRole('button', { name: 'Pomin przerwe' }).click();
      await page.getByRole('textbox', { name: 'Ile zrobiles?' }).fill('100');
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, 'phone-landscape-max.png'), fullPage: true });
    });
    await test('Lost completion reply survives reload without creating another workout', { index: 2,
      progress: { done: { 0: { kind: 'set', exercise: 'pushups', value: 10 }, 1: { kind: 'set', exercise: 'pushups', value: 11 } } },
    }, async ({ page, start, state }) => {
      await start();
      state.loseComplete = true;
      await page.getByRole('button', { name: 'Zakoncz trening' }).click();
      await page.getByText('Zapis czeka na polaczenie', { exact: true }).waitFor();
      const starts = state.starts;
      state.failSave = false;
      await page.reload();
      await page.getByRole('button', { name: 'Wznow trening' }).click();
      await page.getByRole('heading', { name: 'Trening zapisany' }).waitFor();
      assert.equal(state.starts, starts);
      assert.equal(state.completions, 1);
      assert.equal(await page.evaluate(() => localStorage.getItem('training_workout_99')), null);
    });
    await test('Double completion click sends a single operation', { index: 2,
      progress: { done: { 0: { kind: 'set', exercise: 'pushups', value: 10 }, 1: { kind: 'set', exercise: 'pushups', value: 11 } } },
    }, async ({ page, start, state }) => {
      await start();
      let calls = 0;
      page.on('request', (request) => { if (request.url().endsWith('/api/workout-session/complete')) calls++; });
      await page.getByRole('button', { name: 'Zakoncz trening' }).evaluate((button) => { button.click(); button.click(); });
      await page.getByRole('heading', { name: 'Trening zapisany' }).waitFor();
      assert.equal(calls, 1);
      assert.equal(state.completions, 1);
    });
    await test('Conflict pauses automatic saves and preserves archived local results', {}, async ({ page, start, state }) => {
      await start();
      state.errorCode = 409;
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zapis wymaga sprawdzenia', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Sprawdz zapis' }).click();
      await page.getByRole('button', { name: 'Wczytaj zapis serwera' }).click();
      await page.getByRole('button', { name: 'Rozpocznij trening' }).waitFor();
      assert(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('training_workout_99_conflict_'))));
    });
    await test('Expired login preserves pending results', {}, async ({ page, start, state }) => {
      await start();
      state.errorCode = 401;
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Zaloguj sie ponownie', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('training_workout_99')).done[0].value), 10);
      assert(await page.getByRole('button', { name: 'Zrobione', exact: true }).isDisabled());
    });
    await test('Storage failure does not advance or send the result', {}, async ({ page, start, state }) => {
      await start();
      await page.waitForTimeout(850);
      const writes = state.writes.length;
      await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); }; });
      await page.getByRole('button', { name: 'Zrobione', exact: true }).click();
      await page.getByText('Brak lokalnego zapisu', { exact: true }).waitFor();
      assert.equal(state.writes.length, writes);
      assert.equal(state.index, 0);
    });
    await test('Real browser WebAudio accepts user activation', { realAudio: true }, async ({ page, start }) => {
      await start();
      await page.getByRole('button', { name: 'Ustawienia treningu', exact: true }).click();
      await page.getByRole('button', { name: 'Odsluchaj sygnal' }).click();
      await page.waitForTimeout(750);
      assert.equal(await page.getByRole('alert').count(), 0);
    });
    console.log(`${passed} frontend scenarios passed; screenshots: ${output}`);
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
