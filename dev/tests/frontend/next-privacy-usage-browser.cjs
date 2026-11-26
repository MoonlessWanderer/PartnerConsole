/* R2 and R5 against the isolated production-build runner and its real SQLite/V2lab fixture. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const env = process.env;
const web = env.PC_WEB;
const api = env.PC_API;
const lab = env.PC_LAB;
for (const origin of [web, api, lab]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname));
const out = path.join(env.PC_EVIDENCE, 'privacy-usage-browser');
const results = [];
const subscriptionId = env.PC_SUB_ID;

const { chooseOrderDays } = require('./calendar-fixture.cjs');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const reveal = 'نمایش آگاهانهٔ مبلغ و اعتبار برای تأیید';
const hide = 'پنهان‌کردن اطلاعات مالی';
const assetAmount = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 6 });
const percentage = new Intl.NumberFormat('fa-IR', { style: 'percent', maximumFractionDigits: 1 });
const amountLabel = 'مقدار مالی پنهان';

async function request(origin, endpoint, token, body) {
  const response = await fetch(origin + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, 200, endpoint);
  return response.json();
}

async function screenshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: path.join(out, name + '.png'),
    animations: 'disabled',
    maskColor: '#d6dfd9',
    mask: [page.locator('input, textarea, bdi').filter({ hasText: /https?:\/\/|token=/i }), page.locator('input[readonly], input[type=password], #subscription-link')],
  });
}

async function login(browser, role) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, locale: 'fa-IR' });
  page.setDefaultTimeout(15_000);
  await page.goto(web + (role === 'admin' ? '/gate/k3p8n2' : '/'));
  await page.getByLabel('نام کاربری', { exact: true }).fill(env[`PC_${role.toUpperCase()}_USER`]);
  await page.getByLabel('رمز عبور', { exact: true }).fill(env[`PC_${role.toUpperCase()}_PASSWORD`]);
  await button(page, 'ورود').click();
  await page.waitForURL(web + '/' + role);
  await page.locator('.pc-shell').waitFor();
  return page;
}

function factValue(page, label) {
  return page.locator('dt').filter({ hasText: label }).filter({ visible: true }).locator('..').locator('dd');
}

async function assertMasked(scope, count) {
  const masked = scope.locator('.pc-money-value');
  await masked.first().waitFor();
  assert.equal(await masked.count(), count);
  for (const value of await masked.all()) {
    assert.equal(await value.textContent(), '••••');
    assert.equal(await value.getAttribute('aria-label'), amountLabel);
    assert.equal(await value.getAttribute('title'), null);
    assert.doesNotMatch(await value.evaluate(element => element.outerHTML), /[0-9۰-۹]/);
  }
  assert.doesNotMatch(await scope.ariaSnapshot(), /[0-9۰-۹]/);
}

async function quoteResponse(page, action, ready) {
  const response = await page.waitForResponse(result => {
    const req = result.request();
    if (req.method() !== 'POST' || result.url() !== api + '/api/partner/subscriptions/quote') return false;
    const data = req.postDataJSON();
    return data.action === action && ready(data);
  });
  assert.equal(response.status(), 200);
  const quote = await response.json();
  assert.ok(quote.affordable && quote.consent_token);
  return quote;
}

async function checkPurchase(page, fullyCovered) {
  await page.goto(web + '/partner/subscriptions/new?product=' + env.PC_PRODUCT_ID);
  await page.locator('#purchase-product option').first().waitFor({ state: 'attached' });
  const waiting = quoteResponse(page, 'create', data => Number(data.traffic_cap_gb) === 2.5 && !!data.end_date);
  await page.locator('#purchase-username').fill('private_purchase');
  await page.locator('#purchase-volume').fill('۲٫۵');
  await chooseOrderDays(page, 31);
  const quote = await waiting;
  assert.equal(Number(quote.gb_paid), fullyCovered ? 0 : 2.5);
  assert.equal(quote.days_paid, fullyCovered ? 0 : 31);

  const breakdown = page.locator('dl[aria-label="تفکیک پرداخت از کیف پول"]');
  await breakdown.waitFor();
  assert.match(await breakdown.innerText(), fullyCovered ? /۰ گیگ/ : /۲٫۵ گیگ/);
  const confirm = button(page, 'ثبت اشتراک');
  assert.equal(await confirm.isEnabled(), true);
  await button(page, hide).click();
  await assertMasked(breakdown, 6);
  assert.equal(await confirm.isDisabled(), true);
  assert.match(await page.locator('#purchase-volume').inputValue(), /۲|2/);
  await screenshot(page, `partner-purchase-${fullyCovered ? 'zero' : 'nonzero'}-masked`);
  await button(page, reveal).click();
  assert.equal(await confirm.isEnabled(), true);
  results.push({ case: 'R2 purchase', walletGigabytes: quote.gb_paid, walletDays: quote.days_paid, masked: true, approvalGate: true });
  return quote;
}

async function checkIncrease(page, fullyCovered) {
  await page.goto(web + '/partner/subscriptions/' + subscriptionId);
  await page.getByRole('tab', { name: 'مدیریت', exact: true }).click();
  await page.getByRole('button', { name: /^افزایش سقف|^افزایش/ }).first().click();
  const waiting = quoteResponse(page, 'increase', data => Number(data.traffic_cap_gb) === 5.5 && !!data.end_date);
  await page.getByLabel('سقف جدید (گیگ)', { exact: true }).fill('۵٫۵');
  await chooseOrderDays(page, 31);
  const quote = await waiting;
  assert.equal(Number(quote.gb_paid), fullyCovered ? 0 : 1);
  assert.equal(quote.days_paid, fullyCovered ? 0 : 31);

  const wallet = factValue(page, /^سهم کیف پول$/);
  await wallet.waitFor();
  assert.match(await wallet.innerText(), fullyCovered ? /۰ گیگ و ۰ روز/ : /۱ گیگ و ۳۱ روز/);
  const confirm = button(page, 'تأیید افزایش');
  assert.equal(await confirm.isEnabled(), true);
  await button(page, hide).click();
  await assertMasked(wallet, 1);
  await assertMasked(factValue(page, /^سهم اعتبار$/), 1);
  assert.match(await factValue(page, /^حجم و مدت لازم$/).innerText(), /۱ گیگ و ۳۱ روز/);
  assert.equal(await confirm.isDisabled(), true);
  await screenshot(page, `partner-increase-${fullyCovered ? 'zero' : 'nonzero'}-masked`);
  await button(page, reveal).click();
  assert.equal(await confirm.isEnabled(), true);
  results.push({ case: 'R2 increase', walletGigabytes: quote.gb_paid, walletDays: quote.days_paid, masked: true, approvalGate: true });
}

async function grantCredits(adminToken) {
  const route = '/api/admin/partners/' + env.PC_PARTNER_ID + '/adjust';
  for (const entry of [{ asset: 'gb', amount: 4 }, { asset: 'days', amount: 40 }]) {
    const body = { ...entry, product_id: Number(env.PC_PRODUCT_ID) };
    const quote = await request(api, route + '/quote', adminToken, body);
    await request(api, route, adminToken, { ...body, consent_token: quote.consent_token });
  }
}

async function checkAdminPrivacy(page, token, coveredSubscription) {
  const list = await request(api, '/api/admin/operations?status=completed', token);
  const completed = list.items.find(item => item.subscription_id === Number(subscriptionId));
  assert.ok(completed);
  const endpoint = '/api/admin/operations/' + completed.id;
  const operation = await request(api, endpoint, token);

  await page.goto(web + '/admin/operations/' + completed.id);
  const credit = factValue(page, /^از اعتبار گیگ$/);
  await credit.waitFor();
  assert.match(await credit.innerText(), /۳ گیگ/);
  await button(page, hide).click();
  await assertMasked(credit, 1);
  await assertMasked(factValue(page, /^از اعتبار روز$/), 1);
  await assertMasked(factValue(page, /^هزینهٔ گرفته‌شده$/), 1);
  await screenshot(page, 'admin-operation-masked');
  results.push({ case: 'R2 admin operation', fixture: 'real completed operation', masked: true });

  const zeroCharge = list.items.find(item => item.subscription_id === coveredSubscription.id);
  assert.ok(zeroCharge);
  assert.equal(zeroCharge.charge_toman, 0);
  await page.goto(web + '/admin/operations/' + zeroCharge.id);
  const zeroAmount = factValue(page, /^هزینهٔ گرفته‌شده$/);
  await assertMasked(zeroAmount, 1);
  await button(page, 'نمایش اطلاعات مالی').click();
  assert.match(await zeroAmount.innerText(), /۰ تومان/);
  await button(page, hide).click();
  results.push({ case: 'R2 admin zero amount', fixture: 'real completed operation', masked: true });

  // Exercise the same read path with a synthetic attention state. Do not submit the simulated decision.
  await page.route(api + endpoint, route => route.fulfill({ json: {
    ...operation, status: 'attention', kind: 'decrease', retry_action: 'collect_shortfall',
    shortfall_gb: '1.75', shortfall_days: 7, gb_back: '1.25', days_back: 6, refund_state: 'credited',
    decision_blocks: {}, busy: false,
  } }));
  await page.goto(web + '/admin/operations/' + completed.id);
  await assertMasked(factValue(page, /^اعتبار افزوده‌شده$/), 1);
  await assertMasked(page.locator('.pc-banner').filter({ hasText: 'اختلاف مالی باقی‌مانده' }), 1);
  await button(page, 'بررسی و تصمیم').click();
  await page.getByLabel('تصمیم', { exact: true }).selectOption('close');
  const shortfall = page.getByRole('checkbox', { name: /اختلاف.*می‌پذیرم/ });
  assert.equal(await shortfall.isDisabled(), true);
  assert.doesNotMatch(await shortfall.ariaSnapshot(), /[0-9۰-۹]/);
  await page.getByLabel('تصمیم', { exact: true }).selectOption('retry');
  await page.getByLabel('توضیح تصمیم (الزامی)', { exact: true }).fill('بررسی رابط آزمایشی');
  await page.getByRole('checkbox', { name: /وضعیت پنل را بررسی کردم/ }).check();
  await button(page, 'ادامه').click();
  const confirm = button(page, 'تأیید و ثبت');
  await confirm.waitFor();
  assert.equal(await confirm.isDisabled(), true);
  const effect = factValue(page, /^کیف پول و اعتبار$/);
  await assertMasked(effect, 1);
  await screenshot(page, 'admin-recovery-confirm-masked');
  await button(page, reveal).click();
  assert.equal(await confirm.isEnabled(), true);
  assert.match(await effect.innerText(), /۱\.۷۵ گیگ و ۷ روز/);
  await page.unroute(api + endpoint);
  results.push({ case: 'R2 admin recovery', fixture: 'synthetic attention response', masked: true, approvalGate: true, mutationSubmitted: false });
}

async function visitUsage(page, role) {
  await page.goto(web + `/${role}/subscriptions/` + subscriptionId);
  if (role === 'partner') await page.getByRole('tab', { name: 'مصرف و لینک', exact: true }).click();
  const meter = page.locator('.pc-usage-meter');
  await meter.waitFor();
  return meter;
}

async function checkMeters(pages, token) {
  const sub = await request(api, '/api/partner/subscriptions/' + subscriptionId, token);
  const cap = Number(sub.traffic_cap_gb);
  const trafficEndpoint = '/_lab/users/' + sub.v2_user_id + '/traffic';
  for (const [percent, level] of [[0, 'normal'], [79.9, 'normal'], [80, 'warn'], [94.9, 'warn'], [95, 'danger'], [100, 'danger'], [112.5, 'danger']]) {
    const used = cap * percent / 100;
    await request(lab, trafficEndpoint, undefined, { u: Math.round(used * 2 ** 30), d: 0 });
    for (const [role, page] of Object.entries(pages)) {
      const meter = await visitUsage(page, role);
      assert.equal(await meter.getAttribute('data-level'), level);
      const bar = meter.getByRole('progressbar', { name: 'سهم حجم مصرف‌شده' });
      assert.equal(await bar.getAttribute('aria-valuemax'), '100');
      assert.ok(Math.abs(Number(await bar.getAttribute('aria-valuenow')) - Math.min(percent, 100)) < 0.00001);
      const accessibleValue = await bar.getAttribute('aria-valuetext');
      assert.ok(accessibleValue.includes(percentage.format(percent / 100)));
      assert.ok(accessibleValue.includes(`${assetAmount.format(used)} گیگ از ${assetAmount.format(cap)} گیگ`));
      if (percent > 100) assert.ok(accessibleValue.includes('بیشتر از سقف'));
      const fill = meter.locator('.pc-progress-fill');
      const color = await fill.evaluate(el => getComputedStyle(el).backgroundColor);
      const tokenName = { normal: '--pc-brand', warn: '--pc-warning', danger: '--pc-danger' }[level];
      assert.equal(color, await fill.evaluate((el, name) => {
        const sample = document.createElement('span');
        sample.style.color = 'var(' + name + ')';
        el.append(sample);
        const result = getComputedStyle(sample).color;
        sample.remove();
        return result;
      }, tokenName));
      if (percent === 95) {
        assert.equal(await fill.evaluate(el => getComputedStyle(el).animationName), 'pc-usage-fill-in');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await fill.evaluate(el => getComputedStyle(el).animationName), 'none');
        assert.equal(await fill.evaluate(el => getComputedStyle(el).transitionProperty), 'none');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }
      if (percent === 112.5) await screenshot(page, `${role}-usage-over-cap`);
      results.push({ case: 'R5 meter', role, percent, level, accessible: true, ...(percent === 95 ? { reducedMotion: true } : {}) });
    }
  }
  await request(lab, trafficEndpoint, undefined, { u: -1, d: 0 });
  for (const [role, page] of Object.entries(pages)) {
    const meter = await visitUsage(page, role);
    assert.match(await meter.innerText(), /مقدار مصرف در دسترس نیست/);
    assert.ok((await meter.innerText()).includes(`${assetAmount.format(cap)} گیگ`));
    assert.equal(await meter.getByRole('progressbar').count(), 0);
    results.push({ case: 'R5 meter', role, percent: null, fabricatedZero: false });
  }
  await request(lab, trafficEndpoint, undefined, { u: 0, d: 0 });
}

(async () => {
  await fs.mkdir(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: env.CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const partner = await login(browser, 'partner');
    const admin = await login(browser, 'admin');
    const adminToken = await admin.evaluate(() => localStorage.getItem('pp_token'));
    const partnerToken = await partner.evaluate(() => localStorage.getItem('pp_token'));
    assert.ok(partnerToken && adminToken);
    await checkPurchase(partner, false);
    await checkIncrease(partner, false);
    await grantCredits(adminToken);
    const coveredQuote = await checkPurchase(partner, true);
    await checkIncrease(partner, true);
    const coveredSubscription = await request(api, "/api/partner/subscriptions", partnerToken, {
      product_id: Number(env.PC_PRODUCT_ID), username: "private_purchase", traffic_cap_gb: "2.5",
      end_date: coveredQuote.end_jalali, consent_token: coveredQuote.consent_token,
    });
    await checkAdminPrivacy(admin, adminToken, coveredSubscription);
    await checkMeters({ admin, partner }, partnerToken);
  } finally {
    await browser.close();
    await fs.writeFile(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  }
  console.log(`R2/R5: ${results.length} successful browser checks`);
})().catch(error => { console.error(error.message); process.exitCode = 1; });
