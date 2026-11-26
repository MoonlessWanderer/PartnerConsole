const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const web = process.env.PC_WEB;
const api = process.env.PC_API;
const out = process.env.PC_EVIDENCE;
const label = "مدیریت محصول آزمون";
const run = randomBytes(3).toString("hex");
const username = "management_" + run;
const password = randomBytes(20).toString("base64url");
const domain = "management-" + run + ".example.test";
const field = (page, name) => page.getByLabel(name, { exact: true });
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const tab = (page, name) => page.getByRole("tab", { name, exact: true });

for(const origin of [web,api,process.env.PC_LAB]) {
  assert.ok(origin, "The isolated test origin is required");
  assert.equal(new URL(origin).hostname, "127.0.0.1", "Only a local test service is permitted");
}
assert.ok(out && process.env.PC_ADMIN_USER && process.env.PC_ADMIN_PASSWORD, "Local fixture and evidence directory are required");
async function request(route, {token,method="GET",body,status=200}={}) {
  const response=await fetch(api+"/api/"+route,{method,headers:{...(token?{Authorization:"Bearer "+token}:{}),...(body===undefined?{}:{"Content-Type":"application/json"})},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  const result=await response.json();
  assert.equal(response.status,status,route+": "+(result.detail||""));
  return result;
}
async function login(page, role, user, pass) {
  await page.goto(web+(role==="admin"?"/gate/k3p8n2":"/"));
  await field(page,"نام کاربری").fill(user);
  await field(page,"رمز عبور").fill(pass);
  await btn(page,"ورود").click();
  await page.waitForURL(web+"/"+role);
}
async function save(page, url, method, action, status=200) {
  const [response]=await Promise.all([
    page.waitForResponse(res=>res.url()===api+"/api/"+url&&res.request().method()===method),
    action(),
  ]);
  assert.equal(response.status(),status,await response.text());
  return response.json();
}
async function screenshot(page,name){
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:path.join(out,name+".png"),animations:"disabled"});
  const sizes=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(sizes.scroll<=sizes.viewport+1,"Horizontal page overflow: "+name+" ("+JSON.stringify(sizes)+")");
  return sizes;
}
async function main() {
  await fs.mkdir(out,{recursive:true});
  const adminToken=(await request("admin/auth/login",{method:"POST",body:{username:process.env.PC_ADMIN_USER,password:process.env.PC_ADMIN_PASSWORD}})).access_token;
  const admin=(route,method="GET",body)=>request("admin/"+route,{token:adminToken,method,body});
  const seedProduct=await admin("products/"+process.env.PC_PRODUCT_ID);
  const {product}=await admin("products","POST",{panel_id:seedProduct.panel_id,plan_id:8,name:label,email_domain:domain,price_per_gb:1200,price_per_day:100,active:true});
  const partner=await admin("partners","POST",{username,password,display_name:"همکار آزمون مدیریت"});
  const browser=await chromium.launch({executablePath:process.env.CHROME||"/usr/bin/chromium",headless:true});
  const results=[];
  try {
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:"fa-IR",reducedMotion:"reduce"});
    const page=await context.newPage();page.setDefaultTimeout(15000);
    const errors=[];page.on("pageerror",e=>errors.push(e.message));
    await login(page,"admin",process.env.PC_ADMIN_USER,process.env.PC_ADMIN_PASSWORD);

    // List search, explicit management navigation and all six form tabs.
    await page.goto(web+"/admin/products");
    await field(page,"جست‌وجوی محصول").fill(label);
    await btn(page,"جست‌وجو").click();
    await page.waitForURL(u=>u.searchParams.get("q")===label);
    const manage=page.getByRole("row").filter({hasText:label}).getByRole("link",{name:"مدیریت",exact:true});
    await manage.waitFor();
    await page.waitForFunction(()=>[...document.querySelectorAll("tbody tr")].filter(v=>v.getBoundingClientRect().height).length===1);
    assert.equal(await manage.count(),1);
    await manage.click();
    await field(page,"توضیحات برای همکار").fill("توضیحات واقعی آزمایشگاهی");
    assert.equal(await page.getByRole("tab").count(),6);
    await tab(page,"محدودیت سفارش").click();
    await field(page,"حداقل حجم قابل استفاده (گیگ)").fill("نامعتبر");
    assert.equal(await field(page,"حداقل حجم قابل استفاده (گیگ)").inputValue(),"نامعتبر");
    assert.equal(await field(page,"حداقل حجم قابل استفاده (گیگ)").evaluate(input=>input.checkValidity()),false);
    await field(page,"حداقل حجم قابل استفاده (گیگ)").fill("۵٫۱۲۵");
    await field(page,"حداکثر حجم قابل استفاده (گیگ)").fill("٤٠");
    await field(page,"حداقل مدت (روز)").fill("7");
    await field(page,"حداکثر مدت (روز)").fill("90");
    await tab(page,"اطلاعات عمومی").click();
    assert.equal(await field(page,"توضیحات برای همکار").inputValue(),"توضیحات واقعی آزمایشگاهی");
    await save(page,"admin/products/"+product.id,"PATCH",()=>btn(page,"ذخیرهٔ اطلاعات").click());
    await tab(page,"محدودیت سفارش").click();
    assert.equal(await field(page,"حداقل حجم قابل استفاده (گیگ)").inputValue(),"5.125");
    await save(page,"admin/products/"+product.id,"PATCH",()=>btn(page,"ذخیرهٔ محدودیت سفارش").click());
    const limits=await admin("products/"+product.id);
    assert.equal(Number(limits.min_order_gb),5.125);
    assert.equal(Number(limits.max_order_gb),40);
    results.push({test:"six tabs, scoped saves, draft preservation and decimal limits",passed:true,geometry:await screenshot(page,"management-product-limits-desktop")});

    // Shared relation permits independent zero override and purchase access.
    await tab(page,"دسترسی همکاران").click();
    await field(page,"دسترسی پیش‌فرض").selectOption("selected");
    await save(page,"admin/products/"+product.id,"PATCH",()=>btn(page,"ذخیرهٔ سیاست").click());
    const accessPanel=page.locator("#product-panel-access");
    await accessPanel.getByLabel("جست‌وجوی همکار").fill(username);
    await accessPanel.getByRole("button",{name:"جست‌وجو",exact:true}).click();
    const accessForm=accessPanel.locator("form").filter({hasText:username});
    await accessForm.getByLabel("دسترسی خرید اشتراک جدید",{exact:true}).selectOption("allow");
    await save(page,"admin/products/"+product.id+"/partners/"+partner.id,"PATCH",()=>accessForm.getByRole("button",{name:"ذخیرهٔ تنظیمات"}).click());
    await tab(page,"تعرفه‌ها").click();
    const rateForm=page.locator("#product-panel-rates form").filter({hasText:username});
    await rateForm.getByLabel("نرخ اختصاصی هر گیگ (تومان)",{exact:true}).fill("0");
    await save(page,"admin/products/"+product.id+"/partners/"+partner.id,"PATCH",()=>rateForm.getByRole("button",{name:"ذخیرهٔ تنظیمات"}).click());
    const relation=await admin("products/"+product.id+"/partners/"+partner.id);
    assert.equal(relation.purchase_allowed,true);
    assert.equal(relation.price_per_gb,0);
    assert.equal(relation.price_per_day,null);
    assert.equal(relation.effective_price_per_gb,0);
    results.push({test:"deduplicated shared relation, purchase access, zero override and inheritance",passed:true});

    // Presets are saved through the real endpoint; no purchase happens.
    await tab(page,"سفارش‌های پیشنهادی").click();
    const form=page.locator("#product-panel-presets form").filter({has:page.getByRole("heading",{name:"افزودن الگو",exact:true})});
    await form.getByLabel("عنوان الگو",{exact:true}).fill("الگوی آزمایشی");
    await form.getByLabel("حجم سفارش (گیگ)",{exact:true}).fill("12.5");
    await form.getByLabel("مدت سفارش (روز)",{exact:true}).fill("30");
    const preset=await save(page,"admin/products/"+product.id+"/presets","POST",()=>form.getByRole("button",{name:"افزودن الگو",exact:true}).click());
    assert.equal(Number(preset.traffic_cap_gb),12.5);
    results.push({test:"administrator-managed actual preset",passed:true});

    // Separate admin session changes a rate while the UI has an old version.
    const existing=await admin("products/"+product.id);
    await admin("products/"+product.id,"PATCH",{version:existing.version,price_per_day:200});
    await tab(page,"اطلاعات عمومی").click();
    await btn(page,"غیرفعال کردن").click();
    await save(page,"admin/products/"+product.id,"PATCH",()=>page.getByRole("dialog").getByRole("button",{name:"تأیید و اعمال"}).click(),409);
    const afterConflict=await admin("products/"+product.id);
    assert.equal(afterConflict.price_per_day,200);
    assert.equal(afterConflict.active,true);
    await btn(page,"اعمال انتخاب‌ها در فرم").click();
    await btn(page,"بررسی دوبارهٔ تغییر وضعیت").waitFor();
    await btn(page,"بایگانی محصول").click();
    await save(page,"admin/products/"+product.id,"PATCH",()=>page.getByRole("dialog").getByRole("button",{name:"تأیید و اعمال"}).click());
    assert.equal((await admin("products/"+product.id)).archived,true);
    await btn(page,"بازگردانی محصول").click();
    await save(page,"admin/products/"+product.id,"PATCH",()=>page.getByRole("dialog").getByRole("button",{name:"تأیید و اعمال"}).click());
    assert.equal((await admin("products/"+product.id)).archived,false);
    await btn(page,"فعال کردن").click();
    await save(page,"admin/products/"+product.id,"PATCH",()=>page.getByRole("dialog").getByRole("button",{name:"تأیید و اعمال"}).click());
    results.push({test:"concurrent product version conflict, archive, explicit restore and activation",passed:true});

    // Partner tab reads and edits the exact same relation, plus five-section form.
    await page.goto(web+"/admin/partners/"+partner.id);
    await tab(page,"محصولات و تعرفه‌ها").click();
    assert.equal(await page.getByRole("tab").count(),5);
    const partnerForm=page.locator("#partner-panel-products form").filter({hasText:label});
    assert.equal(await partnerForm.getByLabel("نرخ اختصاصی هر گیگ (تومان)",{exact:true}).inputValue(),"0");
    assert.equal(await partnerForm.getByLabel("دسترسی خرید اشتراک جدید",{exact:true}).inputValue(),"allow");
    await partnerForm.getByLabel("نرخ اختصاصی هر روز (تومان)",{exact:true}).fill("10");
    await save(page,"admin/products/"+product.id+"/partners/"+partner.id,"PATCH",()=>partnerForm.getByRole("button",{name:"ذخیرهٔ تنظیمات"}).click());
    assert.equal((await admin("products/"+product.id+"/partners")).items.find(row=>row.partner_id===partner.id).price_per_day,10);
    await tab(page,"مشخصات").click();
    await field(page,"نام نمایشی (اختیاری)").fill("همکار مدیریت");
    await field(page,"یادداشت خصوصی مدیر").fill("یادداشت ساخته‌شده صرفاً برای آزمون");
    await save(page,"admin/partners/"+partner.id,"PATCH",()=>btn(page,"ذخیرهٔ مشخصات").click());
    await tab(page,"اشتراک‌ها").click();
    await page.getByText("این همکار اشتراکی ندارد.",{exact:true}).waitFor();
    await tab(page,"امنیت و نشست‌ها").click();
    await page.getByRole("button",{name:"بازنشانی رمز",exact:true}).first().waitFor();
    await tab(page,"حساب مالی").click();
    await page.getByRole("link",{name:"تعدیل موجودی تومان"}).click();
    await field(page,"مقدار تعدیل (منفی برای کسر)").fill("۱۲۵۰۰");
    const quote=await save(page,"admin/partners/"+partner.id+"/adjust/quote","POST",()=>btn(page,"دریافت پیش‌فاکتور").click());
    assert.equal(Number(quote.before),0);assert.equal(Number(quote.after),12500);
    assert.equal((await admin("partners/"+partner.id)).balance_toman,0);
    await page.getByRole("dialog").getByText("مانده پس از تغییر",{exact:true}).waitFor();
    const proof=await save(page,"admin/partners/"+partner.id+"/adjust","POST",()=>btn(page,"تأیید و ثبت تعدیل").click());
    assert.equal(proof.balance_toman,12500);
    results.push({test:"partner five sections, shared rate from both page entries, real adjustment quote/confirmed ledger",passed:true});

    await page.setViewportSize({width:390,height:844});
    await page.goto(web+"/admin/products/"+product.id);
    await tab(page,"محدودیت سفارش").click();
    await field(page,"انتخاب ظاهر برنامه").selectOption("dark");
    await page.waitForFunction(()=>document.documentElement.dataset.theme==="dark");
    results.push({test:"mobile administrator product form and dark theme",passed:true,geometry:await screenshot(page,"management-product-dark-mobile")});

    // Mobile catalog, safe private mode, preset selection populates real order form.
    const mobile=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,locale:"fa-IR",reducedMotion:"reduce"});
    const partnerPage=await mobile.newPage();partnerPage.setDefaultTimeout(15000);
    partnerPage.on("pageerror",e=>errors.push(e.message));
    await login(partnerPage,"partner",username,password);
    await partnerPage.goto(web+"/partner/products");
    const card=partnerPage.locator("article").filter({has:partnerPage.getByRole("heading",{name:label,exact:true})});
    await card.waitFor();
    await card.getByText("توضیحات واقعی آزمایشگاهی",{exact:true}).waitFor();
    assert.match(await card.innerText(),/۰ تومان/);
    await card.evaluate(element=>element.scrollIntoView({block:"start"}));
    const normal=await screenshot(partnerPage,"management-catalog-mobile");
    await partnerPage.getByRole("button",{name:"پنهان‌کردن اطلاعات مالی",exact:true}).click();
    const shown=await card.locator(".pc-money-value").allTextContents();
    assert.ok(shown.length>0);assert.ok(shown.every(v=>v==="••••"));
    await partnerPage.getByRole("button",{name:"نمایش اطلاعات مالی",exact:true}).click();
    await card.getByRole("link",{name:"انتخاب الگو",exact:true}).click();
    await partnerPage.waitForURL(u=>u.pathname==="/partner/subscriptions/new");
    await partnerPage.getByLabel("حجم (گیگ)",{exact:true}).waitFor();
    await partnerPage.waitForFunction(()=>Number(document.querySelector("#purchase-volume")?.value)===12.5);
    assert.equal(Number(await partnerPage.getByLabel("محصول",{exact:true}).inputValue()),product.id);
    assert.equal(Number(await partnerPage.getByLabel("حجم (گیگ)",{exact:true}).inputValue()),12.5);
    results.push({test:"mobile catalog, privacy masking and preset prefill",passed:true,geometry:normal});
    await mobile.close();
    assert.deepEqual(errors,[],"Browser page errors");
    await context.close();
  } finally {await browser.close();}
  await fs.writeFile(path.join(out,"management-browser.json"),JSON.stringify(results,null,2)+"\n");
  console.log(JSON.stringify(results,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
