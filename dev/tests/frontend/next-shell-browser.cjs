/* Isolated real-app browser acceptance; requires seeded development services and fixture credentials. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
const web = String(process.env.PC_WEB || '').replace(/\/$/, '');
const out = path.join(process.env.PC_EVIDENCE || '.', 'shell-browser');
const results = [];
assert.ok(web && ['localhost','127.0.0.1','[::1]'].includes(new URL(web).hostname), 'Only an isolated local development service is allowed');
const fixture = {
  partner: { user: process.env.PC_PARTNER_USER, password: process.env.PC_PARTNER_PASSWORD, login: '/', route: '/partner' },
  admin: { user: process.env.PC_ADMIN_USER, password: process.env.PC_ADMIN_PASSWORD, login: process.env.PC_ADMIN_ENTRY || '/gate/k3p8n2', route: '/admin' },
};
async function run(name, action) {
  try { await action(); results.push({name, result:'موفق'}); console.log('PASS',name); return true; }
  catch (error) { results.push({name,result:'ناموفق',detail:String(error.message).slice(0,900)}); console.error('FAIL',name,error.message); return false; }
}
async function snap(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path:path.join(out,name+'.png'), animations:'disabled'});
}
async function login(page, role) {
  const f=fixture[role]; assert.ok(f.user && f.password,'Fixture credentials required');
  await page.goto(web+f.login,{waitUntil:'domcontentloaded'});
  await page.locator('.pc-login-form').waitFor(); await snap(page,role+'-login-1440');
  await page.getByLabel('نام کاربری',{exact:true}).fill(f.user);
  await page.getByLabel('رمز عبور',{exact:true}).fill(f.password);
  await page.getByRole('button',{name:'ورود',exact:true}).click();
  await page.waitForURL(url => url.pathname===f.route);
  await page.locator('.pc-shell').waitFor();
}
async function assertTheme(page, value) { await page.waitForFunction(value => document.documentElement.dataset.theme===value,value); }
async function assertNoOverflow(page) {
  const size = await page.evaluate(()=>({ actual:document.documentElement.scrollWidth, viewport:innerWidth }));
  assert.ok(size.actual<=size.viewport+1,`Horizontal page overflow ${size.actual} > ${size.viewport}`);
}
(async()=>{
  await fs.mkdir(out,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
  try {
    const pctx=await browser.newContext({viewport:{width:1440,height:1050},colorScheme:'light',reducedMotion:'no-preference',serviceWorkers:'allow'});
    const p=await pctx.newPage(); p.setDefaultTimeout(45000); p.setDefaultNavigationTimeout(45000);
    await p.addInitScript(()=>{window.__walletGlows=0;const o=new MutationObserver(records=>{for(const r of records) if(r.type==='attributes'&&r.target.classList?.contains('pc-wallet-glow'))window.__walletGlows++;});o.observe(document,{subtree:true,attributes:true,attributeFilter:['class']});});
    const partnerReady=await run('ورود و پوستهٔ واقعی همکار',async()=>{await login(p,'partner');await p.locator('.pc-wallet').first().waitFor(); await snap(p,'partner-light-1440');});
    if(partnerReady){
      await run('جمع شدن و پایداری سایدبار',async()=>{
        const collapse=p.getByRole('button',{name:'جمع کردن سایدبار',exact:true}); await collapse.click();
        await p.waitForFunction(()=>document.querySelector('.pc-shell')?.getAttribute('data-collapsed')==='true');
        await p.waitForFunction(()=>Math.round(document.querySelector('.pc-side').getBoundingClientRect().width)===72);
        await p.reload({waitUntil:'domcontentloaded'});await p.locator('.pc-shell[data-collapsed="true"]').waitFor();
        await p.getByRole('button',{name:'باز کردن سایدبار',exact:true}).click();await p.locator('.pc-shell[data-collapsed="false"]').waitFor();
        await p.waitForFunction(()=>Math.round(document.querySelector('.pc-side').getBoundingClientRect().width)===240);
      });
      await run('حالت تیره، سیستم و پایداری انتخاب',async()=>{
        const select=p.locator('.pc-top select[aria-label="انتخاب ظاهر برنامه"]');await select.selectOption('dark');await assertTheme(p,'dark');await snap(p,'partner-dark-1440');
        await p.reload({waitUntil:'domcontentloaded'});await assertTheme(p,'dark');await p.locator('.pc-wallet').waitFor();
        await select.selectOption('system');await p.emulateMedia({colorScheme:'light'});await assertTheme(p,'light');
        await p.emulateMedia({colorScheme:'dark'});await assertTheme(p,'dark');
        await select.selectOption('light');await assertTheme(p,'light');
      });
      await run('پوشاندن واقعی مبلغ کیف پول و حفظ ترجیح پس از refresh',async()=>{
        const wallet=p.locator('.pc-wallet').first(); const displayed=await wallet.locator('.pc-money-value').innerText();assert.ok(!displayed.includes('••••'));
        await p.getByRole('button',{name:'پنهان‌کردن اطلاعات مالی',exact:true}).click();
        assert.equal(await wallet.locator('.pc-money-value').innerText(),'••••');
        assert.equal(await wallet.getByLabel('مقدار مالی پنهان').count(),1);
        assert.ok(!(await wallet.innerText()).includes(displayed));
        await snap(p,'partner-privacy-1440');
        await p.reload({waitUntil:'domcontentloaded'});await wallet.locator('.pc-money-value').waitFor();
        await p.waitForFunction(()=>document.querySelector('.pc-wallet .pc-money-value')?.textContent==='••••');
        await p.getByRole('button',{name:'نمایش اطلاعات مالی',exact:true}).click();assert.ok(!(await wallet.locator('.pc-money-value').innerText()).includes('••••'));
      });
      await run('اثر حساب‌محور کیف پول از اثر انگشت، بدون ذخیرهٔ مبلغ خام یا تکرار refresh',async()=>{
        const stored=await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('pc.wallet-effect.')).map(k=>({key:k,value:localStorage.getItem(k)})));
        assert.equal(stored.length,1);assert.match(stored[0].value,/^[A-Za-z0-9_-]{20,}$/);assert.ok(!/^\d+$/.test(stored[0].value));
        await p.reload({waitUntil:'domcontentloaded'});await p.locator('.pc-wallet').waitFor();await p.waitForTimeout(1000);assert.equal(await p.evaluate(()=>window.__walletGlows),0);
      });
      await run('Dialog اعلان با Escape و بازگشت فوکوس',async()=>{
        const opener=p.getByRole('button',{name:/^اعلان‌های مهم/});await opener.click();await p.locator('dialog[open]').waitFor();
        await p.keyboard.press('Escape');await p.locator('dialog[open]').waitFor({state:'hidden'});
        assert.equal(await opener.evaluate(el=>document.activeElement===el),true);
      });
      await run('تب‌های حساب با کیبورد RTL و فوکوس پایدار',async()=>{
        await p.goto(web+'/partner/account',{waitUntil:'domcontentloaded'});await p.getByRole('tab').first().waitFor();const first=p.getByRole('tab').first();await first.focus();await p.keyboard.press('ArrowLeft');
        assert.equal(await p.getByRole('tab').nth(1).getAttribute('aria-selected'),'true');assert.equal(await p.getByRole('tab').nth(1).evaluate(el=>document.activeElement===el),true);
        await p.keyboard.press('End');assert.equal(await p.getByRole('tab').last().getAttribute('aria-selected'),'true');await p.keyboard.press('Home');assert.equal(await first.getAttribute('aria-selected'),'true');
      });
      await run('تقویم شمسی: سمت و جهت فلش، ماه/سال و میانبر',async()=>{
        await p.goto(web+'/partner/subscriptions/new',{waitUntil:'domcontentloaded'});await p.locator('button[aria-controls="purchase-calendar"]').waitFor();
        await p.locator('button[aria-controls="purchase-calendar"]').click();const prev=p.getByRole('button',{name:'ماه قبل',exact:true});const next=p.getByRole('button',{name:'ماه بعد',exact:true});
        await prev.waitFor();assert.ok((await prev.boundingBox()).x<(await next.boundingBox()).x);assert.equal(await prev.locator('path').getAttribute('d'),'m15 6-6 6 6 6');assert.equal(await next.locator('path').getAttribute('d'),'m9 6 6 6-6 6');
        const month=p.getByLabel('ماه',{exact:true}), year=p.getByLabel('سال',{exact:true});const m=Number(await month.inputValue());await next.click();assert.equal(Number(await month.inputValue()),m===12?1:m+1);await prev.click();assert.equal(Number(await month.inputValue()),m);
        const y=Number(await year.inputValue());await year.selectOption(String(y+1));assert.equal(Number(await year.inputValue()),y+1);await month.selectOption('1');assert.equal(Number(await month.inputValue()),1);
        await snap(p,'calendar-desktop');await p.getByRole('button',{name:'هفت روز بعد',exact:true}).click();await p.locator('#purchase-calendar').waitFor({state:'hidden'});
      });
      await run('پهنای همکار: ۱۴۴۰، ۱۲۸۰، ۱۰۲۴، ۷۶۸، ۳۹۰، ۳۶۰ و ۳۲۰ بدون overflow صفحه',async()=>{
        await p.goto(web+'/partner',{waitUntil:'domcontentloaded'});await p.locator('.pc-wallet').waitFor();
        for(const width of [1440,1280,1024,768,390,360,320]){await p.setViewportSize({width,height:width<500?844:1024});await p.waitForTimeout(280);await assertNoOverflow(p);if([390,320,768].includes(width))await snap(p,'partner-light-'+width);}
      });
      await run('موبایل: منوی پایین، sheet، Escape و مسیر گزارش',async()=>{
        await p.setViewportSize({width:390,height:844});const nav=p.locator('.pc-mobile-nav');await nav.waitFor();assert.equal(await nav.locator('a').count(),4);
        const more=nav.getByRole('button',{name:'بیشتر',exact:true});await more.click();const drawer=p.locator('#pc-navigation[open]');await drawer.waitFor();await snap(p,'partner-mobile-menu');
        await p.keyboard.press('Escape');await drawer.waitFor({state:'hidden'});assert.equal(await more.evaluate(el=>document.activeElement===el),true);
        await more.click();await drawer.getByRole('link',{name:'گزارش‌ها',exact:true}).click();await p.waitForURL(url=>url.pathname==='/partner/reports');await drawer.waitFor({state:'hidden'});
      });
      await run('کاهش حرکت واقعی سیستم',async()=>{
        await p.emulateMedia({reducedMotion:'reduce'});assert.equal(await p.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches),true);
        const duration=await p.locator('.pc-page-motion').evaluate(el=>parseFloat(getComputedStyle(el).animationDuration));assert.ok(duration<.001);
        await p.emulateMedia({reducedMotion:'no-preference'});
      });
      await run('PWA: manifest، worker، کش خصوصی صفر و صفحهٔ آفلاین',async()=>{
        await p.setViewportSize({width:390,height:844});await p.goto(web+'/partner',{waitUntil:'domcontentloaded'});await p.locator('.pc-wallet').waitFor();
        const manifest=await p.locator('link[rel=manifest]').getAttribute('href');assert.equal(manifest,'/manifest.webmanifest');
        const metadata=await p.request.get(web+manifest);assert.equal(metadata.ok(),true);assert.equal((await metadata.json()).display,'standalone');
        await p.evaluate(()=>Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('worker not ready')),15000))]));
        await p.reload({waitUntil:'domcontentloaded'});await p.waitForFunction(()=>!!navigator.serviceWorker.controller);
        await p.goto(web+'/partner/ledger',{waitUntil:'domcontentloaded'});await p.locator('.pc-shell').waitFor();
        const cacheUrls=await p.evaluate(async()=>{const keys=await caches.keys();const out=[];for(const key of keys){const c=await caches.open(key);for(const r of await c.keys())out.push(new URL(r.url).pathname);};return out;});
        assert.ok(cacheUrls.includes('/offline.html'));assert.ok(cacheUrls.every(x=>/^\/_next\/static\/|^\/fonts\/vazirmatn\/|^\/icons\/|^\/manifest(-admin)?\.webmanifest$|^\/offline\.html$/.test(x)),JSON.stringify(cacheUrls));
        const html=await p.request.get(web+'/partner/ledger');assert.match(html.headers()['cache-control']||'',/no-store/);
        await pctx.setOffline(true);try{await p.goto(web+'/partner/reports',{waitUntil:'domcontentloaded'});await p.getByRole('heading',{name:'اتصال برقرار نیست',exact:true}).waitFor();await snap(p,'partner-offline');}finally{await pctx.setOffline(false);}
      });
    }
    await pctx.close();
    const actx=await browser.newContext({viewport:{width:1440,height:1050},colorScheme:'light'});const a=await actx.newPage();a.setDefaultTimeout(45000);a.setDefaultNavigationTimeout(45000);
    const adminReady=await run('ورود و پوستهٔ واقعی مدیر',async()=>{await login(a,'admin');await a.locator('main h1').waitFor();await snap(a,'admin-light-1440');});
    if(adminReady){
      await run('ناوبری مدیر، نقش و manifest مستقل',async()=>{const aside=a.locator('.pc-side');for(const label of ['پنل‌ها','محصولات','همکاران','اشتراک‌ها','دفترکل','گزارش‌ها','حساب من'])assert.equal(await aside.getByRole('link',{name:label,exact:true}).count(),1,label);
        const manifest=await a.locator('link[rel=manifest]').getAttribute('href');assert.equal(manifest,'/manifest-admin.webmanifest');assert.equal((await (await a.request.get(web+manifest)).json()).start_url,'/admin');
        await a.locator('.pc-top select').selectOption('dark');await assertTheme(a,'dark');await snap(a,'admin-dark-1440');await a.locator('.pc-top select').selectOption('light');
      });
      await run('پهناهای مدیر و ناوبری موبایل',async()=>{
        for(const width of [1440,1280,1024,768,390,360,320]){await a.setViewportSize({width,height:width<500?844:1024});await a.waitForTimeout(280);await assertNoOverflow(a);if([390,320,768].includes(width))await snap(a,'admin-light-'+width);}
        const nav=a.locator('.pc-mobile-nav');assert.equal(await nav.locator('a').count(),3);await nav.getByRole('button',{name:'بیشتر',exact:true}).click();await a.locator('#pc-navigation[open]').waitFor();await snap(a,'admin-mobile-menu');await a.keyboard.press('Escape');
      });
    }
    await actx.close();
  } finally { await browser.close(); await fs.writeFile(path.join(out,'results.json'),JSON.stringify(results,null,2)+'\n'); }
  if(results.some(x=>x.result!=='موفق'))process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});
