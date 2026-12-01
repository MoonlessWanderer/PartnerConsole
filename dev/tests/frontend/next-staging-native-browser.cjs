/* Native Chrome page zoom and installed PWA launch on an isolated test origin.
 * This uses a temporary browser profile and temporary test-only extension.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const web = process.env.PC_WEB;
const evidence = process.env.PC_EVIDENCE;
const roles = ['admin', 'partner'];

async function login(page, role) {
  await page.goto(`${web}${role === 'admin' ? '/gate/k3p8n2' : ''}`);
  const credentials = role === 'admin' ? 'PC_ADMIN' : 'PC_PARTNER';
  await page.getByLabel('نام کاربری').fill(process.env[`${credentials}_USER`]);
  await page.getByLabel('رمز عبور', { exact: true }).fill(process.env[`${credentials}_PASSWORD`]);
  await page.getByRole('button', { name: 'ورود', exact: true }).click();
  await page.waitForURL(`${web}/${role}`);
}

async function zoom(page, extension, factor) {
  return extension.evaluate(async ({ url, factor }) => {
    const tab = (await chrome.tabs.query({})).find(candidate => candidate.url === url);
    if (!tab) throw new Error('Test tab was not found');
    await chrome.tabs.setZoom(tab.id, factor);
    return chrome.tabs.getZoom(tab.id);
  }, { url: page.url(), factor });
}

async function checkZoom(page, extension, role) {
  const route = role === 'admin' ? '/admin/partners' : '/partner/subscriptions/new';
  await page.goto(`${web}${route}`);
  const main = page.getByRole('main');
  await main.waitFor();
  const prior = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio }));
  assert.ok(Math.abs(await zoom(page, extension, 2) - 2) < 0.001);
  await page.waitForFunction(({ width, dpr }) => innerWidth < width * 0.6 && devicePixelRatio > dpr * 1.9, prior);
  const after = await page.evaluate(async () => {
    await document.fonts.ready;
    return { width: innerWidth, dpr: devicePixelRatio, documentWidth: document.documentElement.scrollWidth,
      font: getComputedStyle(document.body).fontFamily, dir: document.documentElement.dir };
  });
  assert.ok(after.documentWidth <= after.width + 2, `page overflow at 200%: ${JSON.stringify(after)}`);
  assert.match(after.font, /Vazirmatn/i);
  assert.equal(after.dir, 'rtl');
  const control = role === 'admin' ? main.getByRole('link', { name: 'همکار جدید' }) : page.locator('#purchase-username');
  await control.focus();
  assert.equal(await control.evaluate(element => element === document.activeElement), true);
  await page.screenshot({ path: path.join(evidence, `native-zoom-200-${role}.png`), mask: [page.locator('input')] });
  await zoom(page, extension, 1);
  return { role, nativeZoom: 2, prior, after };
}

async function installAndLaunch(context, page, role) {
  await page.goto(`${web}/${role}`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const manifest = await page.locator('link[rel=manifest]').getAttribute('href');
  assert.ok(manifest);
  const manifestData = await fetch(new URL(manifest, web)).then(response => response.json());
  assert.equal(manifestData.display, 'standalone');
  const manifestId = new URL(manifestData.id, web).href;
  const session = await context.newCDPSession(page);
  await session.send('PWA.install', { manifestId, installUrlOrBundleUrl: page.url() });
  try {
    const application = context.waitForEvent('page', { timeout: 12000 });
    const [window, launched] = await Promise.all([application, session.send('PWA.launch', { manifestId })]);
    assert.ok(launched.targetId);
    await window.waitForLoadState();
    await window.waitForFunction(() => matchMedia('(display-mode: standalone)').matches);
    const destination = new URL(window.url());
    assert.equal(destination.origin, web);
    assert.equal(destination.pathname, manifestData.start_url);
    await window.screenshot({ path: path.join(evidence, `native-pwa-standalone-${role}.png`), mask: [window.locator('input')] });
    await window.close();
    return { role, installed: true, standalone: true, startUrl: destination.pathname };
  } finally {
    await session.send('PWA.uninstall', { manifestId });
    await session.detach();
  }
}

(async () => {
  assert.equal(new URL(web).hostname, '127.0.0.1');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'partnerconsole-chrome-'));
  const extensionDir = path.join(root, 'extension');
  await fs.mkdir(extensionDir);
  await fs.writeFile(path.join(extensionDir, 'manifest.json'), JSON.stringify({ manifest_version: 3,
    name: 'PartnerConsole isolated zoom fixture', version: '1.0', host_permissions: [`${new URL(web).protocol}//127.0.0.1/*`],
    background: { service_worker: 'worker.js' } }));
  await fs.writeFile(path.join(extensionDir, 'worker.js'), 'chrome.runtime.onInstalled.addListener(() => {});');
  await fs.writeFile(path.join(extensionDir, 'control.html'), '<title>PartnerConsole zoom control</title>');
  const options = { executablePath: process.env.CHROME, headless: !process.env.PC_CHROME_HEADED, viewport: null,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1440,1000', '--force-device-scale-factor=1',
      `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`] };
  const context = await chromium.launchPersistentContext(path.join(root, 'profile'), options);
  const results = { zoom: [], nativePwa: [] };
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 12000 });
    const extension = await context.newPage();
    await extension.goto(`chrome-extension://${new URL(worker.url()).host}/control.html`);
    const page = await context.newPage();
    for (const role of roles) {
      await page.evaluate(() => { if (location.protocol === 'http:') localStorage.clear(); });
      await login(page, role);
      results.zoom.push(await checkZoom(page, extension, role));
      try { results.nativePwa.push(await installAndLaunch(context, page, role)); }
      catch (error) { results.nativePwa.push({ role, installedStandaloneVerified: false, reason: error.message }); }
    }
    await fs.writeFile(path.join(evidence, 'native-browser-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    if (results.nativePwa.some(result => !result.standalone)) process.exitCode = 1;
  } finally {
    await context.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
