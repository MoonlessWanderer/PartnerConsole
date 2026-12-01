"use client";

import { FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { api, sessionToken } from "@/lib/api";
import { formatDays, formatGb, formatInt } from "@/lib/format";
import { operationLabels, type ManagedProduct, type PartnerProductRelation, type Permission, type Preset, type ProductSave, type ProductPatch, PAGE_SIZE, changedEditFields, editDifferences, reconcileEdit, type EditChoices, type EditField } from "@/lib/management";
import { Badge, Banner, Button, Field, NumericInput, inputClass } from "@/components/ui";
import { Facts, PageHead } from "@/components/Design";
import { createRelationEditorStore, EditConflictReview, isEditConflict, useEditRecord, ManagementLoading, Pagination, PrivacyGate, ProductBadge, RelationEditor } from "@/components/Management";
import { FluidTabs, usePreferences } from "@/components/Preferences";
import { Modal } from "@/components/Modal";

const tabs=[
  {id:"general",label:"اطلاعات عمومی"},{id:"rates",label:"تعرفه‌ها"},{id:"limits",label:"محدودیت سفارش"},
  {id:"permissions",label:"عملیات مجاز"},{id:"access",label:"دسترسی همکاران"},{id:"presets",label:"سفارش‌های پیشنهادی"},
];

const productFieldGroups = {
  general: [
    {key:"name",label:"نام محصول"},
    {key:"email_domain",label:"دامنهٔ اشتراک‌های جدید"},
    {key:"description",label:"توضیحات برای همکار"},
  ],
  rates: [
    {key:"price_per_gb",label:"تعرفهٔ پایهٔ هر گیگابایت",numbers:true,financial:true},
    {key:"price_per_day",label:"تعرفهٔ پایهٔ هر روز",numbers:true,financial:true},
  ],
  limits: [
    {key:"min_order_gb",label:"حداقل حجم",numbers:true},
    {key:"max_order_gb",label:"حداکثر حجم",numbers:true},
    {key:"min_order_days",label:"حداقل مدت",numbers:true},
    {key:"max_order_days",label:"حداکثر مدت",numbers:true},
  ],
  permissions: (Object.keys(operationLabels) as Permission[]).map(key => ({key,label:operationLabels[key]})),
  access: [{key:"purchase_access",label:"دسترسی پیش‌فرض",labels:{all:"همهٔ همکاران",selected:"همکاران انتخاب‌شده"}}],
  status: [
    {key:"active",label:"فعال‌بودن محصول",labels:{true:"فعال",false:"غیرفعال"}},
    {key:"archived",label:"بایگانی محصول",labels:{true:"بایگانی‌شده",false:"جاری"}},
  ],
} as const;

function productDraft(product: ManagedProduct) {
  return {
    name:product.name, email_domain:product.email_domain, description:product.description || "",
    price_per_gb:product.price_per_gb_exact ?? String(product.price_per_gb),
    price_per_day:product.price_per_day_exact ?? String(product.price_per_day),
    min_order_gb:product.min_order_gb || "", max_order_gb:product.max_order_gb || "",
    min_order_days:product.min_order_days === null ? "" : String(product.min_order_days),
    max_order_days:product.max_order_days === null ? "" : String(product.max_order_days),
    purchase_access:product.purchase_access, active:product.active, archived:product.archived,
    ...Object.fromEntries((Object.keys(operationLabels) as Permission[]).map(key => [key,product[key]])) as Record<Permission,boolean>,
  };
}
type ProductDraft = ReturnType<typeof productDraft>;
type ProductField = keyof ProductDraft;
type ProductSection = keyof typeof productFieldGroups;
const productFields: EditField<ProductField>[] = Object.values(productFieldGroups).flat();
type StatusIntent = Partial<Pick<ProductDraft,"active"|"archived">>;
function scopedProductPatch(changes: Partial<ProductDraft>): ProductPatch {
  const {description,min_order_gb,max_order_gb,min_order_days,max_order_days, ...rest} = changes;
  return {
    ...rest,
    ...(description !== undefined ? {description:description.trim() || null} : {}),
    ...(min_order_gb !== undefined ? {min_order_gb:min_order_gb.trim() || null} : {}),
    ...(max_order_gb !== undefined ? {max_order_gb:max_order_gb.trim() || null} : {}),
    ...(min_order_days !== undefined ? {min_order_days:min_order_days === "" ? null : Number(min_order_days)} : {}),
    ...(max_order_days !== undefined ? {max_order_days:max_order_days === "" ? null : Number(max_order_days)} : {}),
  };
}

const presetDraft = (preset?: Preset) => ({
  title:preset?.title || "", traffic_cap_gb:preset?.traffic_cap_gb || "", days:preset ? String(preset.days) : "",
  sort_order:String(preset?.sort_order ?? 0), active:preset?.active ?? true,
});
type PresetField = keyof ReturnType<typeof presetDraft>;
const presetFields: EditField<PresetField>[] = [
  {key:"title",label:"عنوان الگو"},{key:"traffic_cap_gb",label:"حجم سفارش",numbers:true},
  {key:"days",label:"مدت سفارش",numbers:true},{key:"sort_order",label:"ترتیب نمایش",numbers:true},
  {key:"active",label:"فعال‌بودن الگو"},
];

function PresetEditor({productId,preset,onSaved,onDeleted}:{productId:number;preset?:Preset;onSaved:(p:Preset)=>void;onDeleted:(id:number)=>void}){
  const [record,setRecord]=useState(preset);
  const [draft,setDraft]=useState(() => presetDraft(preset));
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const locked=useRef(false);
  const path=`/admin/products/${productId}/presets`;
  const reviewSession = useRef(sessionToken());
  const review = useEditRecord(async session => {
    const product = await api<ManagedProduct>(`/admin/products/${productId}`,{reviewSession:session});
    const latest = product.presets.find(preset => preset.id === record?.id);
    if (!latest) throw new Error("الگوی سفارش در نسخهٔ تازه پیدا نشد.");
    return latest;
  });
  const blocked = pending || review.active;
  function applyLatest(latest: Preset, choices: EditChoices<PresetField>) {
    setDraft(reconcileEdit(presetDraft(record),draft,presetDraft(latest),presetFields,choices));
    setRecord(latest);
    onSaved(latest);
    review.clear();
    setNotice("انتخاب‌ها در فرم اعمال شد. برای ثبت پیش‌نویس، الگو را دوباره ذخیره کنید.");
  }
  async function save(e:FormEvent) {
    e.preventDefault();
    if (locked.current || review.active) return;
    const changes = changedEditFields(presetDraft(record),draft,presetFields);
    const body = record ? {
      ...changes, version:record.version,
      ...(changes.days === undefined ? {} : {days:Number(changes.days)}),
      ...(changes.sort_order === undefined ? {} : {sort_order:Number(changes.sort_order)}),
    } : {...draft, days:Number(draft.days), sort_order:Number(draft.sort_order)};
    if (record && !Object.keys(changes).length) return;
    locked.current=true;setPending(true);setError("");setNotice("");
    try {
      const result=await api<Preset>(record?path+"/"+record.id:path,{method:record?"PATCH":"POST",body,reviewSession:reviewSession.current});
      onSaved(result);
      if(record)setRecord(result);
      setDraft(presetDraft(record ? result : undefined));
      setNotice(record?"الگو ذخیره شد.":"الگوی جدید ثبت شد.");
    } catch(err) {
      if (isEditConflict(err)) void review.load(err.message);
      else setError(err instanceof Error?err.message:"ذخیرهٔ الگو ناموفق بود.");
    } finally {locked.current=false;setPending(false);}
  }
  async function remove(){
    if(!record||locked.current||review.active)return;
    locked.current=true;setPending(true);setError("");
    try{
      await api(path+"/"+record.id+"?"+new URLSearchParams({version:String(record.version)}),{method:"DELETE",reviewSession:reviewSession.current});
      onDeleted(record.id);setConfirm(false);
    } catch(err) {
      if (isEditConflict(err)) {setConfirm(false);void review.load(err.message);}
      else setError(err instanceof Error?err.message:"حذف الگو ناموفق بود.");
    } finally {locked.current=false;setPending(false);}
  }
  return <form className="pc-card pc-form-card" onSubmit={save}>
    <div className="flex items-center justify-between flex-wrap gap-2"><h3 className="pc-section-title">{record?record.title:"افزودن الگو"}</h3>{record&&<Badge tone={record.active?"ok":"slate"}>{record.active?"فعال":"غیرفعال"}</Badge>}</div>
    <fieldset className="space-y-3" disabled={blocked}>
      <Field label="عنوان الگو"><input className={inputClass} required maxLength={120} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="حجم سفارش (گیگ)"><NumericInput className={inputClass} min="1" max="1000000" step="0.000001" required value={draft.traffic_cap_gb} onChange={e=>setDraft({...draft,traffic_cap_gb:e.target.value})}/></Field>
        <Field label="مدت سفارش (روز)"><NumericInput className={inputClass} min="1" max="3650" step="1" required value={draft.days} onChange={e=>setDraft({...draft,days:e.target.value})}/></Field>
        <Field label="ترتیب نمایش"><NumericInput className={inputClass} min="0" max="2147483647" step="1" required value={draft.sort_order} onChange={e=>setDraft({...draft,sort_order:e.target.value})}/></Field>
        <label className="flex gap-3 items-center py-2"><input type="checkbox" checked={draft.active} onChange={e=>setDraft({...draft,active:e.target.checked})}/>فعال برای نمایش</label>
      </div>
    </fieldset>
    {error&&!confirm&&<Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {review.review && <EditConflictReview review={review.review} retry={review.retry}
      compare={latest => editDifferences(presetDraft(record),draft,presetDraft(latest),presetFields)} apply={applyLatest}/>}
    <div className="flex gap-2 flex-wrap"><Button disabled={blocked} type="submit">{record?"ذخیرهٔ الگو":"افزودن الگو"}</Button>{record&&<Button tone="danger" disabled={blocked} onClick={()=>setConfirm(true)}>حذف الگو</Button>}</div>
    {confirm&&<Modal title="حذف الگوی سفارش" error={error} onClose={()=>{if(!pending)setConfirm(false);}}>
      <p>این کار فقط الگوی پیشنهادی را حذف می‌کند و روی سفارش‌های ثبت‌شده اثر ندارد.</p>
      <div className="flex gap-2 mt-4"><Button tone="danger" disabled={blocked} onClick={remove}>حذف</Button><Button tone="ghost" disabled={blocked} onClick={()=>setConfirm(false)}>انصراف</Button></div>
    </Modal>}
  </form>;
}

function DetailForm({initial,back}:{initial:ManagedProduct;back:string}){
  const route="/admin/products/"+initial.id;
  const [product,setProduct]=useState(initial);
  const [tab,setTab]=useState("general");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [warnings,setWarnings]=useState<string[]>([]);
  const [pending,setPending]=useState(false);
  const inFlight=useRef(false);
  const {privacy}=usePreferences();
  const [draft,setDraft] = useState(() => productDraft(initial));
  const [limitError,setLimitError]=useState<{field:string;message:string}|null>(null);
  const [relationPage,setRelationPage]=useState(1);
  const [relationInput,setRelationInput]=useState("");
  const [relationQuery,setRelationQuery]=useState("");
  const [relationStatus,setRelationStatus]=useState("all");
  const [relationDrafts]=useState(createRelationEditorStore);
  type RelationPage={items:PartnerProductRelation[];total:number};
  const [relationResponse,setRelationResponse]=useState<{key:string;data?:RelationPage;error?:string}>();
  const [presets,setPresets]=useState(initial.presets||[]);
  const [confirm,setConfirm]=useState<"archive"|"restore"|"disable"|"enable"|"reviewed"|null>(null);
  const reviewSession = useRef(sessionToken());
  const review = useEditRecord(session => api<ManagedProduct>(route,{reviewSession:session}));
  const baseline = productDraft(product);
  const statusDraft = changedEditFields(baseline,draft,productFieldGroups.status);
  const statusDraftDirty = Object.keys(statusDraft).length > 0;
  const blocked = pending || review.active;
  const relationMode=tab==="access"?"access":tab==="rates"&&!privacy?"rates":null;
  const relationRequest=route+"/partners?"+new URLSearchParams({q:relationQuery,status:relationStatus,
    limit:String(PAGE_SIZE),offset:String((relationPage-1)*PAGE_SIZE)});
  const relationKey=relationMode ? relationMode+":"+relationRequest : "";
  const currentRelations=relationResponse?.key===relationKey?relationResponse:undefined;
  const relationPageCount=Math.max(1,Math.ceil((currentRelations?.data?.total??0)/PAGE_SIZE));
  useEffect(()=>{
    if(!relationKey)return;
    let alive=true;
    api<RelationPage>(relationRequest).then(data=>{if(alive)setRelationResponse({key:relationKey,data});})
      .catch(err=>{if(alive)setRelationResponse({key:relationKey,error:err.message});});
    return()=>{alive=false;};
  },[relationKey,relationRequest]);
  useEffect(()=>{
    if(currentRelations?.data&&relationPage>relationPageCount)setRelationPage(relationPageCount);
  },[currentRelations?.data,relationPage,relationPageCount]);

  function updateField<K extends ProductField>(field: K, value: ProductDraft[K]) {
    setDraft(previous => ({...previous, [field]:value}));
  }

  function installProduct(latest: ManagedProduct) {
    setProduct(latest);
  }

  async function save(section: ProductSection, intent?: StatusIntent) {
    if (inFlight.current || review.active || (section === "rates" && privacy)) return;
    const attempted = intent ? {...draft, active:baseline.active, archived:baseline.archived, ...intent} : draft;
    const fields = productFieldGroups[section];
    const changes = changedEditFields(baseline,attempted,fields);
    if (Object.keys(changes).length === 0) {
      setConfirm(null);
      return;
    }
    inFlight.current=true;setPending(true);setError("");setNotice("");setWarnings([]);
    try {
      const data=await api<ProductSave>(route,{method:"PATCH",body:{...scopedProductPatch(changes),version:product.version},reviewSession:reviewSession.current});
      const latest = productDraft(data.product);
      const keep = changedEditFields(baseline,draft,productFields.filter(field => !fields.some(active => active.key === field.key)));
      setDraft({...latest,...keep});
      installProduct(data.product);
      setWarnings(data.warnings||[]);setNotice("تغییرات همین بخش ذخیره شد.");
      setConfirm(null);
    } catch (err) {
      if (isEditConflict(err)) {
        setDraft(attempted);
        setConfirm(null);
        void review.load(err.message);
      } else {
        setError(err instanceof Error?err.message:"ذخیرهٔ تنظیمات ناموفق بود.");
      }
    } finally {inFlight.current=false;setPending(false);}
  }

  function applyLatest(latest: ManagedProduct, choices: EditChoices<ProductField>) {
    setDraft(reconcileEdit(baseline,draft,productDraft(latest),productFields,choices));
    installProduct(latest);
    review.clear();
    setNotice("انتخاب‌ها در فرم اعمال شد. برای ثبت پیش‌نویس، بخش مورد نظر را ذخیره کنید.");
  }

  function updatePreset(value:Preset){setPresets(old=>old.some(p=>p.id===value.id)?old.map(p=>p.id===value.id?value:p):[...old,value]);}
  const formSubmit=(section: ProductSection)=>(e:FormEvent)=>{e.preventDefault();void save(section);};

  function saveLimits(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    setLimitError(null);
    const {min_order_gb:volMin,max_order_gb:volMax,min_order_days:dayMin,max_order_days:dayMax} = draft;
    const issue=volMin!==""&&volMax!==""&&Number(volMin)>Number(volMax)?{field:"max_order_gb",message:"حداکثر حجم نباید از حداقل کمتر باشد."}:
      dayMin!==""&&dayMax!==""&&Number(dayMin)>Number(dayMax)?{field:"max_order_days",message:"حداکثر مدت نباید از حداقل کمتر باشد."}:null;
    if(issue){
      setLimitError(issue);
      event.currentTarget.querySelector<HTMLInputElement>(`#limit-${issue.field}`)?.focus();
      return;
    }
    void save("limits");
  }

  function relationList(mode:"rates"|"access"){
    const data=currentRelations?.data;
    return <div className="space-y-4">
      <form className="pc-card flex flex-wrap items-end gap-3" role="search" onSubmit={e=>{e.preventDefault();setRelationQuery(relationInput.trim());setRelationPage(1);}}>
        <div className="grow min-w-0"><Field label="جست‌وجوی همکار"><input className={inputClass} maxLength={120} placeholder="نام یا نام کاربری" value={relationInput} onChange={e=>setRelationInput(e.target.value)}/></Field></div>
        <Field label="وضعیت همکار"><select className={inputClass} value={relationStatus} onChange={e=>{setRelationStatus(e.target.value);setRelationPage(1);}}><option value="all">همه</option><option value="active">فعال</option><option value="paused">فروش متوقف</option><option value="banned">حساب مسدود</option></select></Field>
        <Button type="submit" tone="ghost">جست‌وجو</Button>
        {(relationQuery||relationStatus!=="all")&&<Button type="button" tone="ghost" onClick={()=>{setRelationInput("");setRelationQuery("");setRelationStatus("all");setRelationPage(1);}}>پاک‌کردن</Button>}
      </form>
      {currentRelations?.error?<Banner>{currentRelations.error}</Banner>:!data||relationPage>relationPageCount?<ManagementLoading label="در حال دریافت همکاران…"/>:
        !data.items.length?<p className="pc-card pc-quiet">{relationQuery||relationStatus!=="all"?"همکاری مطابق فیلتر پیدا نشد.":"همکاری برای تنظیم دسترسی یا تعرفه وجود ندارد."}</p>:<>
          <div className="pc-grid-two">{data.items.map(row=><RelationEditor key={row.partner_id} productId={product.id} relation={row} mode={mode}
            drafts={relationDrafts} baseProduct={product} title={<>{row.display_name&&<>{row.display_name} · </>}<bdi dir="ltr">{row.username}</bdi></>}/>)}</div>
          <Pagination current={relationPage} pages={relationPageCount} total={data.total} onChange={setRelationPage}/>
        </>}
    </div>;
  }
  return <div className="space-y-4">
    <PageHead title={product.name} description="تنظیمات محصول" back={{href:back,label:"محصولات"}} action={<ProductBadge product={product}/>}/>
    <FluidTabs items={tabs} value={tab} onChange={setTab} idPrefix="product"/>
    {error&&!confirm&&<Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {warnings.map(w=><Banner key={w} tone="warn">{w}</Banner>)}
    {review.review && <EditConflictReview review={review.review} retry={review.retry}
      compare={latest => editDifferences(baseline,draft,productDraft(latest),productFields)} apply={applyLatest}/>}
    <div id="product-panel-general" hidden={tab!=="general"} role="tabpanel" aria-labelledby="product-tab-general">
      <div className="pc-grid-two">
        <form className="pc-card pc-form-card" onSubmit={formSubmit("general")}>
          <h2 className="pc-section-title">اطلاعات عمومی</h2>
          <fieldset className="space-y-3" disabled={blocked}>
            <Field label="نام محصول"><input className={inputClass} required maxLength={120} value={draft.name} onChange={e=>updateField("name",e.target.value)}/></Field>
            <Field label="دامنهٔ اشتراک‌های جدید"><input className={inputClass} required maxLength={200} dir="ltr" value={draft.email_domain} onChange={e=>updateField("email_domain",e.target.value)}/></Field>
            <p className="pc-quiet">اشتراک‌های قدیمی هویت قبلی خود را حفظ می‌کنند. دامنهٔ جدید فقط برای ساخت اشتراک جدید است.</p>
            <Field label="توضیحات برای همکار"><textarea className={inputClass} rows={4} maxLength={4000} value={draft.description} onChange={e=>updateField("description",e.target.value)}/></Field>
          </fieldset>
          <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked}>ذخیرهٔ اطلاعات</Button>
        </form>
        <section className="pc-card space-y-3">
          <h2 className="pc-section-title">اتصال محصول</h2>
          <Facts rows={[["پنل",product.panel_name||"—"],["شناسهٔ پلن",formatInt(product.plan_id)],["وضعیت",<ProductBadge product={product}/>]]}/>
          <p className="pc-quiet">اتصال پنل و پلن ثابت است. بایگانی شناسه، اعتبار، اشتراک و سوابق محصول را نگه می‌دارد.</p>
          <div className="flex gap-2 flex-wrap">
            {statusDraftDirty&&<Button tone="ghost" disabled={blocked} onClick={()=>setConfirm("reviewed")}>بررسی دوبارهٔ تغییر وضعیت</Button>}
            {!product.archived&&<Button tone="ghost" disabled={blocked} onClick={()=>setConfirm(product.active?"disable":"enable")}>{product.active?"غیرفعال کردن":"فعال کردن"}</Button>}
            <Button tone={product.archived?"ghost":"danger"} disabled={blocked} onClick={()=>setConfirm(product.archived?"restore":"archive")}>{product.archived?"بازگردانی محصول":"بایگانی محصول"}</Button>
          </div>
        </section>
      </div>
    </div>
    <div id="product-panel-rates" hidden={tab!=="rates"} role="tabpanel" aria-labelledby="product-tab-rates" className="space-y-4">
      <PrivacyGate><form className="pc-card pc-form-card" onSubmit={formSubmit("rates")}>
        <h2 className="pc-section-title">تعرفهٔ پایه</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="تومان هر گیگابایت"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" required disabled={blocked} value={privacy?"":draft.price_per_gb} onChange={e=>updateField("price_per_gb",e.target.value)}/></Field>
          <Field label="تومان هر روز"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" required disabled={blocked} value={privacy?"":draft.price_per_day} onChange={e=>updateField("price_per_day",e.target.value)}/></Field>
        </div>
        <p className="pc-quiet">تعرفهٔ پایه در صورت ارث‌بری استفاده می‌شود. نرخ اختصاصی صفر معتبر است.</p>
        <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked||privacy}>ذخیرهٔ تعرفهٔ پایه</Button>
      </form>
      <h2 className="pc-section-title mt-4">تعرفهٔ اختصاصی همکاران</h2>
      {relationMode==="rates"&&relationList("rates")}</PrivacyGate>
    </div>
    <div id="product-panel-limits" hidden={tab!=="limits"} role="tabpanel" aria-labelledby="product-tab-limits">
      <form className="pc-card pc-form-card" onSubmit={saveLimits}>
        <h2 className="pc-section-title">محدودیت سفارش و تمدید</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(["min_order_gb","max_order_gb","min_order_days","max_order_days"] as const).map((key,i)=><Field key={key} label={["حداقل حجم قابل استفاده (گیگ)","حداکثر حجم قابل استفاده (گیگ)","حداقل مدت (روز)","حداکثر مدت (روز)"][i]}><NumericInput className={inputClass} id={"limit-"+key} placeholder="بدون محدودیت اضافه" disabled={blocked} min={key.endsWith("_gb")?"0.000001":"1"} max={key.endsWith("_gb")?"1000000":"3650"} step={key.endsWith("_gb")?"0.000001":"1"} value={draft[key]} aria-invalid={limitError?.field===key} aria-describedby={limitError?.field===key?"limit-error":undefined} onChange={e=>{setLimitError(null);updateField(key,e.target.value);}}/></Field>)}
        </div>
        {limitError&&<div id="limit-error"><Banner>{limitError.message}</Banner></div>}
        <Banner tone="warn">در تمدید، این حدود تنها بر بُعد افزوده‌شده و باقیماندهٔ پس از عملیات اعمال می‌شوند. مقدار خالی یعنی بدون محدودیت تجاری اضافه؛ حدود فنی همچنان برقرار است.</Banner>
        <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked}>ذخیرهٔ محدودیت سفارش</Button>
      </form>
    </div>
    <div id="product-panel-permissions" hidden={tab!=="permissions"} role="tabpanel" aria-labelledby="product-tab-permissions">
      <form className="pc-card pc-form-card" onSubmit={formSubmit("permissions")}>
        <h2 className="pc-section-title">عملیات قابل ارائه</h2>
        <p className="pc-quiet">هر عملیات مستقل است؛ درخواست ترکیبی به مجوز هر دو جزء نیاز دارد.</p>
        <fieldset className="divide-y divide-[var(--pc-border)]" disabled={blocked}>{(Object.keys(operationLabels) as Permission[]).map(key=><label key={key} className="flex justify-between items-center gap-3 py-3"><span>{operationLabels[key]}</span><input className="h-5 w-5" type="checkbox" checked={draft[key]} onChange={e=>updateField(key,e.target.checked)}/></label>)}</fieldset>
        <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked}>ذخیرهٔ عملیات مجاز</Button>
      </form>
    </div>
    <div id="product-panel-access" hidden={tab!=="access"} role="tabpanel" aria-labelledby="product-tab-access" className="space-y-4">
      <form className="pc-card pc-form-card" onSubmit={formSubmit("access")}>
        <h2 className="pc-section-title">سیاست دسترسی خرید جدید</h2>
        <Field label="دسترسی پیش‌فرض"><select className={inputClass} value={draft.purchase_access} disabled={blocked} onChange={e=>updateField("purchase_access",e.target.value as ProductDraft["purchase_access"])}><option value="all">همهٔ همکاران</option><option value="selected">همکاران انتخاب‌شده</option></select></Field>
        <p className="pc-quiet">لغو خرید جدید، دارایی، اشتراک یا سوابق قبلی را حذف نمی‌کند. استثناهای زیر در هر دو صفحهٔ محصول و همکار یکسان هستند.</p>
        <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked}>ذخیرهٔ سیاست</Button>
      </form>
      {relationMode==="access"&&relationList("access")}
    </div>
    <div id="product-panel-presets" hidden={tab!=="presets"} role="tabpanel" aria-labelledby="product-tab-presets" className="space-y-4">
      <section className="pc-card space-y-2"><h2 className="pc-section-title">سفارش‌های پیشنهادی</h2><p className="pc-quiet">هر الگو تنها فرم سفارش را پر می‌کند. ثبت خرید به بررسی محدودیت‌ها و رضایت مالی نیاز دارد.</p></section>
      <div className="pc-grid-two">
        {[...presets].sort((a,b)=>a.sort_order-b.sort_order||a.id-b.id).map(p=><PresetEditor key={p.id} productId={product.id} preset={p} onSaved={updatePreset} onDeleted={id=>setPresets(old=>old.filter(p=>p.id!==id))}/>)}
        <PresetEditor productId={product.id} onSaved={updatePreset} onDeleted={()=>{}}/>
      </div>
    </div>
    {confirm&&<Modal title={confirm==="reviewed"?"بررسی دوبارهٔ تغییر وضعیت":confirm==="archive"?"بایگانی محصول":confirm==="restore"?"بازگردانی محصول":confirm==="disable"?"غیرفعال کردن محصول":"فعال کردن محصول"} error={error} onClose={()=>{if(!pending)setConfirm(null);}}>
      <Banner tone="warn">{confirm==="reviewed"?`وضعیت پس از ثبت: ${draft.archived?"بایگانی":draft.active?"فعال":"غیرفعال"}. اعتبار و اشتراک‌های قبلی باقی می‌مانند.`:confirm==="restore"?"محصول از بایگانی خارج می‌شود و برای بررسی مجدد فعال‌سازی، غیرفعال خواهد بود.":confirm==="enable"?"پذیرش سفارش جدید مشروط به دسترسی، مجوز و محدودیت‌های محصول است.":"ساخت اشتراک جدید بسته می‌شود؛ اعتبار و اشتراک‌های قبلی طبق مجوزهای عملیات باقی می‌مانند."}</Banner>
      <div className="flex flex-wrap gap-2 mt-4"><Button tone={confirm==="archive"||confirm==="disable"?"danger":"primary"} disabled={blocked} onClick={()=>void save("status", confirm==="reviewed" ? statusDraft : confirm==="archive" ? {archived:true} : confirm==="restore" ? {archived:false,active:false} : {active:confirm==="enable"})}>تأیید و اعمال</Button><Button tone="ghost" disabled={blocked} onClick={()=>setConfirm(null)}>انصراف</Button></div>
    </Modal>}
  </div>;
}

function ProductDetail(){
  const {id}=useParams<{id:string}>();
  const params=useSearchParams();
  const back="/admin/products"+(params.size?"?"+params.toString():"");
  const [product,setProduct]=useState<ManagedProduct|null>(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    let alive=true;setProduct(null);setError("");
    api<ManagedProduct>("/admin/products/"+id).then(p=>{if(alive)setProduct(p);}).catch(err=>{if(alive)setError(err.message);});
    return()=>{alive=false;};
  },[id]);
  return product?<DetailForm key={product.id} initial={product} back={back}/>:<div className="space-y-4"><PageHead title="محصول" back={{href:back,label:"محصولات"}}/>{error?<Banner>{error}</Banner>:<ManagementLoading label="در حال دریافت محصول…"/>}</div>;
}
export default function ProductDetailPage(){return <Suspense fallback={<ManagementLoading label="در حال بارگیری محصول…"/>}><ProductDetail/></Suspense>;}
