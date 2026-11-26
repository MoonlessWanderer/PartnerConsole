"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const env = process.env;
const { chromium } = require(env.PLAYWRIGHT_MODULE);

function localOrigin(value) {
  const url = new URL(value);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Use the isolated browser runner");
  return url.origin;
}

const web = localOrigin(env.PC_WEB);
const api = localOrigin(env.PC_API);
const logoutUrl = `${api}/api/partner/auth/logout`;
const newPartner = "review_logout_replacement";
const newPassword = randomBytes(24).toString("base64url");
const draftName = "logout_race_draft";
const { chooseOrderDays } = require("./calendar-fixture.cjs");
const exact = (page, name) => page.getByRole("button", { name, exact: true });

async function request(endpoint, { token, body } = {}) {
  const response = await fetch(`${api}/api/${endpoint}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, endpoint);
  return response.json();
}

async function seedReplacement() {
  const { access_token: token } = await request("admin/auth/login", {
    body: { username: env.PC_ADMIN_USER, password: env.PC_ADMIN_PASSWORD },
  });
  const partner = await request("admin/partners", { token, body: { username: newPartner, password: newPassword } });
  const adjust = { asset: "toman", amount: 100000 };
  const { consent_token } = await request(`admin/partners/${partner.id}/adjust/quote`, { token, body: adjust });
  await request(`admin/partners/${partner.id}/adjust`, { token, body: { ...adjust, consent_token } });
}

async function signIn(page, username, password) {
  await page.goto(web);
  await page.getByLabel("نام کاربری", { exact: true }).fill(username);
  await page.getByLabel("رمز عبور", { exact: true }).fill(password);
  await exact(page, "ورود").click();
  await page.waitForURL(`${web}/partner`);
  await exact(page, "خروج").waitFor();
}

async function run() {
  await seedReplacement();
  const browser = await chromium.launch({ executablePath: env.CHROME, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  let release;
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
    const source = await context.newPage();
    const other = await context.newPage();
    await signIn(source, env.PC_PARTNER_USER, env.PC_PARTNER_PASSWORD);
    const oldToken = await source.evaluate(() => localStorage.getItem("pp_token"));
    assert(oldToken, "the first account must own a real session");
    await other.goto(`${web}/partner`);
    await exact(other, "خروج").waitFor();
    // Settle the initial profile, dashboard and notice reads in both tabs
    // before revoking their shared token on the server.
    await Promise.all([source, other].map(page => page.waitForLoadState("networkidle")));
    const releaseResponse = new Promise(resolve => { release = resolve; });
    let receive, failToReceive;
    const received = new Promise((resolve, reject) => { receive = resolve; failToReceive = reject; });
    await source.route(logoutUrl, async route => {
      if (route.request().method() !== "POST") return route.continue();
      const originalSession = route.request().headers().authorization === `Bearer ${oldToken}`;
      let response;
      try { response = await route.fetch({ timeout: 10000 }); }
      catch (error) { failToReceive(error); return; }
      receive({ status: response.status(), originalSession });
      await releaseResponse;
      await route.fulfill({ response });
    });
    const [initialLogout] = await Promise.all([received, exact(source, "خروج").click()]);
    assert.deepEqual(initialLogout, { status: 200, originalSession: true });
    await exact(source, "در حال خروج…").waitFor();
    console.log("پاسخ ۲۰۰ خروج نشست اول در مرورگر آزمایشی معوق نگه داشته شد.");

    // This is the normal second-tab logout/login flow. The server has revoked
    // the original session, but its response in the first tab is still held.
    const [secondLogout] = await Promise.all([
      other.waitForResponse(res => res.url() === logoutUrl && res.request().method() === "POST"),
      exact(other, "خروج").click(),
    ]);
    assert.equal(secondLogout.status(), 401);
    await other.waitForURL(`${web}/`);
    await signIn(other, newPartner, newPassword);
    const replacementToken = await other.evaluate(() => localStorage.getItem("pp_token"));
    assert(replacementToken && replacementToken !== oldToken, "the two accounts must have distinct sessions");
    await source.waitForURL(`${web}/partner`);
    const purchasePath = "/partner/subscriptions/new";
    await other.goto(`${web}${purchasePath}?product=${env.PC_PRODUCT_ID}`);
    await other.locator("#purchase-product option").first().waitFor({ state: "attached" });
    await other.locator("#purchase-username").fill(draftName);
    await other.locator("#purchase-volume").fill("2.5");
    const [preview] = await Promise.all([
      other.waitForResponse(response =>
        response.url() === `${api}/api/partner/subscriptions/quote` && response.request().method() === "POST"),
      chooseOrderDays(other, 31),
    ]);
    assert.equal(preview.status(), 200);
    const quote = await preview.json();
    assert.ok(quote.affordable && quote.consent_token);
    const submit = exact(other, "ثبت اشتراک");
    await submit.waitFor();
    assert(await submit.isEnabled());
    console.log("ورود حساب دوم و دریافت پیش‌فاکتور واقعی در تب دوم تأیید شد.");
    const wallet = await request("partner/me", { token: replacementToken });
    let commits = 0;
    other.on("request", http => {
      if (http.url() === `${api}/api/partner/subscriptions` && http.method() === "POST") commits += 1;
    });

    const delivered = source.waitForResponse(response => response.url() === logoutUrl && response.request().method() === "POST");
    release();
    const oldResponse = await delivered;
    assert.equal(oldResponse.status(), 200);
    console.log("پاسخ معوق ۲۰۰ به تب آغازکننده رسید.");
    // Give the original fetch completion and the cross-tab storage handler an
    // opportunity to run before inspecting the replacement account's page.
    await source.bringToFront();
    await source.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    await other.bringToFront();
    await other.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    for (const page of [source, other]) {
      const profile = await page.evaluate(() => ({ token: localStorage.getItem("pp_token"),
        role: localStorage.getItem("pp_role"), username: localStorage.getItem("pp_username") }));
      assert(profile.token === replacementToken, "the old logout cleared the new account's token");
      assert.equal(profile.role, "partner");
      assert.equal(profile.username, newPartner);
      assert.equal(await page.getByText(/خروج انجام نشد/u).count(), 0);
    }
    assert.equal(new URL(source.url()).pathname, "/partner");
    assert.equal(new URL(other.url()).pathname, purchasePath);
    assert.equal(await other.locator("#purchase-username").inputValue(), draftName);
    assert.equal(await other.locator("#purchase-volume").inputValue(), "2.5");
    assert(await submit.isEnabled());
    assert.equal(commits, 0);
    const current = await request("partner/me", { token: replacementToken });
    assert.equal(current.id, wallet.id);
    assert.equal(current.balance_toman, wallet.balance_toman);
    await other.screenshot({ path: path.join(env.PC_EVIDENCE, "r1-replacement-draft.png"), animations: "disabled" });
    console.log("PASS R1: پاسخ موفق خروج معوق در دو تب، حفظ نشست و پیش‌فاکتور حساب تازه، بدون برداشت یا هدایت ناخواسته");
  } finally {
    release?.();
    await browser.close();
  }
}

run().catch(error => {
  let message = String(error.message || error);
  for (const secret of [newPassword, env.PC_ADMIN_PASSWORD, env.PC_PARTNER_PASSWORD]) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  console.error(message);
  process.exitCode = 1;
});
