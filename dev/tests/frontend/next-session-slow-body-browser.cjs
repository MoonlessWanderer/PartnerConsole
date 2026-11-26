"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { createServer } = require("node:http");
const env = process.env;
const { chromium } = require(env.PLAYWRIGHT_MODULE);

function isolatedOrigin(value) {
  const url = new URL(value);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Use the isolated browser runner");
  return url.origin;
}

const web = isolatedOrigin(env.PC_WEB);
const api = isolatedOrigin(env.PC_API);
const suffix = randomBytes(4).toString("hex");
const username = `review_stream_${suffix}`;
const password = randomBytes(24).toString("base64url");
const summaryUrl = `${api}/api/partner/home-summary`;
const { chooseOrderDays } = require("./calendar-fixture.cjs");
const exact = (page, name) => page.getByRole("button", { name, exact: true });

async function apiRequest(endpoint, body, token) {
  const response = await fetch(`${api}/api/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, endpoint);
  return response.json();
}

async function signIn(page, user, secret) {
  await page.goto(web);
  await page.getByLabel("نام کاربری", { exact: true }).fill(user);
  await page.getByLabel("رمز عبور", { exact: true }).fill(secret);
  await exact(page, "ورود").click();
  await page.waitForURL(`${web}/partner`);
  await exact(page, "خروج").waitFor();
}

async function run() {
  const { access_token: admin } = await apiRequest("admin/auth/login", {
    username: env.PC_ADMIN_USER, password: env.PC_ADMIN_PASSWORD,
  });
  const account = await apiRequest("admin/partners", { username, password }, admin);
  const adjust = { asset: "toman", amount: 100000 };
  const adjustment = await apiRequest(`admin/partners/${account.id}/adjust/quote`, adjust, admin);
  await apiRequest(`admin/partners/${account.id}/adjust`, { ...adjust, consent_token: adjustment.consent_token }, admin);

  let finishBody;
  let responseError;
  const server = createServer(async (request, response) => {
    const headers = {
      "Access-Control-Allow-Origin": web,
      "Access-Control-Allow-Headers": "Authorization",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Expose-Headers": "X-PC-Test-Stream",
      "Cache-Control": "no-store",
    };
    if (request.method === "OPTIONS") { response.writeHead(204, headers).end(); return; }
    try {
      const original = await fetch(summaryUrl, {
        headers: { Authorization: request.headers.authorization || "" },
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(original.status, 200, "the streamed response must be genuine data for the first account");
      const data = await original.text();
      assert(data.length > 20);
      response.writeHead(200, { ...headers, "Content-Type": "application/json", "X-PC-Test-Stream": "delayed" });
      response.write(data.slice(0, 20));
      finishBody = () => { if (!response.writableEnded) response.end(data.slice(20)); };
    } catch (error) {
      responseError = error;
      response.writeHead(502, headers).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const streamUrl = `http://127.0.0.1:${server.address().port}/api/partner/home-summary`;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: env.CHROME, headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
    // Observe the app's real response.json() without replacing its result.
    await context.addInitScript(() => {
      const json = Response.prototype.json;
      Response.prototype.json = function (...args) {
        const result = json.apply(this, args);
        if (this.headers.get("X-PC-Test-Stream") !== "delayed") return result;
        window.__pcStreamRead = "pending";
        return result.then(value => {
          window.__pcStreamRead = "complete";
          return value;
        }, reason => {
          window.__pcStreamRead = "failed";
          throw reason;
        });
      };
    });
    const source = await context.newPage();
    const other = await context.newPage();
    await signIn(source, env.PC_PARTNER_USER, env.PC_PARTNER_PASSWORD);
    await other.goto(`${web}/partner`);
    await exact(other, "خروج").waitFor();
    await Promise.all([source, other].map(page => page.waitForLoadState("networkidle")));
    await source.route(summaryUrl, route => route.continue({ url: streamUrl }), { times: 1 });
    await source.reload();
    await source.waitForFunction(() => window.__pcStreamRead === "pending", null, { polling: 50 });
    assert.ifError(responseError);
    assert.equal(typeof finishBody, "function");
    console.log("مرورگر پاسخ HTTP ۲۰۰ حساب اول را گرفت و خواندن بدنهٔ ناقص JSON آغاز شد.");

    await exact(other, "خروج").click();
    await other.waitForURL(`${web}/`);
    await signIn(other, username, password);
    await source.waitForURL(`${web}/partner`);
    await source.getByRole("heading", { name: `سلام، ${username}` }).waitFor();
    assert.equal(await source.evaluate(() => window.__pcStreamRead), "pending");

    await other.goto(`${web}/partner/subscriptions/new?product=${env.PC_PRODUCT_ID}`);
    await other.locator("#purchase-product option").first().waitFor({ state: "attached" });
    await other.locator("#purchase-username").fill("slow_body_draft");
    await other.locator("#purchase-volume").fill("2.5");
    const [quoteResponse] = await Promise.all([
      other.waitForResponse(response => response.url() === `${api}/api/partner/subscriptions/quote`
        && response.request().method() === "POST"),
      chooseOrderDays(other, 31),
    ]);
    assert.equal(quoteResponse.status(), 200);
    const quote = await quoteResponse.json();
    assert.ok(quote.affordable && quote.consent_token);
    const approve = exact(other, "ثبت اشتراک");
    await approve.waitFor();
    assert(await approve.isEnabled());

    finishBody();
    await source.waitForFunction(() => window.__pcStreamRead === "complete", null, { polling: 50 });
    assert(await source.getByRole("heading", { name: `سلام، ${username}` }).isVisible());
    assert.equal(await source.getByText("همکار آزمایشی", { exact: true }).count(), 0);
    assert.equal(await other.locator("#purchase-username").inputValue(), "slow_body_draft");
    assert.equal(await other.locator("#purchase-volume").inputValue(), "2.5");
    assert(await approve.isEnabled());
    for (const page of [source, other]) {
      assert.equal(await page.evaluate(() => localStorage.getItem("pp_username")), username);
    }
    console.log("PASS A14: پایان بدنهٔ دیررس حساب اول، دادهٔ حساب دوم یا پیش‌فاکتور فعال را تغییر نداد.");

    await source.waitForFunction(async () => (await caches.keys()).some(key => key.startsWith("pc-public-")), null, { polling: 50 });
    const cached = await source.evaluate(async () => {
      const names = await caches.keys();
      const entries = await Promise.all(names.map(async name => (await (await caches.open(name)).keys()).map(item => item.url)));
      return entries.flat();
    });
    assert(cached.some(value => new URL(value).pathname === "/offline.html"), "the public worker cache must be populated");
    assert(cached.every(value => {
      const url = new URL(value);
      return url.origin === web && !/^(?:\/api|\/admin|\/partner|\/gate)(?:\/|$)/u.test(url.pathname);
    }), "Cache Storage contains an authenticated endpoint or document");
    console.log("PASS W05: کش عمومی فعال بود و هیچ URL احراز هویت، API یا HTML حساب در Cache Storage وجود نداشت.");
  } finally {
    finishBody?.();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await browser?.close();
  }
}

run().catch(error => {
  let message = String(error.message || error);
  for (const secret of [password, env.PC_ADMIN_PASSWORD, env.PC_PARTNER_PASSWORD]) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  console.error(message);
  process.exitCode = 1;
});
