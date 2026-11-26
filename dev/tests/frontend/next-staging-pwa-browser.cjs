/* Browser regression for offline money operations and an actual waiting worker.
 * Use only an extracted, disposable runtime. The original worker is restored.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chooseOrderDays } = require('./calendar-fixture.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const web = process.env.PC_WEB;
const api = process.env.PC_API;
const evidence = process.env.PC_EVIDENCE;
const runtime = process.env.PC_SW_RUNTIME_ROOT;
const subscriptions = `${api}/api/partner/subscriptions`;

async function signIn(page) {
  await page.goto(web);
  await page.getByLabel('نام کاربری').fill(process.env.PC_PARTNER_USER);
  await page.getByLabel('رمز عبور', { exact: true }).fill(process.env.PC_PARTNER_PASSWORD);
  await page.getByRole('button', { name: 'ورود', exact: true }).click();
  await page.waitForURL(`${web}/partner`);
}

async function checkout() {
  const archiveInfo = JSON.parse(await fs.readFile(path.join(runtime, 'PACKAGE.json'), 'utf8'));
  assert.match(archiveInfo.commit, /^[0-9a-f]{40}$/);
  for (const origin of [web, api]) assert.equal(new URL(origin).hostname, '127.0.0.1');
  const workerPath = path.join(runtime, 'public', 'sw.js');
  const original = await fs.readFile(workerPath, 'utf8');
  async function updateWorker(page, stage) {
    const updated = original.replace(/const CACHE = "([^"]+)";/, `const CACHE = "$1-${stage}-fixture";`);
    assert.notEqual(updated, original);
    await fs.writeFile(workerPath, updated);
    const response = await fetch(`${web}/sw.js`, { cache: 'no-store' });
    assert.ok((await response.text()).includes(`${stage}-fixture`));
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state === 'installed');
    assert.ok((await page.evaluate(() => caches.keys())).some(key => key.endsWith(`-${stage}-fixture`)));
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, reducedMotion: 'reduce' });
    await context.addInitScript(() => {
      window.pcUnexpectedPermissionCalls = 0;
      const originalPermission = Notification.requestPermission.bind(Notification);
      Notification.requestPermission = (...args) => { window.pcUnexpectedPermissionCalls += 1; return originalPermission(...args); };
      if (typeof PushManager !== 'undefined') {
        const subscribe = PushManager.prototype.subscribe;
        PushManager.prototype.subscribe = function (...args) { window.pcUnexpectedPermissionCalls += 1; return subscribe.apply(this, args); };
      }
    });
    const page = await context.newPage();
    await signIn(page);
    const initialPermission = await page.evaluate(() => Notification.permission);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.goto(`${web}/partner/subscriptions/new`);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    const username = page.locator('#purchase-username');
    const amount = page.locator('#purchase-volume');
    const confirm = page.getByRole('button', { name: 'ثبت اشتراک', exact: true });
    await username.waitFor();
    await username.fill('staging_pwa_checkout');
    const initialUrl = page.url();
    let navigationCount = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigationCount += 1; });
    await updateWorker(page, 'draft');
    assert.equal(await username.inputValue(), 'staging_pwa_checkout');
    assert.equal(navigationCount, 0);
    assert.equal(await confirm.isEnabled(), false);
    await context.setOffline(true);
    await amount.fill('4.5');
    await chooseOrderDays(page, 31);
    await page.getByRole('region', { name: 'پیش‌فاکتور', exact: true }).getByText('اینترنت قطع است. این اقدام آفلاین ثبت نمی‌شود.', { exact: true }).waitFor();
    assert.equal(await confirm.isEnabled(), false);
    await context.setOffline(false);
    const quotePromise = page.waitForResponse(response =>
      response.url() === `${subscriptions}/quote` && response.request().method() === 'POST');
    await amount.fill('5.5');
    assert.equal((await quotePromise).status(), 200);
    await page.waitForFunction(() => [...document.querySelectorAll('button')]
      .some(button => button.textContent?.trim() === 'ثبت اشتراک' && !button.disabled));
    console.log('PASS W02: قطع واقعی شبکه پیش از quote، ثبت غیرفعال، دریافت quote فقط پس از بازگشت شبکه و تغییر ورودی');

    let commits = 0;
    let consent;
    await page.route(subscriptions, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      commits += 1;
      const token = route.request().postDataJSON().consent_token;
      if (commits === 1) {
        consent = token;
        const posted = await route.fetch();
        assert.equal(posted.status(), 200);
        return route.abort('connectionreset');
      }
      assert.equal(token, consent, 'same approval identity on explicit follow-up');
      return route.continue();
    });

    // Chrome installs two separately served worker versions. Both wait until
    // their predecessor's controlled tabs close.
    await updateWorker(page, 'quote');
    assert.equal(page.url(), initialUrl);
    assert.equal(navigationCount, 0);
    assert.equal(commits, 0);
    assert.equal(await username.inputValue(), 'staging_pwa_checkout');
    assert.equal(await amount.inputValue(), '5.5');
    assert.equal(await confirm.isEnabled(), true);
    await page.screenshot({ path: path.join(evidence, 'pwa-waiting-worker-financial-draft.png') });
    console.log('PASS W06: نسخهٔ جدید Service Worker هنگام پیش‌نویس و پس از quote نصب شد، waiting ماند و مسیر و ورودی و تأیید دست‌نخورده ماندند');

    const token = await page.evaluate(() => localStorage.getItem('pp_token'));
    const request = async endpoint => {
      const response = await fetch(`${api}/api/partner/${endpoint}`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const before = await request('me');
    await context.setOffline(true);
    await confirm.click();
    const retry = page.getByRole('button', { name: 'پیگیری همان عملیات', exact: true });
    await retry.waitFor();
    assert.equal(commits, 0);
    assert.equal((await request('me')).balance_toman, before.balance_toman);
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    assert.equal(commits, 0);
    console.log('PASS W02: قطع شبکه قبل از ثبت با پیش‌فاکتور معتبر، صفر POST و ماندهٔ ثابت پس از اتصال');
    await retry.click();
    await page.getByRole('region', { name: 'پیش‌فاکتور', exact: true })
      .getByText(/نتیجه درخواست مشخص نیست/).waitFor();
    assert.equal(commits, 1);
    assert.equal(navigationCount, 0);
    const afterDelivery = await request('me');
    assert.ok(afterDelivery.balance_toman < before.balance_toman);
    const list = (await request('subscriptions')).items.filter(row => row.username === 'staging_pwa_checkout');
    assert.equal(list.length, 1);
    await retry.click();
    await page.waitForURL(`${web}/partner/subscriptions/${list[0].id}`);
    assert.equal(commits, 2);
    assert.equal((await request('me')).balance_toman, afterDelivery.balance_toman);
    assert.equal((await request('subscriptions')).items.filter(row => row.username === 'staging_pwa_checkout').length, 1);
    console.log('PASS W03: پاسخ گم‌شده پس از ثبت واقعی، پیگیری صریح با همان رضایت، یک اشتراک و یک برداشت');

    const cached = await page.evaluate(async () => {
      const names = await caches.keys();
      const keys = await Promise.all(names.map(async name => (await (await caches.open(name)).keys()).map(key => new URL(key.url).pathname)));
      return keys.flat();
    });
    assert.ok(cached.includes('/offline.html'));
    assert.ok(cached.every(key => /^\/_next\/static\/|^\/fonts\/vazirmatn\/|^\/icons\/|^\/manifest(-admin)?\.webmanifest$|^\/offline\.html$/.test(key)));
    assert.equal(await page.evaluate(() => Notification.permission), initialPermission);
    assert.equal(await page.evaluate(() => window.pcUnexpectedPermissionCalls), 0);
    console.log('PASS W04/W07: cache محدود به دارایی‌های عمومی، بدون مجوز اعلان و عملیات مالی صف‌شده');
    await context.close();
  } finally {
    await browser.close();
    await fs.writeFile(workerPath, original);
  }
}

checkout().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
