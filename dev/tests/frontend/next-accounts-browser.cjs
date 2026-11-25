/* Real browser acceptance for account/session UI. Requires the isolated test
 * installation configured by PC_*; never run on a production installation. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const env = process.env;
const required = ['PC_WEB', 'PC_ADMIN_USER', 'PC_ADMIN_PASSWORD', 'PC_PARTNER_USER',
  'PC_PARTNER_PASSWORD', 'PC_PARTNER_ID', 'PC_EVIDENCE', 'PLAYWRIGHT_MODULE', 'CHROME'];
for (const name of required) assert(env[name], `${name} is required`);
const web = env.PC_WEB.replace(/\/$/, '');
assert(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(web).hostname),
  'This browser test must run against an isolated loopback fixture');
const { chromium } = require(env.PLAYWRIGHT_MODULE);
fs.mkdirSync(env.PC_EVIDENCE, { recursive: true });

async function screen(page, filename) {
  await page.screenshot({ path: path.join(env.PC_EVIDENCE, filename), animations: 'disabled' });
}

async function signIn(page, role, username, password) {
  await page.goto(web + (role === 'admin' ? '/gate/k3p8n2' : '/'));
  await page.getByLabel('نام کاربری', { exact: true }).fill(username);
  await page.getByLabel('رمز عبور', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'ورود', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/' + role, { timeout: 45_000 });
}

async function selectSecurity(page) {
  await page.getByRole('tab', { name: 'امنیت و نشست‌ها', exact: true }).click();
  await page.getByRole('heading', { name: 'نشست‌ها', exact: true }).waitFor();
}

async function run() {
  const browser = await chromium.launch({ executablePath: env.CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    // The mobile login produces a real isolated session in the database before
    // the manager's page is inspected. No token is passed or written to evidence.
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 },
      isMobile: true, hasTouch: true, reducedMotion: 'reduce', colorScheme: 'dark' });
    const partner = await mobile.newPage();
    await signIn(partner, 'partner', env.PC_PARTNER_USER, env.PC_PARTNER_PASSWORD);
    await partner.goto(web + '/partner/account');
    await partner.getByRole('heading', { name: 'حساب و امنیت', exact: true }).waitFor();
    await partner.getByRole('tab', { name: 'ظاهر و حریم خصوصی' }).click();
    await partner.locator('#account-panel-appearance').getByLabel('انتخاب ظاهر برنامه').selectOption('dark');
    await partner.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await selectSecurity(partner);
    await partner.getByText('این دستگاه', { exact: true }).waitFor();
    assert(await partner.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
    assert(await partner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      'Account mobile content must not overflow the viewport');
    await screen(partner, 'account-partner-dark-mobile.png');
    console.log('PASS حساب همکار: موبایل تاریک، کاهش حرکت، نشست واقعی جاری');

    const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
    const admin = await desktop.newPage();
    await signIn(admin, 'admin', env.PC_ADMIN_USER, env.PC_ADMIN_PASSWORD);
    await admin.goto(web + '/admin/account');
    const profileTab = admin.getByRole('tab', { name: 'حساب', exact: true });
    const securityTab = admin.getByRole('tab', { name: 'امنیت و نشست‌ها', exact: true });
    await profileTab.waitFor();
    await profileTab.focus();
    await profileTab.press('ArrowLeft');
    assert.equal(await securityTab.getAttribute('aria-selected'), 'true');
    assert(await securityTab.evaluate(node => node === document.activeElement));
    await admin.getByText('این دستگاه', { exact: true }).waitFor();
    await screen(admin, 'account-admin-keyboard-desktop.png');

    const passwordButton = admin.getByRole('button', { name: 'تغییر رمز عبور', exact: true });
    await passwordButton.click();
    const change = admin.getByRole('dialog', { name: 'تغییر رمز عبور' });
    await change.waitFor();
    assert.equal(await change.getByLabel('رمز فعلی', { exact: true }).getAttribute('autocomplete'), 'current-password');
    assert.equal(await change.getByLabel('رمز جدید', { exact: true }).getAttribute('type'), 'password');
    assert.equal(await change.getByLabel('رمز جدید', { exact: true }).getAttribute('autocomplete'), 'new-password');
    await change.getByRole('button', { name: 'نمایش رمز جدید', exact: true }).click();
    assert.equal(await change.getByLabel('رمز جدید', { exact: true }).getAttribute('type'), 'text');
    await admin.keyboard.press('Escape');
    await change.waitFor({ state: 'hidden' });
    assert(await passwordButton.evaluate(node => node === document.activeElement));
    console.log('PASS حساب مدیر: حرکت با کیبورد، Escape و بازگشت فوکوس، فیلد رمز پوشیده');

    await admin.goto(web + `/admin/partners/${env.PC_PARTNER_ID}`);
    await selectSecurity(admin);
    await admin.getByRole('heading', { name: 'تاریخچهٔ ورود', exact: true }).waitFor();
    assert.equal(await admin.getByText('این دستگاه', { exact: true }).count(), 0);
    await admin.getByRole('button', { name: 'بازنشانی رمز', exact: true }).waitFor();
    await screen(admin, 'account-managed-partner-desktop.png');
    console.log('PASS امنیت همکار از دید مدیر: نشست‌ها و تاریخچه، بدون برچسب «این دستگاه»');

    // Revoke only the real current session for this mobile browser, preserving
    // the manager and every other session used by the acceptance runner.
    const currentRow = partner.locator('li').filter({ hasText: 'این دستگاه' });
    assert.equal(await currentRow.count(), 1);
    await currentRow.getByRole('button', { name: 'ابطال نشست', exact: true }).click();
    const confirmation = partner.getByRole('dialog', { name: 'تأیید ابطال نشست' });
    await confirmation.waitFor();
    await confirmation.getByText('نشست فعلی شما باطل می‌شود و باید دوباره وارد شوید.', { exact: true }).waitFor();
    await confirmation.getByRole('button', { name: 'ابطال نشست', exact: true }).click();
    await partner.waitForURL(url => url.pathname === '/');
    await partner.getByRole('heading', { name: 'ورود همکار', exact: true }).waitFor();
    await partner.getByText('نشست فعلی با موفقیت باطل شد. دوباره وارد شوید.', { exact: true }).waitFor();
    assert(await partner.evaluate(() => localStorage.getItem('pp_token') === null));
    await screen(partner, 'account-session-revoked-mobile.png');
    console.log('PASS ابطال واقعی نشست جاری: ورود مجدد و پیام قطعی، بدون ابطال سایر نشست‌ها');
    await Promise.all([desktop.close(), mobile.close()]);
  } finally { await browser.close(); }
}

run().catch(error => {
  // Driver failures must not accidentally include fixture credentials in logs.
  let message = String(error.message || error);
  for (const secret of [env.PC_ADMIN_PASSWORD, env.PC_PARTNER_PASSWORD]) {
    if (secret) message = message.split(secret).join('[redacted]');
  }
  console.error('Account browser acceptance failed:', message);
  process.exitCode = 1;
});
