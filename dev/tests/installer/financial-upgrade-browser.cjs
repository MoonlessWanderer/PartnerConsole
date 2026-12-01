"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const [executablePath, work] = process.argv.slice(2);
const origin = "http://127.0.0.1:3741";
const api = "http://127.0.0.1:8741";
const panel = "http://127.0.0.1:18788";
const password = crypto.randomBytes(24).toString("base64url");
const route = "/api/partner/subscriptions";
const purchasePage = "/partner/subscriptions/new";
const { chooseOrderDays } = require("../frontend/calendar-fixture.cjs");
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function request(base, endpoint, { body, token, method = body === undefined ? "GET" : "POST" } = {}) {
  return fetch(base + endpoint, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { "Content-Type": "application/json" }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
}

async function json(base, endpoint, options = {}) {
  const res = await request(base, endpoint, options);
  assert.equal(res.status, 200, `${endpoint} returned ${res.status}`);
  return res.json();
}

async function signIn(page, username) {
  await page.goto(origin);
  const form = page.locator("form");
  await page.waitForFunction(() => Object.keys(document.querySelector("form") || {}).some(key => key.startsWith("__react")));
  await form.locator("input").nth(0).fill(username);
  await form.locator("input").nth(1).fill(password);
  assert.equal((await post(page, "/api/partner/auth/login", () => button(form, "ورود").click())).status(), 200);
  await page.waitForURL(origin + "/partner");
  return page.evaluate(() => localStorage.getItem("pp_token"));
}

async function isolatedContext(browser) {
  const context = await browser.newContext();
  await context.route("**/*", requestRoute => [origin, api].includes(new URL(requestRoute.request().url()).origin)
    ? requestRoute.continue() : requestRoute.abort());
  return context;
}

async function reviewPurchase(page, username, productId) {
  await page.goto(origin + purchasePage);
  const product = page.getByLabel("محصول", { exact: true });
  await product.locator("option[value='" + productId + "']").waitFor({ state: "attached" });
  await product.selectOption(String(productId));
  await page.getByRole("textbox", { name: /^نام کاربری(?: \(a-z، عدد، _\))?$/u }).fill(username);
  await page.getByLabel("حجم (گیگ)", { exact: true }).fill("2");
  const legacyShortcut = button(page, /^\+?۳۱ روز$/u);
  return review(page, await legacyShortcut.isVisible()
    ? () => legacyShortcut.click()
    : () => chooseOrderDays(page, 31));
}

async function review(page, action) {
  const response = await post(page, route + "/quote", action);
  assert.equal(response.status(), 200);
  const quote = await response.json();
  const amount = page.getByText(/^مبلغ:/).or(
    page.locator("dt").filter({ hasText: /^برداشت از کیف پول$/ }).locator("xpath=../dd"),
  );
  await amount.waitFor();
  const shown = (await amount.innerText()).trim().replace(/^مبلغ:\s*/u, "").replace(/[,٬]/gu, "").replace(/\s+/gu, " ");
  const expected = new Intl.NumberFormat("fa-IR", { useGrouping: false }).format(quote.toman);
  assert.equal(shown, expected + " تومان", "visible amount differs from the quote");
  return quote;
}

async function post(page, endpoint, action) {
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === api + endpoint && res.request().method() === "POST"),
    action(),
  ]);
  return response;
}

async function verify() {
  const adminLogin = () => json(api, "/api/admin/auth/login", {
    body: { username: process.env.PC_FIXTURE_ADMIN, password: process.env.PC_FIXTURE_PASSWORD },
  });
  let { access_token: adminToken } = await adminLogin();
  const admin = (endpoint, body) => json(api, "/api/admin/" + endpoint, { token: adminToken, body });
  for (let attempt = 0; ; attempt++) {
    try { await json(panel, "/_lab/health"); break; }
    catch (error) { if (attempt === 40) throw error; await sleep(250); }
  }
  const fixturePanel = await admin("panels", {
    name: "Upgrade fixture", base_url: panel, secure_path: "labsecure", admin_email: "admin@panel.test", admin_password: "secret",
  });
  const { product } = await admin("products", {
    panel_id: fixturePanel.id, plan_id: 7, name: "Upgrade plan", email_domain: "upgrade.example.test",
    price_per_gb: 1000, price_per_day: 100,
  });
  const username = "fixture_upgrade_a";
  const account = await admin("partners", { username, password });
  await admin("partners/" + account.id + "/adjust", { asset: "toman", amount: 100000 });

  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const context = await isolatedContext(browser);
    let purchase = await context.newPage();
    const assets = new Set();
    const trackAssets = response => {
      if (response.ok() && response.url().startsWith(origin + "/_next/static/")) assets.add(response.request().resourceType());
    };
    purchase.on("response", trackAssets);
    let token = await signIn(purchase, username);
    const legacyPurchaseToken = token;
    const legacyAdminToken = adminToken;
    const mine = (endpoint) => json(api, "/api/partner/" + endpoint, { token });
    const snapshot = async () => {
      const counters = await json(panel, "/_lab/consent-writes");
      return {
        wallet: (await mine("me")).balance_toman,
        ledger: (await mine("ledger")).items.map(row => [row.id, row.amount, row.asset, row.reason, row.subscription_id]),
        subscriptions: (await mine("subscriptions")).items.map(row => [row.id, row.username]),
        operations: (await admin("operations?limit=100")).items.map(row => [row.id, row.status]),
        writes: counters.count,
        generates: counters.generate_count,
        panelUsers: (await json(panel, "/_lab/users")).total,
      };
    };
    const submit = () => post(purchase, route, () => button(purchase, "ثبت اشتراک").click());
    await reviewPurchase(purchase, "fixture_retained_one", product.id);
    const retained = await submit();
    assert.equal(retained.status(), 200);
    const sub = await retained.json();
    await purchase.waitForURL(origin + "/partner/subscriptions/" + sub.id);
    await json(panel, `/_lab/users/${sub.v2_user_id}/traffic`, { body: { u: 1073741824, d: 0 } });
    // Independent browser storage preserves both real old-version approvals;
    // rejecting one old session must not clear the other tab's credentials.
    const resetContext = await isolatedContext(browser);
    let reset = await resetContext.newPage();
    const legacyResetToken = await signIn(reset, username);
    await reset.goto(origin + "/partner/subscriptions/" + sub.id);
    const dialog = reset.getByRole("dialog");
    const resetRoute = route + `/${sub.id}/reset-traffic`;
    const submitReset = () => post(reset, resetRoute, () => button(dialog, "تأیید").click());
    const oldReset = await review(reset, () => button(reset, "ریست ترافیک").click());
    const oldPurchase = await reviewPurchase(purchase, "fixture_after_update", product.id);
    assert.ok(oldReset.consent_token && oldPurchase.consent_token);
    assert.equal(oldPurchase.toman, 5100);
    assert.equal(oldReset.toman, 1000);
    const beforeUpgrade = await snapshot();

    fs.writeFileSync(path.join(work, "ready"), "");
    for (let attempt = 0; !fs.existsSync(path.join(work, "updated")); attempt++) {
      assert.ok(attempt < 1200, "installer Update did not finish");
      await sleep(1000);
    }
    // The migration has no fabricated historical session rows. All previous-
    // version JWTs must require one fresh login, without affecting the ledger.
    for (const [role, legacyToken] of [["admin", legacyAdminToken], ["partner", legacyPurchaseToken], ["partner", legacyResetToken]]) {
      assert.equal((await request(api, `/api/${role}/me`, { token: legacyToken })).status, 401,
        "a previous-version browser session survived the durable-session transition");
    }
    ({ access_token: adminToken } = await adminLogin());
    assert.ok(adminToken, "installed administrator credentials did not survive Update");
    const freshContext = await isolatedContext(browser);
    const freshPurchase = await freshContext.newPage();
    freshPurchase.on("response", trackAssets);
    token = await signIn(freshPurchase, username);
    assert.ok(token && token !== legacyPurchaseToken, "fresh login did not issue a new session");
    assert.deepEqual(await snapshot(), beforeUpgrade, "upgrade changed the browser account's financial state");

    const oldApprovals = [];
    for (const submitOld of [submit, submitReset]) {
      const response = await submitOld();
      assert.equal(response.status(), 401);
      oldApprovals.push({ endpoint: new URL(response.url()).pathname, body: response.request().postDataJSON() });
      assert.deepEqual(await snapshot(), beforeUpgrade, "a rejected old tab changed financial state");
    }
    // Re-authentication alone must not reactivate a previous approval. The
    // same bodies are deliberately checked in this isolated regression only.
    for (const approval of oldApprovals) {
      const response = await request(api, approval.endpoint, { token, body: approval.body });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, "financial_consent");
      assert.deepEqual(await snapshot(), beforeUpgrade, "old approval changed state under the new session");
    }
    console.log("Legacy Chromium sessions and approvals rejected; fresh sign-in preserved all financial and upstream state.");

    // Only the intended rate changes, using the version returned by GET.
    const storedProduct = await admin("products/" + product.id);
    assert.ok(Number.isInteger(storedProduct.version) && storedProduct.version >= 1);
    await json(api, "/api/admin/products/" + product.id, {
      token: adminToken, method: "PATCH",
      body: { version: storedProduct.version, price_per_gb: 1100 },
    });
    const changedProduct = await admin("products/" + product.id);
    assert.equal(changedProduct.price_per_gb, 1100);
    assert.equal(changedProduct.price_per_day, storedProduct.price_per_day);
    assert.deepEqual(await snapshot(), beforeUpgrade, "the rate edit changed financial or upstream state");
    const before = await snapshot();

    assets.clear();
    purchase = freshPurchase;
    const newPurchase = await reviewPurchase(purchase, "fixture_after_update", product.id);
    assert.ok(newPurchase.consent_token);
    assert.equal(newPurchase.toman, 5300);
    const purchaseResponse = await submit();
    assert.equal(purchaseResponse.status(), 200);
    const created = await purchaseResponse.json();
    await purchase.waitForURL(origin + "/partner/subscriptions/" + created.id);
    const purchased = await snapshot();
    const oldEntries = new Set(before.ledger.map(([id]) => id));
    const added = purchased.ledger.filter(([id]) => !oldEntries.has(id));
    assert.deepEqual(added.map(([, amount, asset, reason, subId]) => [Number(amount), asset, reason, subId]),
                     [[-newPurchase.toman, "toman", "create", created.id]]);
    assert.equal(purchased.generates, before.generates + 1);
    assert.equal(purchased.panelUsers, before.panelUsers + 1);
    const { data: upstream } = await json(panel, "/_lab/users/" + created.v2_user_id);
    assert.equal(upstream.email, "fixture_after_update@upgrade.example.test");
    assert.equal(upstream.plan_id, 7);
    assert.equal(upstream.transfer_enable, 2 * 1073741824);
    assert.equal(upstream.expired_at, created.expired_at);
    console.log("Browser purchase after upgrade: pre-approved 5300 toman, one ledger withdrawal, one matching subscription.");
    assert.equal(before.wallet - purchased.wallet, newPurchase.toman);
    assert.equal(purchased.ledger.length, before.ledger.length + 1);
    assert.equal(purchased.subscriptions.length, before.subscriptions.length + 1);
    assert.ok(purchased.subscriptions.some(([id, name]) => id === created.id && name === "fixture_after_update"));
    assert.ok(assets.has("script") && assets.has("stylesheet"), "production JavaScript or CSS missing");

    reset = await freshContext.newPage();
    await reset.goto(origin + "/partner/subscriptions/" + sub.id);
    await reset.getByRole("tab", { name: "مدیریت", exact: true }).click();
    const newReset = await review(reset, () => button(reset, "ریست ترافیک").click());
    assert.ok(newReset.consent_token);
    assert.equal(newReset.toman, 1100);
    const newResetResponse = await post(reset, resetRoute, () => button(reset, "تأیید ریست ترافیک").click());
    assert.equal(newResetResponse.status(), 200);
    const settled = await snapshot();
    assert.equal(purchased.wallet - settled.wallet, newReset.toman);
    assert.equal(settled.ledger.length, purchased.ledger.length + 1);
    assert.equal(settled.writes, purchased.writes + 1);
    console.log("Fresh Chromium sessions loaded the new bundles and completed signed purchase and reset at the quoted amounts.");
    fs.writeFileSync(path.join(work, "complete"), "");
  } finally {
    await browser.close();
  }
}

verify().catch(error => {
  console.error(error.stack);
  process.exit(1);
});
