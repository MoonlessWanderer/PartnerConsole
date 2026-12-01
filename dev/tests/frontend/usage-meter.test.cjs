const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadMeter() {
  const filename = path.join(__dirname, '../../../components/UsageMeter.tsx');
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const jsx = (type, props) => ({ type, props });
  const context = { exports: {}, require: () => ({ jsx, jsxs: jsx }) };
  vm.runInNewContext(js, context, { filename });
  return context.exports;
}

const { UsageMeter, nonnegativeGb } = loadMeter();

test('fixed-point usage at both boundaries is classified before formatting or binary rounding', () => {
  for (const [usedGb, capGb, expected] of [
    ['0', '100', 'normal'], ['79.9', '100', 'normal'], ['80', '100', 'warn'],
    ['94.9', '100', 'warn'], ['95', '100', 'danger'], ['100', '100', 'danger'],
    ['110', '100', 'danger'], ['0.08', '0.1', 'warn'], ['1.045', '1.1', 'danger'],
    ['1.044999', '1.1', 'warn'],
  ]) {
    assert.equal(UsageMeter({ usedGb, capGb }).props['data-level'], expected, `${usedGb} of ${capGb}`);
  }
});

test('the visual fill stops at 100 while accessible and visible values disclose over-cap usage', () => {
  const { props: { children: [caption, bar] } } = UsageMeter({ usedGb: '100.000001', capGb: '100' });
  assert.equal(bar.props.role, 'progressbar');
  assert.equal(bar.props['aria-valuemax'], 100);
  assert.equal(bar.props['aria-valuenow'], 100);
  assert.equal(bar.props.children.props.style.width, '100%');
  assert.match(bar.props['aria-valuetext'], /۱۰۰٫۰۰۰۰۰۱ گیگ.*بیشتر از سقف/);
  assert.match(caption.props.children[0].props.children, /بیشتر از سقف/);
});

test('zero remains known and invalid or unknown usage is never rendered as zero', () => {
  const zero = UsageMeter({ usedGb: '0', capGb: '100' });
  assert.equal(zero.props.children[1].props['aria-valuenow'], 0);
  for (const usedGb of [null, undefined, '', ' ', '-1', 'NaN']) {
    assert.equal(nonnegativeGb(usedGb), null);
    const meter = UsageMeter({ usedGb, capGb: '100' });
    assert.equal(meter.props['data-level'], undefined);
    assert.match(meter.props.children.props.children.join(''), /مقدار مصرف در دسترس نیست.*۱۰۰ گیگ/);
  }
  const capUnknown = UsageMeter({ usedGb: '2', capGb: null });
  assert.equal(capUnknown.props['data-level'], undefined);
  assert.match(capUnknown.props.children.props.children.join(''), /۲ گیگ مصرف شده.*نامشخص/);
});
