const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE);
const env=process.env, web=env.PC_WEB, api=env.PC_API, evidence=env.PC_EVIDENCE;
async function screenshot(page,name){await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(250);return page.screenshot({path:path.join(evidence,name+'.png'),fullPage:true,mask:[page.locator('input[type=password]'),page.locator('input[aria-label="لینک اشتراک"]'),page.locator('#subscription-link')]});}
async function request(route,token){const response=await fetch(api+'/api/'+route,{headers:{Authorization:'Bearer '+token}});assert.equal(response.status,200);return response.json();}
(async()=>{
 const browser=await chromium.launch({executablePath:env.CHROME,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'fa-IR'});
 await page.goto(web);await page.getByLabel('نام کاربری',{exact:true}).fill(env.PC_PARTNER_USER);await page.getByLabel('رمز عبور',{exact:true}).fill(env.PC_PARTNER_PASSWORD);await page.getByRole('button',{name:'ورود',exact:true}).click();await page.waitForURL(web+'/partner');
 await page.goto(web+'/partner/subscriptions/new?product='+env.PC_PRODUCT_ID);
 await page.locator('#purchase-product option').first().waitFor({state:'attached'});
 await page.locator('#purchase-username').fill('review_purchase');await page.locator('#purchase-volume').fill('2.5');
 const observed=page.waitForResponse(res=>res.url()===api+'/api/partner/subscriptions/quote'&&res.request().method()==='POST');
 await page.getByRole('button',{name:'۳۱ روز',exact:true}).click();const quoteResponse=await observed;assert.equal(quoteResponse.status(),200);const quote=await quoteResponse.json();assert.ok(quote.affordable&&quote.consent_token);
 await page.getByRole('button',{name:'ثبت اشتراک',exact:true}).waitFor();
 await screenshot(page,'partner-purchase-desktop');
 const token=await page.evaluate(()=>localStorage.getItem('pp_token'));
 const before=await request('partner/me',token);
 const submitted=page.waitForResponse(res=>res.url()===api+'/api/partner/subscriptions'&&res.request().method()==='POST');
 await page.getByRole('button',{name:'ثبت اشتراک',exact:true}).click();const committed=await submitted;assert.equal(committed.status(),200);const sub=await committed.json();assert.equal(sub.username,'review_purchase');await page.waitForURL(web+'/partner/subscriptions/'+sub.id);
 const after=await request('partner/me',token);assert.equal(before.balance_toman-after.balance_toman,quote.toman);
 const ledger=await request('partner/ledger?limit=100',token);assert.ok(ledger.items.some(x=>x.subscription_id===sub.id));
 await page.getByText('جزئیات اشتراک',{exact:true}).first().waitFor();await screenshot(page,'partner-subscription-desktop');
 await page.setViewportSize({width:390,height:844});await page.goto(web+'/partner/subscriptions?status=near_expiry');await page.getByRole('heading',{name:'اشتراک‌ها',exact:true}).waitFor();await screenshot(page,'partner-subscriptions-mobile');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 console.log(JSON.stringify({purchase:'accepted',operationSubscriptionId:sub.id,chargedToman:quote.toman,verifiedBalanceDifference:before.balance_toman-after.balance_toman,ledgerRowsForOrder:ledger.items.filter(x=>x.subscription_id===sub.id).length},null,2));
 }finally{await browser.close();}
})().catch(err=>{console.error(err.message);process.exitCode=1;});
