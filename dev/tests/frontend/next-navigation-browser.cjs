/* Breadth of real screen routes; isolated seeded database and local production app only. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
const web = String(process.env.PC_WEB || '').replace(/\/$/, '');
const api = String(process.env.PC_API || '').replace(/\/$/, '');
for (const origin of [web,api]) assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname));
const out=path.join(process.env.PC_EVIDENCE,'navigation-browser');
const results=[];
const only=new Set((process.env.PC_NAV_ONLY || "").split(",").filter(Boolean));
const chosen=(role,screen)=>!only.size||only.has(`${role}:${screen}`);
const ids={ partner: process.env.PC_PARTNER_ID, product: process.env.PC_PRODUCT_ID, sub: process.env.PC_SUB_ID, panel: process.env.PC_PANEL_ID };
for (const key in ids) assert.match(ids[key],/^\d+$/);
const screens={
  admin:[
    ['dashboard','/admin','داشبورد مدیریت'],
    ['panels','/admin/panels','پنل آزمایشی ایزوله'],
    ['panel-new','/admin/panels/new','اطلاعات اتصال'],
    ['panel-edit',`/admin/panels/${ids.panel}/edit`,'اطلاعات اتصال'],
    ['products','/admin/products','محصول آزمون'],
    ['product-new','/admin/products/new','محصول جدید'],
    ['product-detail',`/admin/products/${ids.product}`,'تنظیمات محصول'],
    ['partners','/admin/partners','review_partner'],
    ['partner-new','/admin/partners/new','همکار جدید'],
    ['partner-detail',`/admin/partners/${ids.partner}`,'مدیریت همکار'],
    ['partner-access',`/admin/partners/${ids.partner}/access`,'اطلاعات همکار'],
    ['partner-wallet',`/admin/partners/${ids.partner}/wallet`,'تعدیل موجودی تومان'],
    ['partner-credits',`/admin/partners/${ids.partner}/credits`,'محصول آزمون'],
    ['partner-adjust',`/admin/partners/${ids.partner}/credits/adjust`,'تعدیل اعتبار محصول'],
    ['subscriptions','/admin/subscriptions','review_existing'],
    ['subscription-detail',`/admin/subscriptions/${ids.sub}`,'مشخصات اشتراک'],
    ['ledger','/admin/ledger','دفترکل'],
    ['reports','/admin/reports','برداشت قطعی تومان'],
    ['operations','/admin/operations?status=completed','انجام‌شده'],
    ['account','/admin/account','نام کاربری'],
  ],
  partner:[
    ['dashboard','/partner','همکار آزمایشی'],
    ['catalog','/partner/products','محصول آزمون'],
    ['subscriptions','/partner/subscriptions','review_existing'],
    ['subscription-new','/partner/subscriptions/new','مشخصات اشتراک'],
    ['subscription-detail',`/partner/subscriptions/${ids.sub}`,'مشخصات اشتراک'],
    ['ledger','/partner/ledger','کیف پول و دفترکل'],
    ['reports','/partner/reports','برداشت قطعی تومان'],
    ['account','/partner/account','نام کاربری'],
  ],
};
const evidenceScreens=new Set(['panels','panel-new','panel-edit','operations','operation-detail','products','partners','subscriptions','subscription-detail','catalog','login','account']);
async function readiness(page, target){
  const response=await page.goto(web+target[1],{waitUntil:'domcontentloaded'});
  assert.equal(response.status(),200);
  await page.locator('.pc-shell').waitFor();
  await page.waitForLoadState('networkidle',{timeout:18000});
  const text=page.locator('main').getByText(target[2],{exact:false});
  // A marker may be duplicated in responsive DOM; at least one must be visible.
  await text.filter({visible:true}).first().waitFor({timeout:12000});
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('main [aria-busy=true]')).every(el=>!el.getClientRects().length),{timeout:10000});
  assert.equal(new URL(page.url()).pathname,target[1].split('?')[0]);
  assert.equal(await page.locator('main [role=alert]:visible').count(),0,'Unexpected error alert on isolated healthy fixture');
}
async function layout(page){
  const v=await page.evaluate(async()=>{
    await document.fonts.ready;
    const families=await Promise.all([400,500,700].map(weight=>document.fonts.load(`${weight} 16px Vazirmatn`,'آزمون PartnerConsole')));
    const root=document.documentElement;
    return {font:getComputedStyle(document.body).fontFamily,loaded:families.every(list=>list.length>0&&list.every(f=>f.status==='loaded')),width:innerWidth,scroll:root.scrollWidth,dir:root.dir};
  });
  assert.match(v.font,/Vazirmatn/i);assert.equal(v.loaded,true);assert.equal(v.dir,'rtl');assert.ok(v.scroll<=v.width+1,`Page horizontal overflow: ${JSON.stringify(v)}`);
  return v;
}
async function capture(page,name){
  await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled',mask:[page.locator('input:not([type=checkbox]), textarea, #subscription-link'),page.locator('bdi').filter({hasText:/https?:\/\/|token=/i}),page.locator('a').filter({hasText:/https?:\/\/|token=/i})],maskColor:'#d6dfd9'});
}
async function record(page,role,target,width){
  const entry={role,screen:target[0],path:target[1],width};
  try {
    await page.setViewportSize({width,height:width<500?844:1000});
    if(target[0]==='login'){
      const response=await page.goto(web+target[1],{waitUntil:'domcontentloaded'});assert.equal(response.status(),200);await page.locator('.pc-login-form').waitFor();
    }else await readiness(page,target);
    entry.measure=await layout(page);entry.result='موفق';
    if(evidenceScreens.has(target[0]))await capture(page,`${role}-${target[0]}-${width}`);
    console.log('PASS',role,target[0],width);
  }catch(error){entry.result='ناموفق';entry.detail=String(error.message).slice(0,600);console.error('FAIL',role,target[0],width,entry.detail);await capture(page,`${role}-${target[0]}-${width}-failure`).catch(()=>{});}
  results.push(entry);
}
(async()=>{
  await fs.mkdir(out,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
  try {
    for(const role of ['admin','partner']){
      const ctx=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:'light',serviceWorkers:'allow'});
      const page=await ctx.newPage();page.setDefaultTimeout(15000);
      const loginPath=role==='admin'?'/gate/k3p8n2':'/';
      if(chosen(role,'login'))for(const width of [1440,390])await record(page,role,['login',loginPath],width);
      else await page.goto(web+loginPath,{waitUntil:'domcontentloaded'});
      await page.setViewportSize({width:1440,height:1000});
      await page.getByLabel('نام کاربری',{exact:true}).fill(process.env[`PC_${role.toUpperCase()}_USER`]);
      await page.getByLabel('رمز عبور',{exact:true}).fill(process.env[`PC_${role.toUpperCase()}_PASSWORD`]);
      await page.getByRole('button',{name:'ورود',exact:true}).click();await page.waitForURL(url=>url.pathname===`/${role}`);await page.locator('.pc-shell').waitFor();
      if(role==='admin'){
        const token=await page.evaluate(()=>localStorage.getItem('pp_token'));
        const response=await page.request.get(api+'/api/admin/operations?status=completed',{headers:{Authorization:`Bearer ${token}`}});
        assert.equal(response.status(),200);const operation=(await response.json()).items[0];assert.ok(operation?.id);
        screens.admin.splice(screens.admin.length-1,0,['operation-detail',`/admin/operations/${operation.id}?status=completed`,'عملیات']);
      }
      for(const target of screens[role].filter(target=>chosen(role,target[0]))){
        for(const width of [1440,390]) await record(page,role,target,width);
      }
      await ctx.close();
    }
  }finally{await browser.close();await fs.writeFile(path.join(out,'results.json'),JSON.stringify(results,null,2)+'\n');}
  if(results.some(entry=>entry.result!=='موفق')) process.exitCode=1;
})().catch(error=>{console.error(error.message);process.exitCode=1;});
