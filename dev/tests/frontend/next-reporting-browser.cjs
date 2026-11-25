/* Real browser acceptance for reports, wallets, receipts and notices.
 * Fixture-only, isolated loopback services; never records credentials/tokens.
 * Only mutation is explicitly marking one notification read per role. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const env=process.env;
for(const key of ['PC_WEB','PC_API','PC_ADMIN_USER','PC_ADMIN_PASSWORD','PC_PARTNER_USER','PC_PARTNER_PASSWORD','PC_PARTNER_ID','PC_PRODUCT_ID','PC_SUB_ID','PC_EVIDENCE','PLAYWRIGHT_MODULE','CHROME']) assert(env[key],`${key} is required`);
const web=env.PC_WEB.replace(/\/$/,''), api=env.PC_API.replace(/\/$/,''), out=path.join(env.PC_EVIDENCE,'reporting-browser');
for(const origin of [web,api]) { const url=new URL(origin); assert.equal(url.protocol,'http:'); assert(['127.0.0.1','localhost','[::1]'].includes(url.hostname),'Only an isolated loopback fixture is allowed'); }
const {chromium}=require(env.PLAYWRIGHT_MODULE);
const results=[];
const fa=value=>String(value).replace(/\d/g,x=>'۰۱۲۳۴۵۶۷۸۹'[Number(x)]);
const formatInt=value=>fa(Math.trunc(Number(value)).toLocaleString('en-US'));
function route(page,endpoint,{method='GET',match=()=>true}={}) {
  return page.waitForResponse(res=>{const url=new URL(res.url());return url.origin===api&&url.pathname===`/api${endpoint}`&&res.request().method()===method&&match(url.searchParams);});
}
const field=(page,label)=>page.locator('label.pc-field').filter({has:page.locator('.pc-field-label').filter({hasText:new RegExp('^'+label+'$')})}).locator('select');
async function changeFilter(page,endpoint,label,value,match){
  const control=field(page,label);await control.waitFor();await control.locator(`option[value="${value}"]`).waitFor({state:'attached'});
  const [response]=await Promise.all([route(page,endpoint,{match}),control.selectOption(value)]);return data(response);
}
async function data(response){assert.equal(response.status(),200,'Expected real API success');return response.json();}
async function step(title,action){try{await action();results.push({name:title,result:'موفق'});console.log('PASS',title);}catch(err){results.push({name:title,result:'ناموفق'});console.error('FAIL',title);throw err;}}
async function screenshot(page,name){
  const geometry=await page.evaluate(async()=>{await document.fonts.ready;await document.fonts.load('400 16px Vazirmatn','موجودی حساب');return {rtl:document.documentElement.dir,font:getComputedStyle(document.body).fontFamily,persian:document.fonts.check('400 16px Vazirmatn','موجودی حساب'),overflow:document.documentElement.scrollWidth>window.innerWidth+1};});
  assert.equal(geometry.rtl,'rtl');assert.match(geometry.font,/^Vazirmatn/);assert(geometry.persian);assert(!geometry.overflow,'Horizontal page overflow');
  await page.screenshot({path:path.join(out,`${name}.png`),animations:'disabled'});
}
async function signIn(page,role){
  const admin=role==='admin';
  await page.goto(web+(admin?'/gate/k3p8n2':'/'),{waitUntil:'domcontentloaded'});
  await page.getByLabel('نام کاربری',{exact:true}).fill(admin?env.PC_ADMIN_USER:env.PC_PARTNER_USER);
  await page.getByLabel('رمز عبور',{exact:true}).fill(admin?env.PC_ADMIN_PASSWORD:env.PC_PARTNER_PASSWORD);
  await page.getByRole('button',{name:'ورود',exact:true}).click();
  await page.waitForURL(url=>url.pathname===`/${role}`);await page.locator('.pc-shell').waitFor();
}
function privacyButton(page,hidden=false){return page.getByRole('button',{name:hidden?'نمایش اطلاعات مالی':'پنهان‌کردن اطلاعات مالی',exact:true});}
async function assertMasked(page,scope=page.locator('main')){
  const values=scope.locator('.pc-money-value:visible');await values.first().waitFor();
  const texts=await values.allTextContents();assert(texts.length>0&&texts.every(value=>value.trim()==='••••'),'Visible financial values must all be hidden');
  assert.equal(await page.getByRole('meter').count(),0,'Financial bars or their aria values may reveal hidden amounts');
}
async function receipt(page,role,source){
  const pending=page.waitForResponse(res=>{const u=new URL(res.url());return u.origin===api&&u.pathname.startsWith(`/api/${role}/finance/receipts/${source}/`)&&res.request().method()==='GET';});
  await page.locator('main').getByRole('button',{name:'رسید',exact:true}).first().click();
  const item=await data(await pending);
  const modal=page.getByRole('dialog',{name:'رسید داخلی'});await modal.getByText('شناسه',{exact:true}).waitFor();
  assert((await modal.innerText()).includes(formatInt(item.id)));
  assert.equal(await modal.getByRole('button',{name:/PDF|PNG|چاپ|دانلود/}).count(),0);
  return {item,modal};
}
async function runRole(browser,role){
  const context=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:'light',reducedMotion:'reduce',serviceWorkers:'allow'});
  const page=await context.newPage();page.setDefaultTimeout(30_000);page.setDefaultNavigationTimeout(45_000);
  try{
    await step(`داشبورد ${role==='admin'?'مدیر':'همکار'} از پاسخ واقعی API`,async()=>{
      await signIn(page,role);const pending=route(page,`/${role}/home-summary`);const reportPending=role==='admin'?route(page,'/admin/reports'):null;await page.reload({waitUntil:'domcontentloaded'});
      const home=await data(await pending);assert(home.subscription_count>=1);
      await page.getByRole('heading',{name:'وضعیت اشتراک‌ها',exact:true}).waitFor();
      await page.getByRole('heading',{name:'تراکنش‌های اخیر',exact:true}).waitFor();
      if(role==='admin') {const report=await data(await reportPending);await page.locator('main .pc-wallet .pc-money-value').waitFor();assert((await page.locator('main .pc-wallet .pc-money-value').innerText()).includes(formatInt(report.metrics.toman)));}
      else {await page.locator('main .pc-wallet .pc-money-value').waitFor();assert((await page.locator('main .pc-wallet .pc-money-value').innerText()).includes(formatInt(home.balance_toman)));}
      await screenshot(page,`${role}-dashboard-desktop`);
    });
    await step(`گزارش ${role}: محدودهٔ زمانی، محصول${role==='admin'?' و همکار':''} و ارقام قطعی`,async()=>{
      let pending=route(page,`/${role}/reports`);await page.goto(`${web}/${role}/reports`);let report=await data(await pending);
      await page.getByRole('heading',{name:'عملیات تشکیل‌دهندهٔ گزارش',exact:true}).waitFor();assert(report.metrics.orders>=1);
      const card=page.locator('main .pc-card').filter({has:page.getByText('سفارش‌های قطعی',{exact:true})});assert.equal(await card.locator('strong').innerText(),formatInt(report.metrics.orders));
      report=await changeFilter(page,`/${role}/reports`,'محصول',env.PC_PRODUCT_ID,q=>q.get('product_id')===env.PC_PRODUCT_ID);
      assert(report.products.every(row=>String(row.id)===env.PC_PRODUCT_ID));
      if(role==='admin'){report=await changeFilter(page,'/admin/reports','همکار',env.PC_PARTNER_ID,q=>q.get('partner_id')===env.PC_PARTNER_ID);assert(report.partners.every(row=>String(row.id)===env.PC_PARTNER_ID));}
      else assert.equal(await field(page,'همکار').count(),0);
      pending=route(page,`/${role}/reports`,{match:q=>!!q.get('start')&&!!q.get('end')});await page.getByRole('button',{name:'۷ روز اخیر',exact:true}).click();report=await data(await pending);assert(report.period.start!==report.period.end);
      await page.getByRole('heading',{name:'عملیات تشکیل‌دهندهٔ گزارش',exact:true}).waitFor();assert(report.items.every(item=>String(item.product_id)===env.PC_PRODUCT_ID));
      await screenshot(page,`${role}-reports-desktop`);
    });
    await step(`رسید داخلی قطعی و حریم خصوصی ${role}`,async()=>{
      const {item,modal}=await receipt(page,role,'operation');assert.equal(item.source,'operation');assert.equal(item.status,'completed');
      await modal.getByText('برداشت قطعی تومان',{exact:true}).waitFor();await screenshot(page,`${role}-receipt-desktop`);
      await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});
      await privacyButton(page).click();await assertMasked(page);
      const masked=await receipt(page,role,'operation');await assertMasked(page,masked.modal);await screenshot(page,`${role}-receipt-privacy-desktop`);
      await page.keyboard.press('Escape');await masked.modal.waitFor({state:'hidden'});await privacyButton(page,true).click();
    });
    await step(`دفترکل ${role}: تفکیک دارایی، مالکیت، رسید مرتبط`,async()=>{
      let pending=route(page,`/${role}/finance/ledger`);await page.goto(`${web}/${role}/ledger`);await data(await pending);
      await page.locator('main').getByRole('button',{name:'رسید',exact:true}).first().waitFor();
      if(role==='admin') {await changeFilter(page,'/admin/finance/ledger','همکار',env.PC_PARTNER_ID,q=>q.get('partner_id')===env.PC_PARTNER_ID);}
      else assert.equal(await field(page,'همکار').count(),0);
      const ledger=await changeFilter(page,`/${role}/finance/ledger`,'دارایی','toman',q=>q.get('asset')==='toman');
      assert(ledger.total>=1);assert(ledger.items.every(item=>item.asset==='toman'&&String(item.partner_id)===env.PC_PARTNER_ID));
      const {item,modal}=await receipt(page,role,'ledger');assert(item.ledger_entry&&item.ledger_entry.asset==='toman');await screenshot(page,`${role}-ledger-receipt-desktop`);await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});await screenshot(page,`${role}-ledger-desktop`);
    });
    await step(`اعلان ${role}: خواندن واقعی و پایداری پس از reload`,async()=>{
      const button=page.getByRole('button',{name:/^اعلان‌های مهم/});let pending=route(page,`/${role}/notifications`);await button.click();const before=await data(await pending);assert(before.unread>0);
      const modal=page.getByRole('dialog',{name:'اعلان‌های مهم'});await modal.getByRole('button',{name:'خوانده شد',exact:true}).first().waitFor();await screenshot(page,`${role}-notifications-desktop`);
      const mark=page.waitForResponse(res=>{const u=new URL(res.url());return u.origin===api&&u.pathname.startsWith(`/api/${role}/notifications/`)&&u.pathname.endsWith('/read')&&res.request().method()==='POST'});const fresh=route(page,`/${role}/notifications`);
      await modal.getByRole('button',{name:'خوانده شد',exact:true}).first().click();const marked=await mark;assert.equal(marked.status(),200);const key=decodeURIComponent(new URL(marked.url()).pathname.split('/').at(-2));const after=await data(await fresh);assert.equal(after.unread,before.unread-1);assert(after.items.find(row=>row.id===key)?.read);
      await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});pending=route(page,`/${role}/notifications`);await page.reload({waitUntil:'domcontentloaded'});const persisted=await data(await pending);assert(persisted.items.find(row=>row.id===key)?.read);assert.equal(persisted.unread,after.unread);
    });
    await step(`گزارش و دفترکل موبایل تاریک ${role}`,async()=>{
      await page.locator('.pc-top select[aria-label="انتخاب ظاهر برنامه"]').selectOption('dark');await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');await page.setViewportSize({width:390,height:844});
      let pending=route(page,`/${role}/reports`);await page.goto(`${web}/${role}/reports`);await data(await pending);await page.getByRole('heading',{name:'عملیات تشکیل‌دهندهٔ گزارش',exact:true}).waitFor();await screenshot(page,`${role}-reports-dark-mobile`);
      await privacyButton(page).click();await assertMasked(page);await screenshot(page,`${role}-reports-privacy-dark-mobile`);await privacyButton(page,true).click();
      pending=route(page,`/${role}/finance/ledger`);await page.goto(`${web}/${role}/ledger`);await data(await pending);await page.locator('main').getByRole('button',{name:'رسید',exact:true}).first().waitFor();await screenshot(page,`${role}-ledger-dark-mobile`);
      const result=await receipt(page,role,'ledger');await screenshot(page,`${role}-receipt-dark-mobile`);await page.keyboard.press('Escape');await result.modal.waitFor({state:'hidden'});
    });
  }finally{await context.close();}
}
(async()=>{
  await fs.mkdir(out,{recursive:true});const browser=await chromium.launch({executablePath:env.CHROME,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
  try{await runRole(browser,'admin');await runRole(browser,'partner');}
  finally{await browser.close();await fs.writeFile(path.join(out,'results.json'),JSON.stringify(results,null,2),'utf8');}
})().catch(error=>{let message=String(error.message||error);for(const secret of [env.PC_ADMIN_PASSWORD,env.PC_PARTNER_PASSWORD])message=message.split(secret).join('[redacted]');console.error(message);process.exitCode=1;});
