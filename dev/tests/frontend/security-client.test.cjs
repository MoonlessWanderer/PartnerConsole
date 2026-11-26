const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function fixture(fetch, timers = { setTimeout, clearTimeout }) {
  const storage = new Map([["pp_token", "synthetic-token"], ["pp_role", "partner"], ["pp_username", "shop1"]]);
  const localStorage = { getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  const redirects = [];
  const states = ["synthetic-token", "shop1", "", false, false];
  let index = 0;
  const runtime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
  const modules = {};
  const context = { process: { env: {} }, window: { location: { search: "" } }, URLSearchParams, localStorage, fetch, AbortController, ...timers,
    sessionStorage: { getItem: () => "/gate/k3p8n2" }, exports: {}, require: (name) => modules[name] };
  function compile(file) {
    context.exports = {};
    const source = fs.readFileSync(path.join(__dirname, "../../..", file), "utf8");
    const js = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    vm.runInNewContext(`(function () {\n${js}\n})();`, context, { filename: file });
    return context.exports;
  }
  const api = compile("lib/api.ts");
  modules["@/lib/api"] = api;
  modules["react/jsx-runtime"] = runtime;
  modules["next/link"] = { default: "Link" };
  modules["next/navigation"] = { usePathname: () => "/partner", useRouter: () => ({ replace: (to) => redirects.push(to) }) };
  modules["react"] = { useEffect() {}, useId: () => `test-id-${index++}`, useRef(initial) {
    const slot = index++;
    return states[slot] ??= { current: initial };
  }, useState(initial) {
    const slot = index++;
    if (states[slot] === undefined) states[slot] = initial;
    return [states[slot], (value) => { states[slot] = typeof value === "function" ? value(states[slot]) : value; }];
  } };
  modules["@/components/ui"] = { Banner: "Banner", Button: "Button", Skeleton: "Skeleton" };
  modules["@/components/Preferences"] = { usePreferences: () => ({ collapsed: false, setCollapsed() {} }), PrivacyToggle: "PrivacyToggle", ThemeSelector: "ThemeSelector" };
  modules["@/components/Notifications"] = { NotificationCenter: "NotificationCenter" };
  modules["@/components/Icons"] = { BrandMark: "BrandMark", Icon: "Icon" };
  const { AppShell } = compile("components/Shell.tsx");
  function render() {
    index = 0;
    return AppShell({ role: "partner", items: [], loginPath: "/", children: "content" });
  }
  function nodes(tree, predicate) {
    if (!tree || typeof tree !== "object") return [];
    if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, predicate));
    return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
  }
  function logoutButton() {
    return nodes(render(), (node) => node.type === "Button" && Array.isArray(node.props.children) && node.props.children.some(child => ["خروج", "در حال خروج…"].includes(child)))[0];
  }
  function switchAccount() {
    api.saveSession("replacement-token", "partner", "shop2");
    // Reflect the render after the browser delivers the cross-tab storage event.
    states[0] = "replacement-token";
    states[1] = "shop2";
  }
  return { api, storage, redirects, render, logoutButton, nodes, states, context, compile, modules,
    switchAccount, resetRender: () => { index = 0; } };
}

test("logout waits for server revocation before clearing and redirecting", async () => {
  let resolve;
  let sent;
  const f = fixture((url, options) => {
    sent = { url, options };
    return new Promise((done) => { resolve = done; });
  });
  const pending = f.logoutButton().props.onClick();
  assert.equal(f.storage.get("pp_token"), "synthetic-token");
  assert.equal(f.redirects.length, 0);
  assert.equal(f.logoutButton().props.disabled, true);
  assert.equal(sent.options.method, "POST");
  assert.equal(sent.options.headers.Authorization, "Bearer synthetic-token");
  assert.ok(sent.url.endsWith("/api/partner/auth/logout"));
  resolve({ ok: true, status: 200 });
  await pending;
  assert.equal(f.storage.has("pp_token"), false);
  assert.deepEqual(f.redirects, ["/"]);
});

for (const failure of ["network", 429, 500]) {
  test(`logout retains session and allows retry after ${failure}`, async () => {
    let attempts = 0;
    const f = fixture(async () => {
      attempts += 1;
      if (attempts > 1) return { ok: true, status: 200 };
      if (failure === "network") throw Error("offline");
      return { ok: false, status: failure };
    });
    await f.logoutButton().props.onClick();
    assert.equal(f.storage.get("pp_token"), "synthetic-token");
    assert.equal(f.redirects.length, 0);
    assert.equal(f.logoutButton().props.disabled, false);
    assert.equal(f.nodes(f.render(), (node) => node.type === "Banner").length, 1);
    await f.logoutButton().props.onClick();
    assert.equal(f.storage.has("pp_token"), false);
  });
}

for (const status of [401, 403]) {
  test(`already-invalid session can exit after ${status}`, async () => {
    const f = fixture(async () => ({ ok: false, status }));
    await f.logoutButton().props.onClick();
    assert.equal(f.storage.has("pp_token"), false);
    assert.deepEqual(f.redirects, ["/"]);
  });
}

function assertReplacementSession(f) {
  assert.deepEqual([...f.storage], [["pp_token", "replacement-token"], ["pp_role", "partner"], ["pp_username", "shop2"]]);
  assert.deepEqual(f.redirects, []);
  assert.equal(f.logoutButton().props.disabled, false);
  assert.equal(f.nodes(f.render(), node => node.type === "Banner").length, 0);
}

test("a previous role tab cannot send the replacement role token", async () => {
  const f = fixture(async () => assert.fail("the old role tab must not make a request"));
  f.api.saveSession("new-admin-token", "admin", "new_admin");
  await assert.rejects(f.api.api("/partner/me"), error => error.status === 409);
  assert.equal(f.api.sessionToken(), "new-admin-token");
  assert.deepEqual(f.redirects, []);
});

test("a cross-tab role change prevents a 401 from clearing the installed token", async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  f.storage.set("pp_token", "new-admin-token");
  const oldRequest = f.api.api("/partner/me");
  f.storage.set("pp_role", "admin");
  resolve({ ok: false, status: 401, json: async () => ({ detail: "invalid" }) });
  await assert.rejects(oldRequest, error => error.status === 401);
  assert.equal(f.api.sessionToken(), "new-admin-token");
  assert.deepEqual(f.redirects, []);
});

for (const outcome of [200, 401, 403, 500, "network", "timeout"]) {
  test(`a delayed logout ${outcome} cannot affect the replacement account`, async () => {
    let resolve, reject, expire, signal;
    const timers = { setTimeout(callback) { expire = callback; return 1; }, clearTimeout() {} };
    const f = fixture((_url, options) => {
      assert.equal(options.headers.Authorization, "Bearer synthetic-token");
      signal = options.signal;
      return new Promise((done, fail) => { resolve = done; reject = fail; });
    }, timers);
    const pending = f.logoutButton().props.onClick();
    f.switchAccount();
    assertReplacementSession(f);
    if (outcome === "timeout") expire();
    else if (outcome === "network") reject(Error("synthetic network failure"));
    else resolve({ ok: outcome === 200, status: outcome });
    await pending;
    if (outcome === "timeout") {
      assert.equal(signal.aborted, true);
      resolve({ ok: true, status: 200 });
      await new Promise(resolveTurn => setImmediate(resolveTurn));
    }
    assertReplacementSession(f);
  });
}

test("finishing the previous logout leaves a replacement account's own logout pending", async () => {
  const requests = [];
  const f = fixture((_url, options) => new Promise(done => requests.push([options.headers.Authorization, done])));
  const before = f.logoutButton().props.onClick();
  f.switchAccount();
  const current = f.logoutButton().props.onClick();
  assert.deepEqual(requests.map(([authorization]) => authorization), ["Bearer synthetic-token", "Bearer replacement-token"]);
  requests[0][1]({ ok: true, status: 200 });
  await before;
  assert.equal(f.storage.get("pp_token"), "replacement-token");
  assert.equal(f.logoutButton().props.disabled, true);
  assert.deepEqual(f.redirects, []);
  requests[1][1]({ ok: true, status: 200 });
  await current;
  assert.equal(f.storage.has("pp_token"), false);
  assert.deepEqual(f.redirects, ["/"]);
});

for (const status of [200, 401]) {
  test(`a delayed ordinary API ${status} cannot affect the replacement account`, async () => {
    let resolve;
    const f = fixture(() => new Promise(done => { resolve = done; }));
    const pending = f.api.api("/partner/me");
    f.switchAccount();
    resolve({ ok: status === 200, status, json: async () => ({ username: "shop1" }) });
    await assert.rejects(pending, error => error.status === (status === 200 ? 409 : 401));
    assert.equal(f.context.window.location.href, undefined);
    assertReplacementSession(f);
  });
}

test("the previous account's financial review is rejected before submitting any request", async () => {
  let attempted = false;
  const f = fixture(async () => { attempted = true; throw Error("no request expected"); });
  f.switchAccount();
  await assert.rejects(f.api.api("/partner/subscriptions", {
    method: "POST", body: { consent_token: "old-review" }, reviewSession: "synthetic-token",
  }), error => error.status === 409);
  assert.equal(attempted, false);
  assertReplacementSession(f);
});

test("normal API unauthorized redirect behavior is preserved", async () => {
  const f = fixture(async () => ({ ok: false, status: 401, json: async () => ({ detail: "invalid" }) }));
  await assert.rejects(f.api.api("/partner/me"));
  assert.equal(f.storage.has("pp_token"), false);
  assert.equal(f.context.window.location.href, "/");
});

test("Next.js resolves the patched PostCSS dependency", () => {
  const nextFolder = path.dirname(require.resolve("next/package.json"));
  const resolved = require.resolve("postcss/package.json", { paths: [nextFolder] });
  const version = require(resolved).version.split(".").map(Number);
  assert.equal(version[0], 8);
  assert.ok(version[1] > 5 || (version[1] === 5 && version[2] >= 33));
});

test("an unreadable success response cannot confirm a mutation", async () => {
  const f = fixture(async () => ({ ok: true, status: 200, json: async () => { throw Error("raw payload"); } }));
  await assert.rejects(f.api.api("/partner/subscriptions/1/delete", { method: "POST" }),
    (error) => error.status === 502 && error.message.includes("وضعیت عملیات"));
});

test("an unstructured upstream failure never displays its raw message", async () => {
  const f = fixture(async () => ({ ok: false, status: 502, json: async () => ({ detail: "synthetic-technical-detail" }) }));
  await assert.rejects(f.api.api("/partner/me"),
    (error) => error.status === 502 && !error.message.includes("synthetic-technical-detail"));
});

test("a durable operation message from the API is preserved", async () => {
  const f = fixture(async () => ({
    ok: false, status: 503, json: async () => ({ code: "operation_status", detail: "عملیات شماره ۴۲ ذخیره شد" }),
  }));
  await assert.rejects(f.api.api("/partner/subscriptions", { method: "POST" }), /شماره ۴۲/);
});

test("deadline includes response body and makes logout retryable without clearing the token", async () => {
  const shortTimers = { setTimeout: (callback) => setTimeout(callback, 5), clearTimeout };
  let attempts = 0;
  let signal;
  const f = fixture(async (_url, options) => {
    signal = options.signal;
    attempts++;
    if (attempts === 1) return { ok: true, status: 200, json: () => new Promise(() => {}) };
    if (attempts === 2) return new Promise(() => {});
    return { ok: true, status: 200 };
  }, shortTimers);
  await assert.rejects(f.api.api("/partner/me"), /مهلت/);
  assert.equal(signal.aborted, true);
  await f.logoutButton().props.onClick();
  assert.equal(signal.aborted, true);
  assert.equal(f.logoutButton().props.disabled, false);
  assert.equal(f.storage.get("pp_token"), "synthetic-token");
  await f.logoutButton().props.onClick();
  assert.equal(f.storage.has("pp_token"), false);
});

function mountPartnerPage(f, pathname) {
  f.api.saveSession("synthetic-admin-token", "admin", "admin_fixture");
  const pendingEffects = [];
  f.modules["next/navigation"] = { usePathname: () => pathname, useParams: () => ({ id: pathname.split("/")[3] }),
    useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push() {} }) };
  f.modules["@/lib/format"] = { formatToman: String, formatDays: String, formatGb: String, faDigits: String, formatAmount: (_asset, value) => String(value) };
  f.modules["@/lib/management"] = f.compile("lib/management.ts");
  f.modules["@/lib/partner-context"] = f.compile("lib/partner-context.ts");
  f.modules["@/components/Design"] = Object.fromEntries(
    ["ActionLink", "Facts", "PageHead", "ResponsiveTable", "Wallet"].map(name => [name, name]));
  f.modules["@/components/Management"] = Object.fromEntries(
    ["ManagementLoading", "Money", "Pagination", "PartnerBadge", "PrivacyGate", "ProductBadge", "RelationEditor"].map(name => [name, name]));
  f.modules["@/components/Preferences"] = { FinancialValue: "FinancialValue", FluidTabs: "FluidTabs", usePreferences: () => ({ privacy: false }) };
  f.modules["@/components/PartnerSecurity"] = { PartnerSecurity: "PartnerSecurity" };
  f.modules["@/components/LedgerTable"] = { default: "LedgerPage" };
  Object.assign(f.modules["@/components/ui"], { Field: "Field", Badge: "Badge", NumericInput: "NumericInput" });
  f.modules["@/components/Modal"] = { Modal: "Modal" };
  f.modules["react"].useEffect = effect => pendingEffects.push(effect);
  const originalState = f.modules["react"].useState;
  // React resolves lazy state initializers exactly once.
  f.modules["react"].useState = initial => originalState(typeof initial === "function" ? initial() : initial);
  const PartnersPage = f.compile("app/admin/partners/page.tsx").default;
  const route = PartnersPage().props.children;
  let adjustment = null;
  return {
    render() {
      f.resetRender();
      return adjustment ? adjustment.type(adjustment.props) : route.type(route.props);
    },
    async load() {
      pendingEffects.splice(0).forEach(effect => effect());
      await new Promise(resolve => setImmediate(resolve));
    },
    mountAdjustment() {
      adjustment = this.render();
      assert.equal(typeof adjustment.type, "function");
      f.states.splice(0);
    },
  };
}

test("admin balance lookup reports a network failure in the page banner", async () => {
  let endpoint;
  const f = fixture(async (url) => { endpoint = url; throw Error("synthetic-raw-network-error"); });
  f.states.splice(0);
  const page = mountPartnerPage(f, "/admin/partners/1/wallet");
  page.render();
  await page.load();
  assert.ok(endpoint.endsWith("/api/admin/partners/1"));
  const [banner] = f.nodes(page.render(), (n) => n.type === "Banner");
  assert.match(banner.props.children, /ارتباط با سرور/);
  assert.doesNotMatch(banner.props.children, /synthetic-raw-network-error/);
});

test("wallet adjustment submits once and retains the partner identity from a partial API response", async () => {
  let requests = 0;
  let quoteRequests = 0;
  let finish;
  const f = fixture(async (url, options) => {
    if (url.endsWith("/adjust/quote")) {
      quoteRequests++;
      assert.deepEqual(JSON.parse(options.body), { asset: "toman", amount: "4", product_id: null });
      return { ok: true, json: async () => ({ partner_id: 7, asset: "toman", product_id: null, before: "10", amount: "4", after: "14", consent_token: "synthetic-consent" }) };
    }
    if (url.endsWith("/adjust")) {
      requests++;
      assert.deepEqual(JSON.parse(options.body), { asset: "toman", amount: "4", product_id: null, consent_token: "synthetic-consent" });
      return new Promise((resolve) => { finish = resolve; });
    }
    return { ok: true, json: async () => ({ id: 7, username: "shop7", balance_toman: 10, banned: true, credits: [] }) };
  });
  f.states.splice(0);
  const page = mountPartnerPage(f, "/admin/partners/7/wallet");
  page.render();
  await page.load();
  page.mountAdjustment();
  const [amount] = f.nodes(page.render(), (n) => n.type === "NumericInput" && n.props.required);
  amount.props.onChange({ target: { value: "4" } });
  const [form] = f.nodes(page.render(), (n) => n.type === "form");
  await form.props.onSubmit({ preventDefault() {} });
  assert.equal(quoteRequests, 1, "review must be based on a server quote");
  assert.equal(requests, 0, "opening the review must not change the wallet");
  const [confirm] = f.nodes(page.render(), (n) => n.type === "Button" && n.props.children === "تأیید و ثبت تعدیل");
  const first = confirm.props.onClick();
  await confirm.props.onClick();
  assert.equal(requests, 1);
  const [pending] = f.nodes(page.render(), (n) => n.type === "Button" && n.props.children === "در حال ثبت…");
  assert.equal(pending.props.disabled, true);
  finish({ ok: true, json: async () => ({ id: 7, balance_toman: 14, credits: [] }) });
  await first;
  const result = f.states.find(state => state && state.id === 7);
  assert.equal(result.username, "shop7");
  assert.equal(result.banned, true);
  assert.equal(result.balance_toman, 14);
});

test("changing an adjustment invalidates any previous quote and only the displayed destination can be confirmed", async () => {
  const quotes = [];
  const commits = [];
  const partner = { id: 7, username: "shop7", balance_toman: 10, credits: [
    { id: 1, name: "Product One", credit_gb: "5.125", credit_days: 10 },
    { id: 2, name: "Product Two", credit_gb: "2", credit_days: 20 },
  ] };
  const response = data => ({ ok: true, json: async () => data });
  const f = fixture(async (url, options) => {
    if (url.endsWith("/adjust/quote")) return new Promise(resolve => quotes.push({ resolve, body: JSON.parse(options.body) }));
    if (url.endsWith("/adjust")) {
      commits.push({ path: url.slice(url.indexOf("/api/")), body: JSON.parse(options.body) });
      return response(partner);
    }
    return response(partner);
  });
  f.states.splice(0);
  const page = mountPartnerPage(f, "/admin/partners/7/credits/adjust");
  page.render();
  await page.load();
  page.mountAdjustment();
  const find = (type, predicate = () => true) => f.nodes(page.render(), node => node.type === type && predicate(node.props))[0];
  const change = (control, value) => control.props.onChange({ target: { value } });
  const requestQuote = () => find("form").props.onSubmit({ preventDefault() {} });
  const answer = (index, fields = {}) => {
    const { body, resolve } = quotes[index];
    resolve(response({ ...body, partner_id: 7, before: "20", after: "23", consent_token: `consent-${index}`, ...fields }));
  };
  change(find("NumericInput"), "0.001");
  const first = requestQuote();
  change(find("select", props => props.required), "2");
  change(find("select", props => !props.required), "days");
  change(find("NumericInput"), "3");
  answer(0);
  await first;
  assert.equal(find("Modal"), undefined, "a late response for the old product must not open a review");

  const wrong = requestQuote();
  answer(1, { product_id: 1 });
  await wrong;
  assert.equal(find("Modal"), undefined, "a mismatched server destination must not be confirmable");

  const canceled = requestQuote();
  answer(2);
  await canceled;
  const staleConfirm = find("Button", props => props.children === "تأیید و ثبت تعدیل");
  find("Modal").props.onClose();
  await staleConfirm.props.onClick();
  assert.equal(commits.length, 0, "closing the review invalidates its confirmation immediately");

  const final = requestQuote();
  answer(3);
  await final;
  const modal = find("Modal");
  const [facts] = f.nodes(modal, node => node.type === "Facts");
  assert.equal(facts.props.rows.find(([label]) => label === "محصول")[1], "Product Two");
  assert.equal(facts.props.rows.find(([label]) => label === "نوع دارایی")[1], "اعتبار روز محصول");
  await find("Button", props => props.children === "تأیید و ثبت تعدیل").props.onClick();
  assert.equal(find("Modal")?.props.error, undefined);
  assert.deepEqual(commits, [{ path: "/api/admin/partners/7/adjust", body: {
    asset: "days", amount: "3", product_id: 2, consent_token: "consent-3",
  } }]);
});

test("financial volume keeps six decimal places and distinguishes byte-scale differences", () => {
  const f = fixture(async () => { throw Error("unexpected fetch"); });
  const { formatAmount, formatGb } = f.compile("lib/format.ts");
  for (const [input, expected] of [["0.001", "۰.۰۰۱"], ["0.000001", "۰.۰۰۰۰۰۱"],
    ["5.125", "۵.۱۲۵"], ["5.126", "۵.۱۲۶"], ["1.126", "۱.۱۲۶"],
    ["123456789012.345678", "۱۲۳۴۵۶۷۸۹۰۱۲.۳۴۵۶۷۸"], [1e-9, "۰.۰۰۰۰۰۰۰۰۱"]]) {
    assert.equal(formatGb(input), `${expected} گیگ`);
    assert.equal(formatAmount("gb", input), `+${expected} گیگ`);
  }
  assert.equal(formatAmount("gb", "-0.001000"), "-۰.۰۰۱ گیگ");
  assert.equal(formatGb(null), "—");
});

test("modal names its dialog and places the error inside the active dialog", () => {
  const f = fixture(async () => { throw Error("unexpected fetch"); });
  const { Modal } = f.compile("components/Modal.tsx");
  const dialog = Modal({ title: "تعدیل", error: "موجودی کافی نیست", onClose() {}, children: null });
  assert.equal(dialog.type, "dialog");
  const [title] = f.nodes(dialog, (n) => n.type === "h2");
  assert.equal(dialog.props["aria-labelledby"], title.props.id);
  const [error] = f.nodes(dialog, (n) => n.type === "Banner");
  assert.equal(error.props.children, "موجودی کافی نیست");
});
