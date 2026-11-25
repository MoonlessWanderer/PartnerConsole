const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.join(__dirname, '../../..');

function worker() {
  const handlers = {};
  const puts = [];
  const requests = [];
  const cache = { addAll: async () => {}, match: async req => req === '/offline.html' ? 'offline page' : undefined, put: async req => puts.push(req.url) };
  let offline = false;
  let control = 'public, max-age=3600';
  const context = { URL, Response, self: { location: { origin: 'https://app.test' }, addEventListener: (name, fn) => { handlers[name] = fn; } },
    caches: { open: async () => cache, keys: async () => [], delete: async () => {} },
    fetch: async (request, options) => { requests.push({request, options}); if(offline) throw Error('offline'); return { ok:true, redirected:false, type:'basic', headers:{ get:key=>key==='Cache-Control'?control:'application/javascript' }, clone:()=>({}) }; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8'), context);
  function dispatch(url, opts = {}) {
    let result;
    handlers.fetch({ request:{url, mode:'cors', method:'GET', headers:new Headers(), ...opts}, respondWith(promise){result=promise;} });
    return result;
  }
  return { dispatch, puts, requests, setOffline: value=>offline=value, setControl: value=>control=value };
}

test('service worker only intercepts explicit public assets; API, RSC and authenticated non-navigation reads bypass the worker', async () => {
  const f = worker();
  for (const route of ['/api/partner/me', '/api/admin/reports', '/api/partner/notifications', '/api/partner/account/sessions', '/partner/ledger', '/admin/products?_rsc=abc']) assert.equal(f.dispatch('https://app.test' + route),undefined, route);
  assert.equal(f.dispatch('https://other.test/_next/static/a.js'), undefined);
  assert.equal(f.dispatch('https://app.test/api/partner/subscriptions',{method:'POST'}),undefined);
  assert.equal(f.dispatch('https://app.test/_next/static/a.js',{headers:new Headers({Authorization:'Bearer synthetic'})}),undefined);
  assert.deepEqual(f.puts,[]);
  await f.dispatch('https://app.test/_next/static/css/build.css');
  await f.dispatch('https://app.test/fonts/vazirmatn/vazirmatn-arabic-400.woff2');
  assert.deepEqual(f.puts,['https://app.test/_next/static/css/build.css','https://app.test/fonts/vazirmatn/vazirmatn-arabic-400.woff2']);
  f.setControl('private, no-store');
  await f.dispatch('https://app.test/_next/static/private.js');
  assert.equal(f.puts.length,2);
});

test('navigation is network-only and offline fallback carries no private response', async () => {
  const f = worker();
  await f.dispatch('https://app.test/partner/ledger',{mode:'navigate'});
  assert.equal(f.requests[0].options.cache, 'no-store');
  assert.equal(f.puts.length,0);
  f.setOffline(true);
  assert.equal(await f.dispatch('https://app.test/partner/ledger',{mode:'navigate'}),'offline page');
  assert.equal(f.puts.length,0);
});

function loadPreferences(privacy) {
  const src=fs.readFileSync(path.join(root,'components/Preferences.tsx'),'utf8');
  const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const runtime={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
  const modules={react:{createContext:()=>({}),useContext:()=>({privacy,setPrivacy(){}})},'react/jsx-runtime':runtime,'@/components/Icons':{Icon:'Icon'}};
  const ctx={exports:{},require:name=>modules[name]};vm.runInNewContext(js,ctx);return ctx.exports;
}
test('privacy removes the value from rendering and hides confirm controls behind explicit reveal', () => {
  const visible=loadPreferences(false), hidden=loadPreferences(true);
  const secret='۴۲۱،۰۰۰ تومان';
  assert.equal(visible.FinancialValue({children:secret}).props.children,secret);
  const masked=hidden.FinancialValue({children:secret});
  assert.equal(masked.props.children,'••••');assert.equal(masked.props['aria-label'],'مقدار مالی پنهان');assert.ok(!JSON.stringify(masked).includes(secret));
  assert.ok(!JSON.stringify(hidden.PrivacyGate({children:'CONFIRM'})).includes('CONFIRM'));
});
