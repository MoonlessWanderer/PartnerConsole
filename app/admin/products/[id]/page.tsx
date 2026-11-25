"use client";

import { FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { formatDays, formatGb, formatInt } from "@/lib/format";
import { operationLabels, type ManagedProduct, type PartnerProductRelation, type Permission, type Preset, type ProductSave } from "@/lib/management";
import { Badge, Banner, Button, Field, inputClass } from "@/components/ui";
import { Facts, PageHead } from "@/components/Design";
import { ManagementLoading, PrivacyGate, ProductBadge, RelationEditor } from "@/components/Management";
import { FluidTabs, usePreferences } from "@/components/Preferences";
import { Modal } from "@/components/Modal";

const tabs=[
  {id:"general",label:"اطلاعات عمومی"},{id:"rates",label:"تعرفه‌ها"},{id:"limits",label:"محدودیت سفارش"},
  {id:"permissions",label:"عملیات مجاز"},{id:"access",label:"دسترسی همکاران"},{id:"presets",label:"سفارش‌های پیشنهادی"},
];

function PresetEditor({productId,preset,onSaved,onDeleted}:{productId:number;preset?:Preset;onSaved:(p:Preset)=>void;onDeleted:(id:number)=>void}){
  const [title,setTitle]=useState(preset?.title||"");
  const [gb,setGb]=useState(preset?.traffic_cap_gb||"");
  const [days,setDays]=useState(preset?String(preset.days):"");
  const [order,setOrder]=useState(String(preset?.sort_order??0));
  const [active,setActive]=useState(preset?.active??true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const locked=useRef(false);
  const path=`/admin/products/${productId}/presets`;
  async function save(e:FormEvent) {
    e.preventDefault(); if(locked.current)return;
    locked.current=true;setPending(true);setError("");setNotice("");
    try {
      const body={title:title.trim(),traffic_cap_gb:gb,days:Number(days),sort_order:Number(order),active,...(preset?{version:preset.version}:{})};
      const result=await api<Preset>(preset?path+"/"+preset.id:path,{method:preset?"PATCH":"POST",body});
      onSaved(result);setNotice(preset?"الگو ذخیره شد.":"الگوی جدید ثبت شد.");
      if(!preset){setTitle("");setGb("");setDays("");setOrder("0");setActive(true);}
    }catch(err){setError(err instanceof Error?err.message:"ذخیرهٔ الگو ناموفق بود.");}
    finally{locked.current=false;setPending(false);}
  }
  async function remove(){
    if(!preset||locked.current)return;
    locked.current=true;setPending(true);setError("");
    try{await api(path+"/"+preset.id+"?"+new URLSearchParams({version:String(preset.version)}),{method:"DELETE"});onDeleted(preset.id);setConfirm(false);}
    catch(err){setError(err instanceof Error?err.message:"حذف الگو ناموفق بود.");}
    finally{locked.current=false;setPending(false);}
  }
  return <form className="pc-card pc-form-card" onSubmit={save}>
    <div className="flex items-center justify-between flex-wrap gap-2"><h3 className="pc-section-title">{preset?preset.title:"افزودن الگو"}</h3>{preset&&<Badge tone={preset.active?"ok":"slate"}>{preset.active?"فعال":"غیرفعال"}</Badge>}</div>
    <fieldset className="space-y-3" disabled={pending}>
      <Field label="عنوان الگو"><input className={inputClass} required value={title} onChange={e=>setTitle(e.target.value)}/></Field>
      <div className="pc-form-pair">
        <Field label="حجم سفارش (گیگ)"><input className={inputClass} min="1" step="0.000001" type="number" required value={gb} onChange={e=>setGb(e.target.value)}/></Field>
        <Field label="مدت سفارش (روز)"><input className={inputClass} min="1" step="1" type="number" required value={days} onChange={e=>setDays(e.target.value)}/></Field>
        <Field label="ترتیب نمایش"><input className={inputClass} min="0" step="1" type="number" required value={order} onChange={e=>setOrder(e.target.value)}/></Field>
        <label className="flex gap-3 items-center py-2"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/>فعال برای نمایش</label>
      </div>
    </fieldset>
    {error&&!confirm&&<Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    <div className="flex gap-2 flex-wrap"><Button disabled={pending} type="submit">{preset?"ذخیرهٔ الگو":"افزودن الگو"}</Button>{preset&&<Button tone="danger" disabled={pending} onClick={()=>setConfirm(true)}>حذف الگو</Button>}</div>
    {confirm&&<Modal title="حذف الگوی سفارش" error={error} onClose={()=>{if(!pending)setConfirm(false);}}>
      <p>این کار فقط الگوی پیشنهادی را حذف می‌کند و روی سفارش‌های ثبت‌شده اثر ندارد.</p>
      <div className="flex gap-2 mt-4"><Button tone="danger" disabled={pending} onClick={remove}>حذف</Button><Button tone="ghost" disabled={pending} onClick={()=>setConfirm(false)}>انصراف</Button></div>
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
  const [general,setGeneral]=useState({name:initial.name,email_domain:initial.email_domain,description:initial.description||""});
  const [rates,setRates]=useState({price_per_gb:String(initial.price_per_gb),price_per_day:String(initial.price_per_day)});
  const [limits,setLimits]=useState({min_order_gb:initial.min_order_gb||"",max_order_gb:initial.max_order_gb||"",min_order_days:initial.min_order_days==null?"":String(initial.min_order_days),max_order_days:initial.max_order_days==null?"":String(initial.max_order_days)});
  const [permissions,setPermissions]=useState(()=>Object.fromEntries((Object.keys(operationLabels) as Permission[]).map(key=>[key,initial[key]])) as Record<Permission,boolean>);
  const [access,setAccess]=useState(initial.purchase_access);
  const [relations,setRelations]=useState<PartnerProductRelation[]|null>(null);
  const [relationError,setRelationError]=useState("");
  const [presets,setPresets]=useState(initial.presets||[]);
  const [confirm,setConfirm]=useState<"archive"|"restore"|"disable"|"enable"|null>(null);
  useEffect(()=>{
    let alive=true;
    api<{items:PartnerProductRelation[]}>(route+"/partners").then(data=>{if(alive)setRelations(data.items);}).catch(err=>{if(alive)setRelationError(err.message);});
    return()=>{alive=false;};
  },[route]);
  async function save(body:Partial<ManagedProduct>,section:string){
    if(inFlight.current||(section==="rates"&&privacy))return;
    inFlight.current=true;setPending(true);setError("");setNotice("");setWarnings([]);
    try {
      const data=await api<ProductSave>(route,{method:"PATCH",body:{...body,version:product.version}});
      const p=data.product;
      setProduct(p);setWarnings(data.warnings||[]);setNotice("تغییرات همین بخش ذخیره شد.");
      if(section==="general")setGeneral({name:p.name,email_domain:p.email_domain,description:p.description||""});
      if(section==="rates")setRates({price_per_gb:String(p.price_per_gb),price_per_day:String(p.price_per_day)});
      if(section==="access")setAccess(p.purchase_access);
      setRelations(old=>old?.map(r=>({...r,effective_price_per_gb:r.price_per_gb??p.price_per_gb,
        effective_price_per_day:r.price_per_day??p.price_per_day,effective_purchase_allowed:r.purchase_allowed??(p.purchase_access==="all")}))??null);
      setConfirm(null);
    } catch(err){setError(err instanceof Error?err.message:"ذخیرهٔ تنظیمات ناموفق بود.");}
    finally{inFlight.current=false;setPending(false);}
  }
  function updateRelation(value:PartnerProductRelation){setRelations(old=>old?.map(r=>r.partner_id===value.partner_id?value:r)??null);}
  function updatePreset(value:Preset){setPresets(old=>old.some(p=>p.id===value.id)?old.map(p=>p.id===value.id?value:p):[...old,value]);}
  const formSubmit=(handler:()=>Promise<void>)=>(e:FormEvent)=>{e.preventDefault();void handler();};
  const inputLimit=(s:string)=>s.trim()===""?null:s.trim();

  function relationList(mode:"rates"|"access"){
    return relationError?<Banner>{relationError}</Banner>:relations===null?<ManagementLoading label="در حال دریافت همکاران…"/>:
      !relations.length?<p className="pc-card pc-quiet">همکاری برای تنظیم دسترسی یا تعرفه وجود ندارد.</p>:<div className="pc-grid-two">{relations.map(row=><RelationEditor key={row.partner_id} productId={product.id} relation={row} mode={mode} onSaved={updateRelation} title={<>{row.display_name&&<>{row.display_name} · </>}<bdi dir="ltr">{row.username}</bdi></>}/>)}</div>;
  }
  return <div className="space-y-4">
    <PageHead title={product.name} description="تنظیمات محصول" back={{href:back,label:"محصولات"}} action={<ProductBadge product={product}/>}/>
    <FluidTabs items={tabs} value={tab} onChange={setTab}/>
    {error&&!confirm&&<Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {warnings.map(w=><Banner key={w} tone="warn">{w}</Banner>)}
    <div hidden={tab!=="general"} role="tabpanel" aria-label="اطلاعات عمومی">
      <div className="pc-grid-two">
        <form className="pc-card pc-form-card" onSubmit={formSubmit(()=>save({...general,description:general.description.trim()||null},"general"))}>
          <h2 className="pc-section-title">اطلاعات عمومی</h2>
          <fieldset className="space-y-3" disabled={pending}>
            <Field label="نام محصول"><input className={inputClass} required value={general.name} onChange={e=>setGeneral({...general,name:e.target.value})}/></Field>
            <Field label="دامنهٔ اشتراک‌های جدید"><input className={inputClass} required dir="ltr" value={general.email_domain} onChange={e=>setGeneral({...general,email_domain:e.target.value})}/></Field>
            <p className="pc-quiet">اشتراک‌های قدیمی هویت قبلی خود را حفظ می‌کنند. دامنهٔ جدید فقط برای ساخت اشتراک جدید است.</p>
            <Field label="توضیحات برای همکار"><textarea className={inputClass} rows={4} value={general.description} onChange={e=>setGeneral({...general,description:e.target.value})}/></Field>
          </fieldset>
          <Button type="submit" disabled={pending}>ذخیرهٔ اطلاعات</Button>
        </form>
        <section className="pc-card space-y-3">
          <h2 className="pc-section-title">اتصال محصول</h2>
          <Facts rows={[["پنل",product.panel_name||"—"],["شناسهٔ پلن",formatInt(product.plan_id)],["وضعیت",<ProductBadge product={product}/>]]}/>
          <p className="pc-quiet">اتصال پنل و پلن ثابت است. بایگانی شناسه، اعتبار، اشتراک و سوابق محصول را نگه می‌دارد.</p>
          <div className="flex gap-2 flex-wrap">
            {!product.archived&&<Button tone="ghost" disabled={pending} onClick={()=>setConfirm(product.active?"disable":"enable")}>{product.active?"غیرفعال کردن":"فعال کردن"}</Button>}
            <Button tone={product.archived?"ghost":"danger"} disabled={pending} onClick={()=>setConfirm(product.archived?"restore":"archive")}>{product.archived?"بازگردانی محصول":"بایگانی محصول"}</Button>
          </div>
        </section>
      </div>
    </div>
    <div hidden={tab!=="rates"} role="tabpanel" aria-label="تعرفه‌ها" className="space-y-4">
      <PrivacyGate><form className="pc-card pc-form-card" onSubmit={formSubmit(()=>save({price_per_gb:Number(rates.price_per_gb),price_per_day:Number(rates.price_per_day)},"rates"))}>
        <h2 className="pc-section-title">تعرفهٔ پایه</h2>
        <div className="pc-form-pair">
          <Field label="تومان هر گیگابایت"><input className={inputClass+" pc-financial-input"} type="number" min="0" step="1" required value={rates.price_per_gb} onChange={e=>setRates({...rates,price_per_gb:e.target.value})}/></Field>
          <Field label="تومان هر روز"><input className={inputClass+" pc-financial-input"} type="number" min="0" step="1" required value={rates.price_per_day} onChange={e=>setRates({...rates,price_per_day:e.target.value})}/></Field>
        </div>
        <p className="pc-quiet">تعرفهٔ پایه در صورت ارث‌بری استفاده می‌شود. نرخ اختصاصی صفر معتبر است.</p>
        <Button type="submit" disabled={pending||privacy}>ذخیرهٔ تعرفهٔ پایه</Button>
      </form>
      <h2 className="pc-section-title mt-4">تعرفهٔ اختصاصی همکاران</h2>
      {relationList("rates")}</PrivacyGate>
    </div>
    <div hidden={tab!=="limits"} role="tabpanel" aria-label="محدودیت سفارش">
      <form className="pc-card pc-form-card" onSubmit={formSubmit(()=>save({min_order_gb:inputLimit(limits.min_order_gb),max_order_gb:inputLimit(limits.max_order_gb),min_order_days:limits.min_order_days===""?null:Number(limits.min_order_days),max_order_days:limits.max_order_days===""?null:Number(limits.max_order_days)},"limits"))}>
        <h2 className="pc-section-title">محدودیت سفارش و تمدید</h2>
        <div className="pc-form-pair">
          {(["min_order_gb","max_order_gb","min_order_days","max_order_days"] as const).map((key,i)=><Field key={key} label={["حداقل حجم قابل استفاده (گیگ)","حداکثر حجم قابل استفاده (گیگ)","حداقل مدت (روز)","حداکثر مدت (روز)"][i]}><input className={inputClass} type="number" placeholder="بدون محدودیت اضافه" min={key.endsWith("_gb")?"0.000001":"1"} step={key.endsWith("_gb")?"0.000001":"1"} value={limits[key]} onChange={e=>setLimits({...limits,[key]:e.target.value})}/></Field>)}
        </div>
        <Banner tone="warn">در تمدید، این حدود تنها بر بُعد افزوده‌شده و باقیماندهٔ پس از عملیات اعمال می‌شوند. مقدار خالی یعنی بدون محدودیت تجاری اضافه؛ حدود فنی همچنان برقرار است.</Banner>
        <Button type="submit" disabled={pending}>ذخیرهٔ محدودیت سفارش</Button>
      </form>
    </div>
    <div hidden={tab!=="permissions"} role="tabpanel" aria-label="عملیات مجاز">
      <form className="pc-card pc-form-card" onSubmit={formSubmit(()=>save(permissions,"permissions"))}>
        <h2 className="pc-section-title">عملیات قابل ارائه</h2>
        <p className="pc-quiet">هر عملیات مستقل است؛ درخواست ترکیبی به مجوز هر دو جزء نیاز دارد.</p>
        <fieldset className="divide-y divide-[var(--pc-line)]" disabled={pending}>{(Object.keys(operationLabels) as Permission[]).map(key=><label key={key} className="flex justify-between items-center gap-3 py-3"><span>{operationLabels[key]}</span><input className="h-5 w-5" type="checkbox" checked={permissions[key]} onChange={e=>setPermissions({...permissions,[key]:e.target.checked})}/></label>)}</fieldset>
        <Button type="submit" disabled={pending}>ذخیرهٔ عملیات مجاز</Button>
      </form>
    </div>
    <div hidden={tab!=="access"} role="tabpanel" aria-label="دسترسی همکاران" className="space-y-4">
      <form className="pc-card pc-form-card" onSubmit={formSubmit(()=>save({purchase_access:access},"access"))}>
        <h2 className="pc-section-title">سیاست دسترسی خرید جدید</h2>
        <Field label="دسترسی پیش‌فرض"><select className={inputClass} value={access} onChange={e=>setAccess(e.target.value as typeof access)}><option value="all">همهٔ همکاران</option><option value="selected">همکاران انتخاب‌شده</option></select></Field>
        <p className="pc-quiet">لغو خرید جدید، دارایی، اشتراک یا سوابق قبلی را حذف نمی‌کند. استثناهای زیر در هر دو صفحهٔ محصول و همکار یکسان هستند.</p>
        <Button type="submit" disabled={pending}>ذخیرهٔ سیاست</Button>
      </form>
      {relationList("access")}
    </div>
    <div hidden={tab!=="presets"} role="tabpanel" aria-label="سفارش‌های پیشنهادی" className="space-y-4">
      <section className="pc-card space-y-2"><h2 className="pc-section-title">سفارش‌های پیشنهادی</h2><p className="pc-quiet">هر الگو تنها فرم سفارش را پر می‌کند. ثبت خرید به بررسی محدودیت‌ها و رضایت مالی نیاز دارد.</p></section>
      <div className="pc-grid-two">
        {[...presets].sort((a,b)=>a.sort_order-b.sort_order||a.id-b.id).map(p=><PresetEditor key={p.id} productId={product.id} preset={p} onSaved={updatePreset} onDeleted={id=>setPresets(old=>old.filter(p=>p.id!==id))}/>)}
        <PresetEditor productId={product.id} onSaved={updatePreset} onDeleted={()=>{}}/>
      </div>
    </div>
    {confirm&&<Modal title={confirm==="archive"?"بایگانی محصول":confirm==="restore"?"بازگردانی محصول":confirm==="disable"?"غیرفعال کردن محصول":"فعال کردن محصول"} error={error} onClose={()=>{if(!pending)setConfirm(null);}}>
      <Banner tone="warn">{confirm==="restore"?"محصول از بایگانی خارج می‌شود و برای بررسی مجدد فعال‌سازی، غیرفعال خواهد بود.":confirm==="enable"?"پذیرش سفارش جدید مشروط به دسترسی، مجوز و محدودیت‌های محصول است.":"ساخت اشتراک جدید بسته می‌شود؛ اعتبار و اشتراک‌های قبلی طبق مجوزهای عملیات باقی می‌مانند."}</Banner>
      <div className="flex flex-wrap gap-2 mt-4"><Button tone={confirm==="archive"||confirm==="disable"?"danger":"primary"} disabled={pending} onClick={()=>void save(confirm==="archive"?{archived:true}:confirm==="restore"?{archived:false,active:false}:{active:confirm==="enable"},"status")}>تأیید و اعمال</Button><Button tone="ghost" disabled={pending} onClick={()=>setConfirm(null)}>انصراف</Button></div>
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
