const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

function loadExports(file, dependencies = {}, globals = {}) {
  const filename = resolve(__dirname, "../../..", file);
  const source = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const context = { ...globals, exports: {}, require: name => dependencies[name] ?? {} };
  vm.runInNewContext(source, context, { filename });
  return context.exports;
}

test("calendar toggles, Escape and selection restore the initiating control", () => {
  let open = null;
  let focused = null;
  const triggerRef = { current: null };
  const react = {
    useId: () => "test-calendar",
    useState: () => [open, next => { open = next; }],
    useRef: () => triggerRef,
  };
  const { useCalendarDisclosure } = loadExports("components/JalaliDateField.tsx", { react });
  const start = { focus() { focused = "start"; } };
  const end = { focus() { focused = "end"; } };
  const escape = {
    key: "Escape",
    handled: 0,
    preventDefault() { this.handled++; },
    stopPropagation() { this.handled++; },
  };

  let calendar = useCalendarDisclosure();
  const startTrigger = calendar.triggerProps("start");
  assert.equal(startTrigger["aria-controls"], "test-calendar");
  assert.equal(startTrigger["aria-expanded"], false);
  startTrigger.onClick({ currentTarget: start });

  calendar = useCalendarDisclosure();
  assert.equal(calendar.open, "start");
  assert.equal(calendar.triggerProps("start")["aria-expanded"], true);
  calendar.triggerProps("end").onClick({ currentTarget: end });

  calendar = useCalendarDisclosure();
  assert.equal(calendar.open, "end");
  calendar.triggerProps("start").onKeyDown(escape);
  assert.equal(open, "end");
  assert.equal(escape.handled, 0);
  calendar.triggerProps("end").onKeyDown(escape);
  assert.equal(open, null);
  assert.equal(escape.handled, 2);
  assert.equal(focused, "end");

  calendar = useCalendarDisclosure();
  calendar.triggerProps("start").onClick({ currentTarget: start });
  calendar = useCalendarDisclosure();
  calendar.close();
  assert.equal(open, null);
  assert.equal(focused, "start");
});

test("administrator presets keep exact values at volume and day boundaries", () => {
  const { presetIssue } = loadExports("lib/management.ts");
  const product = {
    min_order_gb: "5.123456",
    max_order_gb: "5.123457",
    min_order_days: 7,
    max_order_days: 20,
  };
  const preset = { traffic_cap_gb: "5.123456", days: 20 };

  assert.equal(presetIssue(product, preset), null);
  assert.equal(presetIssue(product, { ...preset, traffic_cap_gb: "5.123457", days: 7 }), null);
  assert.match(presetIssue(product, { ...preset, days: 31 }), /مدت الگو از حداکثر/);
  assert.match(presetIssue(product, { ...preset, days: 6 }), /مدت الگو از حداقل/);
  assert.match(presetIssue(product, { ...preset, traffic_cap_gb: "5.123455" }), /حجم الگو از حداقل/);
  assert.match(presetIssue(product, { ...preset, traffic_cap_gb: "5.123458" }), /حجم الگو از حداکثر/);
});

test("calendar dates advance at midnight in Tehran", () => {
  let instant = "2026-11-26T20:29:59Z";
  class FixedDate extends Date {
    constructor(...values) {
      super(...(values.length ? values : [instant]));
    }
  }
  const { todayJalali, addJalaliDays } = loadExports("lib/jalali.ts", {}, { Date: FixedDate });
  const before = todayJalali();
  instant = "2026-11-26T20:30:00Z";
  assert.equal(todayJalali(), addJalaliDays(before, 1));
});
