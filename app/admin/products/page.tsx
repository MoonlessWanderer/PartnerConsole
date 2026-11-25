"use client";

import { FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { formatInt } from "@/lib/format";
import { type ManagedProduct, type ProductSave, pageFor, productStatus } from "@/lib/management";
import { Banner, Button, Field, NumericInput, inputClass } from "@/components/ui";
import { ActionLink, Facts, PageHead, ResponsiveTable } from "@/components/Design";
import { ManagementLoading, Money, Pagination, ProductBadge, PrivacyGate } from "@/components/Management";
import { usePreferences } from "@/components/Preferences";

type Panel = { id: number; name: string };
type Plan = { id: number; name: string; reset_traffic_method: number | null; warnings: string[]; device_limit: number | null; speed_limit: number | null };
const root="/admin/products";

function ProductsIndex() {
  const [items,setItems]=useState<ManagedProduct[]|null>(null);
  const [error,setError]=useState("");
  const router=useRouter();
  const params=useSearchParams();
  const q=params.get("q")||"";
  const status=params.get("status")||"current";
  const page=Number(params.get("page")||"1");
  const [draft,setDraft]=useState(q);
  useEffect(()=>setDraft(q),[q]);
  useEffect(()=>{
    let current=true;
    api<{items:ManagedProduct[]}>(root).then(data=>{if(current)setItems(data.items);}).catch(err=>{if(current)setError(err.message);});
    return()=>{current=false;};
  },[]);
  function visit(query:string,filter:string,nextPage=1) {
    const args=new URLSearchParams();
    if(query) args.set("q",query);
    if(filter!=="current") args.set("status",filter);
    if(nextPage>1)args.set("page",String(nextPage));
    router.replace(args.size?root+"?"+args.toString():root,{scroll:false});
  }
  const filtered=(items||[]).filter(p=>(status==="all"||(status==="current"&&!p.archived)||productStatus(p)===status)&&
    [p.name,p.panel_name||"",String(p.plan_id)].some(value=>value.toLocaleLowerCase().includes(q.toLocaleLowerCase())));
  const result=pageFor(filtered,page);
  const suffix=params.size?"?"+params.toString():"";
  return <div className="space-y-4">
    <PageHead title="محصولات" description="تعرفه‌ها، محدودیت سفارش و دسترسی همکاران" action={<ActionLink href={root+"/new"+suffix} icon="plus">محصول جدید</ActionLink>}/>
    <form className="pc-card flex flex-wrap items-end gap-3" role="search" onSubmit={e=>{e.preventDefault();visit(draft.trim(),status);}}>
      <div className="grow min-w-0"><Field label="جست‌وجوی محصول"><input className={inputClass} placeholder="نام محصول یا پنل" value={draft} onChange={e=>setDraft(e.target.value)}/></Field></div>
      <Field label="وضعیت"><select className={inputClass} value={status} onChange={e=>visit(q,e.target.value)}>
        <option value="current">محصولات جاری</option><option value="all">همه</option><option value="active">فعال</option><option value="disabled">غیرفعال</option><option value="archived">بایگانی</option>
      </select></Field>
      <Button type="submit" tone="ghost">جست‌وجو</Button>
      {(q||status!=="current")&&<Button tone="ghost" onClick={()=>{setDraft("");visit("","current");}}>پاک‌کردن فیلترها</Button>}
    </form>
    {error?<Banner>{error}</Banner>:items===null?<ManagementLoading label="در حال بارگیری محصولات…"/>:<>
      <ResponsiveTable label="محصولات" icon="product" columns={["نام محصول","پنل / پلن","نرخ هر گیگ","نرخ هر روز","وضعیت","عملیات"]}
        empty={q||status!=="current"?"محصولی مطابق فیلتر پیدا نشد.":"هنوز محصولی ثبت نشده است."} rows={result.rows.map(p=>{
          const badge=<ProductBadge product={p}/>;
          const action=<ActionLink secondary href={root+"/"+p.id+suffix}>مدیریت</ActionLink>;
          return {id:p.id,cells:[p.name,<>{p.panel_name||"—"} · پلن {formatInt(p.plan_id)}</>,<Money value={p.price_per_gb}/>,<Money value={p.price_per_day}/>,badge,action],
            title:p.name,summary:<>{p.panel_name||"—"} · پلن {formatInt(p.plan_id)}<div><Money value={p.price_per_gb}/> / گیگ · <Money value={p.price_per_day}/> / روز</div></>,aside:badge,action};
        })}/>
      <Pagination current={result.current} pages={result.pages} total={filtered.length} onChange={p=>visit(q,status,p)}/>
    </>}
  </div>;
}

function ProductCreate() {
  const [panels,setPanels]=useState<Panel[]|null>(null);
  const [plans,setPlans]=useState<Plan[]>([]);
  const [plansLoading,setPlansLoading]=useState(false);
  const [error,setError]=useState("");
  const [planError,setPlanError]=useState("");
  const [warnings,setWarnings]=useState<string[]>([]);
  const [savedId,setSavedId]=useState<number|null>(null);
  const [saving,setSaving]=useState(false);
  const inFlight=useRef(false);
  const planRequest=useRef(0);
  const router=useRouter();
  const params=useSearchParams();
  const suffix=params.size?"?"+params.toString():"";
  const {privacy}=usePreferences();
  const [form,setForm]=useState({panel_id:0,plan_id:0,name:"",email_domain:"",description:"",price_per_gb:"0",price_per_day:"0",active:true});
  useEffect(()=>{
    let alive=true;
    api<{items:Panel[]}>("/admin/panels").then(data=>{if(alive)setPanels(data.items);}).catch(err=>{if(alive)setError(err.message);});
    return()=>{alive=false;};
  },[]);
  async function loadPlans(panelId:number) {
    const request=++planRequest.current;
    setPlans([]);setWarnings([]);setPlanError("");setPlansLoading(Boolean(panelId));
    if(!panelId)return;
    try {
      const data=await api<{items:Plan[]}>(`/admin/panels/${panelId}/plans`);
      if(request===planRequest.current)setPlans(data.items);
    } catch(err) {
      if(request===planRequest.current)setPlanError(err instanceof Error?err.message:"خواندن پلن ناموفق بود.");
    } finally {if(request===planRequest.current)setPlansLoading(false);}
  }
  async function save(event:FormEvent) {
    event.preventDefault();
    if(inFlight.current||!form.panel_id||!form.plan_id||privacy)return;
    inFlight.current=true;setSaving(true);setError("");
    try {
      const data=await api<ProductSave>(root,{method:"POST",body:{...form,price_per_gb:form.price_per_gb.trim(),price_per_day:form.price_per_day.trim(),description:form.description.trim()||null}});
      setWarnings(data.warnings||[]);
      setSavedId(data.product.id);
      if(!data.warnings?.length)router.push(root+"/"+data.product.id+suffix);
    } catch(err) {setError(err instanceof Error?err.message:"ساخت محصول ناموفق بود.");}
    finally {inFlight.current=false;setSaving(false);}
  }
  const plan=plans.find(p=>p.id===form.plan_id);
  return <div className="space-y-4">
    <PageHead title="محصول جدید" back={{href:root+suffix,label:"محصولات"}}/>
    {error&&<Banner>{error}</Banner>}
    <div className="pc-grid-two">
      <form className="pc-card pc-form-card" onSubmit={save}>
        <h2 className="pc-section-title">مشخصات محصول</h2>
        <fieldset className="space-y-4" disabled={saving||savedId!==null}>
          <Field label="پنل"><select className={inputClass} value={form.panel_id} onChange={e=>{const id=Number(e.target.value);setForm({...form,panel_id:id,plan_id:0});void loadPlans(id);}} required>
            <option value={0}>{panels===null?"در حال دریافت پنل‌ها…":"انتخاب کنید"}</option>{panels?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
          </select></Field>
          <Field label="پلن V2Board"><select className={inputClass} value={form.plan_id} onChange={e=>{
            const id=Number(e.target.value), selected=plans.find(p=>p.id===id);
            setForm({...form,plan_id:id,name:form.name||selected?.name||""});setWarnings(selected?.warnings||[]);
          }} required disabled={!form.panel_id||plansLoading}>
            <option value={0}>{plansLoading?"در حال خواندن پلن‌ها…":"انتخاب کنید"}</option>
            {plans.map(p=><option key={p.id} value={p.id}>{p.name} — دستگاه {p.device_limit??"—"} / سرعت {p.speed_limit??"—"}</option>)}
          </select></Field>
          {planError&&<><Banner>{planError}</Banner><Button tone="ghost" onClick={()=>void loadPlans(form.panel_id)}>تلاش مجدد</Button></>}
          {!plansLoading&&!planError&&form.panel_id>0&&plans.length===0&&<p className="pc-quiet">پلنی برای این پنل دریافت نشد.</p>}
          <Field label="نام نمایشی"><input className={inputClass} maxLength={120} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></Field>
          <Field label="دامنهٔ اشتراک‌های جدید بدون @"><input dir="ltr" className={inputClass} maxLength={200} value={form.email_domain} onChange={e=>setForm({...form,email_domain:e.target.value})} placeholder="gold.example.com" required/></Field>
          <p className="pc-quiet">دامنه باید از اعتبارسنجی email:strict پنل عبور کند.</p>
          <Field label="توضیحات اختیاری برای همکار"><textarea className={inputClass} maxLength={4000} value={form.description} rows={3} onChange={e=>setForm({...form,description:e.target.value})}/></Field>
          <PrivacyGate><div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="تومان هر گیگ"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" value={form.price_per_gb} onChange={e=>setForm({...form,price_per_gb:e.target.value})} required/></Field>
            <Field label="تومان هر روز"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" value={form.price_per_day} onChange={e=>setForm({...form,price_per_day:e.target.value})} required/></Field>
          </div></PrivacyGate>
          <Field label="وضعیت"><select className={inputClass} value={form.active?"active":"disabled"} onChange={e=>setForm({...form,active:e.target.value==="active"})}><option value="active">فعال</option><option value="disabled">غیرفعال</option></select></Field>
        </fieldset>
        {warnings.map(w=><Banner key={w} tone="warn">{w}</Banner>)}
        {savedId!==null&&<Banner tone="ok">محصول ثبت شد.</Banner>}
        <div className="flex flex-wrap gap-2">
          {savedId!==null?<ActionLink href={root+"/"+savedId+suffix}>مدیریت محصول</ActionLink>:<Button type="submit" disabled={saving||privacy||!form.plan_id}>{saving?"در حال ثبت…":"ساخت محصول"}</Button>}
          <ActionLink href={root+suffix} secondary>{savedId!==null?"بازگشت به محصولات":"انصراف"}</ActionLink>
        </div>
      </form>
      <section className="pc-card space-y-3">
        <h2 className="pc-section-title">پلن انتخاب‌شده</h2>
        <Facts rows={[["نام پلن",plan?.name||"—"],["پنل",panels?.find(p=>p.id===form.panel_id)?.name||"—"],["محدودیت دستگاه",plan?.device_limit??"—"],["محدودیت سرعت",plan?.speed_limit??"—"],["روش ریست ترافیک",plan?.reset_traffic_method??"—"]]}/>
        <p className="pc-quiet">تنظیمات اتصال پس از ساخت محصول، ثابت می‌ماند.</p>
      </section>
    </div>
  </div>;
}

export default function ProductsPage(){
  const create=usePathname()===root+"/new";
  return <Suspense fallback={<ManagementLoading label="در حال بارگیری محصولات…"/>}>{create?<ProductCreate/>:<ProductsIndex/>}</Suspense>;
}
