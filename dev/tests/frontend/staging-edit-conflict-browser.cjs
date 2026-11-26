const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);

const web = process.env.PC_WEB;
const api = process.env.PC_API + "/api";
const productId = Number(process.env.PC_PRODUCT_ID);
const partnerId = Number(process.env.PC_PARTNER_ID);
const output = process.env.PC_EVIDENCE;
for (const address of [web,api]) assert.equal(new URL(address).hostname, "127.0.0.1");
assert.ok(productId && partnerId && output);

const productRoute = `/admin/products/${productId}`;
const partnerRoute = `/admin/partners/${partnerId}`;
const relationRoute = productRoute + `/partners/${partnerId}`;
const field = (page,name) => page.getByLabel(name,{exact:true});
const button = (page,name) => page.getByRole("button",{name,exact:true});
const tab = (page,name) => page.getByRole("tab",{name,exact:true});
const review = page => page.getByRole("region",{name:"بررسی تعارض ویرایش",exact:true});
const apply = page => button(review(page),"اعمال انتخاب‌ها در فرم");

async function login(page) {
  await page.goto(web+"/gate/k3p8n2");
  await field(page,"نام کاربری").fill(process.env.PC_ADMIN_USER);
  await field(page,"رمز عبور").fill(process.env.PC_ADMIN_PASSWORD);
  await button(page,"ورود").click();
  await page.waitForURL(web+"/admin");
}

async function request(page,route,method,status,act) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url()===api+route && r.request().method()===method),
    act(),
  ]);
  const payload = await response.json();
  assert.equal(response.status(),status, JSON.stringify(payload));
  if (status===409) assert.equal(payload.code,"edit_conflict");
  return {payload,body:response.request().postDataJSON()};
}

function visibleRelation(page,mode) {
  const form = mode==="partner" ? "#partner-panel-products form" : "#product-panel-rates form";
  return page.locator(form).filter({hasText:mode==="partner"?"ویرایش مدیر دوم":process.env.PC_PARTNER_USER});
}

async function main() {
  const browser = await chromium.launch({executablePath:process.env.CHROME,headless:true});
  const evidence = [];
  try {
    const first = await browser.newContext({viewport:{width:1440,height:900},locale:"fa-IR",reducedMotion:"reduce"});
    const second = await browser.newContext({viewport:{width:1440,height:900},locale:"fa-IR",reducedMotion:"reduce"});
    const a = await first.newPage();
    const b = await second.newPage();
    a.setDefaultTimeout(15000); b.setDefaultTimeout(15000);
    const errors = [];
    a.on("pageerror",error=>errors.push(error.message)); b.on("pageerror",error=>errors.push(error.message));
    await login(a);
    await login(b);
    await Promise.all([a.goto(web+productRoute), b.goto(web+productRoute)]);
    await field(a,"نام محصول").fill("ویرایش مدیر اول");
    await field(a,"توضیحات برای همکار").fill("توضیح ذخیره‌نشده");
    await tab(a,"محدودیت سفارش").click();
    await field(a,"حداکثر حجم قابل استفاده (گیگ)").fill("44.5");
    await tab(a,"اطلاعات عمومی").click();
    await field(b,"نام محصول").fill("ویرایش مدیر دوم");
    const latestName = await request(b, productRoute, "PATCH", 200, () => button(b,"ذخیرهٔ اطلاعات").click());
    await tab(b,"تعرفه‌ها").click();
    await field(b,"تومان هر روز").fill("351");
    const latestRate = await request(b, productRoute, "PATCH", 200, () => button(b,"ذخیرهٔ تعرفهٔ پایه").click());
    assert.ok(latestRate.payload.product.version>latestName.payload.product.version);

    let failedReads=0, conflictWrites=0;
    const failOnce=route=>{
      if(route.request().method()==="GET" && failedReads++===0) return route.abort("failed");
      return route.continue();
    };
    await a.route(api+productRoute,failOnce);
    const countWrites = req => {
      if(req.url()===api+productRoute && req.method()==="PATCH") conflictWrites++;
    };
    a.on("request",countWrites);
    await request(a,productRoute,"PATCH",409,()=>button(a,"ذخیرهٔ اطلاعات").click());
    await button(a,"تلاش دوباره برای دریافت آخرین نسخه").waitFor();
    assert.equal(await field(a,"نام محصول").inputValue(),"ویرایش مدیر اول");
    await tab(a,"محدودیت سفارش").click();
    assert.equal(await field(a,"حداکثر حجم قابل استفاده (گیگ)").inputValue(),"44.5");
    await tab(a,"اطلاعات عمومی").click();

    await button(a,"تلاش دوباره برای دریافت آخرین نسخه").click();
    await field(review(a),"انتخاب مقدار نام محصول").waitFor();
    assert.equal(await apply(a).isEnabled(),false);
    assert.match(await review(a).innerText(),/ویرایش مدیر دوم/);
    assert.match(await review(a).innerText(),/۳۵۱/);
    assert.match(await review(a).innerText(),/این تغییر از آخرین نسخه حفظ می‌شود/);
    await field(review(a),"انتخاب مقدار نام محصول").selectOption("latest");
    await a.screenshot({path:path.join(output,"r3-product-conflict.png"),animations:"disabled"});
    await apply(a).click();
    assert.equal(conflictWrites,1,"Applying choices must not submit a PATCH");
    assert.equal(await field(a,"نام محصول").inputValue(),"ویرایش مدیر دوم");
    assert.equal(await field(a,"توضیحات برای همکار").inputValue(),"توضیح ذخیره‌نشده");
    const productSaved=await request(a,productRoute,"PATCH",200,()=>button(a,"ذخیرهٔ اطلاعات").click());
    assert.deepEqual(productSaved.body,{description:"توضیح ذخیره‌نشده",version:latestRate.payload.product.version});
    assert.equal(productSaved.payload.product.price_per_day,351);
    await tab(a,"محدودیت سفارش").click();
    assert.equal(await field(a,"حداکثر حجم قابل استفاده (گیگ)").inputValue(),"44.5");
    await request(a,productRoute,"PATCH",200,()=>button(a,"ذخیرهٔ محدودیت سفارش").click());
    await a.unroute(api+productRoute,failOnce);
    evidence.push({scenario:"تعارض هم‌پوشان و غیرهم‌پوشان محصول، خطای خواندن و تلاش دوباره، حفظ پیش‌نویس میان تب‌ها",passed:true});

    // Adjacent valid 64-bit integers must still require a user choice.
    await b.goto(web+productRoute);
    await tab(b,"تعرفه‌ها").click();
    await field(b,"تومان هر روز").fill("9007199254740992");
    const wideBase=await request(b,productRoute,"PATCH",200,()=>button(b,"ذخیرهٔ تعرفهٔ پایه").click());
    assert.equal(wideBase.payload.product.price_per_day_exact,"9007199254740992");
    await a.goto(web+productRoute);
    await tab(a,"تعرفه‌ها").click();
    assert.equal(await field(a,"تومان هر روز").inputValue(),"9007199254740992");
    await field(a,"تومان هر روز").fill("9007199254740994");
    await field(b,"تومان هر روز").fill("9007199254740993");
    const wideLatest=await request(b,productRoute,"PATCH",200,()=>button(b,"ذخیرهٔ تعرفهٔ پایه").click());
    assert.equal(wideLatest.payload.product.price_per_day_exact,"9007199254740993");
    await request(a,productRoute,"PATCH",409,()=>button(a,"ذخیرهٔ تعرفهٔ پایه").click());
    const wideChoice=field(review(a),"انتخاب مقدار تعرفهٔ پایهٔ هر روز");
    await wideChoice.waitFor();
    assert.equal(await apply(a).isEnabled(),false);
    await wideChoice.selectOption("latest");
    await apply(a).click();
    assert.equal(await field(a,"تومان هر روز").inputValue(),"9007199254740993");
    evidence.push({scenario:"تشخیص تعارض دو نرخ مجاور در بازهٔ کامل ۶۴بیتی",passed:true});

    // One relation can be edited through both product and partner pages.
    await Promise.all([a.goto(web+partnerRoute),b.goto(web+productRoute)]);
    await Promise.all([tab(a,"محصولات و تعرفه‌ها").click(),tab(b,"تعرفه‌ها").click()]);
    const relationA=visibleRelation(a,"partner");
    const relationB=visibleRelation(b,"product");
    await field(relationA,"نرخ اختصاصی هر گیگ (تومان)").fill("0");
    await field(relationB,"نرخ اختصاصی هر روز (تومان)").fill("84");
    const relationRemote=await request(b,relationRoute,"PATCH",200,()=>button(relationB,"ذخیرهٔ تنظیمات").click());
    await request(a,relationRoute,"PATCH",409,()=>button(relationA,"ذخیرهٔ تنظیمات").click());
    await apply(a).waitFor();
    assert.equal(await review(a).getByRole("combobox").count(),0);
    assert.match(await review(a).innerText(),/نرخ اختصاصی هر روز/);
    await apply(a).click();
    assert.equal(await field(relationA,"نرخ اختصاصی هر گیگ (تومان)").inputValue(),"0");
    assert.equal(await field(relationA,"نرخ اختصاصی هر روز (تومان)").inputValue(),"84");
    const nonOverlap=await request(a,relationRoute,"PATCH",200,()=>button(relationA,"ذخیرهٔ تنظیمات").click());
    assert.deepEqual(nonOverlap.body,{version:relationRemote.payload.version,price_per_gb:"0"});
    assert.equal(nonOverlap.payload.price_per_day,84);
    assert.equal(nonOverlap.payload.price_per_gb,0);
    evidence.push({scenario:"رابطهٔ مشترک از هر دو صفحه، ادغام تغییر جداگانه و حفظ نرخ صفر",passed:true});

    await b.goto(web+productRoute);
    await tab(b,"تعرفه‌ها").click();
    await field(relationA,"نرخ اختصاصی هر گیگ (تومان)").fill("27");
    await field(relationB,"نرخ اختصاصی هر گیگ (تومان)").fill("99");
    const overlapRemote=await request(b,relationRoute,"PATCH",200,()=>button(relationB,"ذخیرهٔ تنظیمات").click());
    await request(a,relationRoute,"PATCH",409,()=>button(relationA,"ذخیرهٔ تنظیمات").click());
    const choose=field(review(a),"انتخاب مقدار نرخ اختصاصی هر گیگ");
    await choose.waitFor();
    assert.equal(await apply(a).isEnabled(),false);
    await button(a,"پنهان‌کردن اطلاعات مالی").click();
    await a.waitForFunction(()=>document.documentElement.dataset.privacy==="on");
    assert.equal(await review(a).isVisible(),false);
    const maskedInput=relationA.locator("input").first();
    assert.equal(await maskedInput.inputValue(),"","Hidden draft amount must be absent from the input DOM");
    assert.equal(await relationA.getByText("۹۹",{exact:true}).count(),0,"Latest rate must not appear as DOM text while private");
    await button(a,"نمایش اطلاعات مالی").first().click();
    await choose.waitFor();
    assert.equal(await field(relationA,"نرخ اختصاصی هر گیگ (تومان)").inputValue(),"27");
    await choose.selectOption("draft");
    await apply(a).click();
    const overlap=await request(a,relationRoute,"PATCH",200,()=>button(relationA,"ذخیرهٔ تنظیمات").click());
    assert.deepEqual(overlap.body,{version:overlapRemote.payload.version,price_per_gb:"27"});
    assert.equal(overlap.payload.price_per_gb,27);
    assert.equal(overlap.payload.price_per_day,84);

    // The rates tab on the product page preserves its separately mounted draft too.
    await b.goto(web+productRoute);
    await tab(b,"تعرفه‌ها").click();
    await field(relationB,"نرخ اختصاصی هر گیگ (تومان)").fill("73");
    await button(b,"پنهان‌کردن اطلاعات مالی").click();
    await b.waitForFunction(()=>document.documentElement.dataset.privacy==="on");
    assert.equal(await relationB.locator("input").first().inputValue(),"");
    await button(b,"نمایش اطلاعات مالی").first().click();
    assert.equal(await field(relationB,"نرخ اختصاصی هر گیگ (تومان)").inputValue(),"73");
    evidence.push({scenario:"تعارض هم‌پوشان رابطه، حفظ پیش‌نویس در حریم خصوصی در هر دو صفحه، انتخاب صریح و ذخیرهٔ دوباره",passed:true});

    await Promise.all([a.goto(web+partnerRoute),b.goto(web+partnerRoute)]);
    await field(a,"نام نمایشی (اختیاری)").fill("نام پیشنهادی اول");
    await field(b,"نام نمایشی (اختیاری)").fill("نام ذخیره‌شده دوم");
    await request(b,partnerRoute,"PATCH",200,()=>button(b,"ذخیرهٔ مشخصات").click());
    await request(a,partnerRoute,"PATCH",409,()=>button(a,"ذخیرهٔ مشخصات").click());
    await field(review(a),"انتخاب مقدار نام نمایشی").selectOption("latest");
    await apply(a).click();
    assert.equal(await field(a,"نام نمایشی (اختیاری)").inputValue(),"نام ذخیره‌شده دوم");
    evidence.push({scenario:"همان بازیابی در فرم مشخصات همکار",passed:true});

    // Existing order presets use their own independent record versions.
    await a.goto(web+productRoute);
    await tab(a,"سفارش‌های پیشنهادی").click();
    const createForm=a.getByRole("heading",{name:"افزودن الگو",exact:true});
    const form=a.locator("#product-panel-presets form").filter({has:createForm});
    await field(form,"عنوان الگو").fill("الگوی آزمون تعارض");
    await field(form,"حجم سفارش (گیگ)").fill("3");
    await field(form,"مدت سفارش (روز)").fill("30");
    const presets=productRoute+"/presets";
    const preset=(await request(a,presets,"POST",200,()=>button(form,"افزودن الگو").click())).payload;
    await b.goto(web+productRoute);
    await tab(b,"سفارش‌های پیشنهادی").click();
    const presetForm=page=>page.locator("#product-panel-presets form").filter({has:page.getByRole("heading",{name:"الگوی آزمون تعارض",exact:true})});
    await field(presetForm(a),"مدت سفارش (روز)").fill("45");
    await field(presetForm(b),"مدت سفارش (روز)").fill("60");
    await request(b,presets+"/"+preset.id,"PATCH",200,()=>button(presetForm(b),"ذخیرهٔ الگو").click());
    await request(a,presets+"/"+preset.id,"PATCH",409,()=>button(presetForm(a),"ذخیرهٔ الگو").click());
    await field(review(a),"انتخاب مقدار مدت سفارش").selectOption("draft");
    await apply(a).click();
    const presetSaved=await request(a,presets+"/"+preset.id,"PATCH",200,()=>button(presetForm(a),"ذخیرهٔ الگو").click());
    assert.equal(presetSaved.payload.days,45);
    evidence.push({scenario:"همان بازیابی در الگوی سفارش و نگه‌داری نسخهٔ مستقل",passed:true});
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
  await fs.writeFile(path.join(output,"r3-browser-results.json"), JSON.stringify(evidence,null,2)+"\n");
  console.log(JSON.stringify(evidence,null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
