const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

async function run() {
  const root = path.resolve(__dirname, '../..');
  let server;
  let baseURL = process.env.TRAINING_TEST_URL;
  if (!baseURL) {
    const { preview } = await import('vite');
    // Mocked API requests must never fall through to a running local backend.
    server = await preview({ root: path.join(root, 'frontend'), preview: { host: '127.0.0.1', port: 0, open: false, proxy: {} } });
    baseURL = `http://127.0.0.1:${server.httpServer.address().port}`;
  }
  try {
    const files = fs.readdirSync(path.join(root, 'tests')).filter((name) => /^frontend-.*\.cjs$/.test(name)).sort();
    for (const file of files) {
      console.log(`\n${file}`);
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(root, 'tests', file)], {
          cwd: root, stdio: 'inherit', env: { ...process.env, TRAINING_TEST_URL: baseURL },
        });
        child.on('error', reject);
        child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${file}: ${signal || code}`)));
      });
    }
  } finally {
    if (server) await new Promise((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
