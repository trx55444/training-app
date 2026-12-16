// Tests live outside frontend, so resolve their declared dependency explicitly.
const { chromium } = require('../frontend/node_modules/playwright');

function launchBrowser() {
  const options = { headless: true };
  if (process.env.TRAINING_BROWSER_PATH) options.executablePath = process.env.TRAINING_BROWSER_PATH;
  else if (process.env.TRAINING_BROWSER_CHANNEL !== 'chromium') options.channel = process.env.TRAINING_BROWSER_CHANNEL || 'chrome';
  return chromium.launch(options);
}

module.exports = { launchBrowser };
