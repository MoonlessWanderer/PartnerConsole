"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { faDigits, formatDays, formatGb, formatInt } from "@/lib/format";
import { type ManagedProduct, type Preset, productStatus } from "@/lib/management";
import { Facts, PageHead, ActionLink } from "@/components/Design";
import { Badge, Banner, Button, Field, inputClass } from "@/components/ui";
import { ManagementLoading, Money, ProductBadge } from "@/components/Management";
import { FinancialValue } from "@/components/Preferences";

function range(min:string|number|null,max:string|number|null,unit:"گیگ"|"روز"){
  const render=(value:string|number)=>unit==="گیگ"?faDigits(value):formatInt(value);
  return `${min==null?"بدون حداقل اضافه":render(min)} تا ${max==null?"سقف فنی":render(max)} ${unit}`;
}
function presetIssue(p:ManagedProduct,preset:Preset):string|null{
  const gb=Number(preset.traffic_cap_gb),days=preset.days;
  if(p.min_order_gb!=null&&gb<Number(p.min_order_gb))return "حجم الگو از حداقل سفارش کمتر است.";
  if(p.max_order_gb!=null&&gb>Number(p.max_order_gb))return "حجم الگو از حداکثر سفارش بیشتر است.";
  if(p.min_order_days!=null&&days<p.min_order_days)return "مدت الگو از حداقل سفارش کمتر است.";
  if(p.max_order_days!=null&&days>p.max_order_days)return "مدت الگو از حداکثر سفارش بیشتر است.";
  return null;
}
function ProductCard({product:p}:{product:ManagedProduct}){
  const presets=(p.presets||[]).filter(item=>item.active).sort((a,b)=>a.sort_order-b.sort_order||a.id-b.id);
  const [allPresets,setAllPresets]=useState(false);
  const canCreate=p.can_create===true;
  const purchasePath="/partner/subscriptions/new?"+new URLSearchParams({product:String(p.id)});
  const reason=(!p.active||p.archived)?"این محصول برای خرید جدید بسته است. اعتبار و اشتراک‌های گذشته حفظ می‌شوند.":p.effective_purchase_allowed===false?"دسترسی خرید جدید این محصول مجاز نیست.":p.allow_create===false?"عملیات ساخت اشتراک برای این محصول مجاز نیست.":"خرید جدید در وضعیت فعلی حساب یا اتصال امکان‌پذیر نیست.";
  return <article className="pc-card pc-form-card space-y-3">
    <div className="flex items-start gap-2 justify-between"><h2 className="pc-section-title">{p.name}</h2><ProductBadge product={p}/></div>
    {p.description&&<p className="text-sm leading-7">{p.description}</p>}
    <Facts rows={[
      ["نرخ مؤثر هر گیگ",<Money value={p.price_per_gb}/>],
      ["نرخ مؤثر هر روز",<Money value={p.price_per_day}/>],
      ["اعتبار حجم",<FinancialValue>{formatGb(p.credit_gb)}</FinancialValue>],
      ["اعتبار روز",<FinancialValue>{p.credit_days==null?"—":formatDays(p.credit_days)}</FinancialValue>],
    ]}/>
    <section className="rounded-xl border border-[var(--pc-border)] p-3 space-y-1">
      <strong className="text-sm">محدودیت سفارش</strong>
      <p className="pc-quiet">حجم: {range(p.min_order_gb,p.max_order_gb,"گیگ")}</p>
      <p className="pc-quiet">مدت: {range(p.min_order_days,p.max_order_days,"روز")}</p>
      <p className="pc-quiet">این حدود در تمدید بر باقیماندهٔ نهایی اعمال می‌شوند.</p>
    </section>
    {canCreate?<ActionLink href={purchasePath} icon="plus">ساخت اشتراک</ActionLink>:<><Badge tone="warn">غیرقابل سفارش</Badge><p className="pc-quiet">{reason}</p></>}
    {canCreate&&presets.length>0&&<section className="space-y-3 pt-2 border-t border-[var(--pc-border)]">
      <h3 className="font-bold text-sm">سفارش‌های پیشنهادی</h3>
      <ul className="space-y-2">{(allPresets?presets:presets.slice(0,3)).map(preset=>{
        const issue=presetIssue(p,preset);
        return <li key={preset.id} className="flex flex-wrap items-center justify-between gap-2">
          <div><strong>{preset.title}</strong><p className="pc-quiet">{formatGb(preset.traffic_cap_gb)} · {formatDays(preset.days)}</p>{issue&&<Banner tone="warn">{issue}</Banner>}</div>
          {issue?<Button disabled tone="ghost">انتخاب الگو</Button>:<ActionLink secondary href={purchasePath+"&preset="+preset.id}>انتخاب الگو</ActionLink>}
        </li>;
      })}</ul>
      {presets.length>3&&<Button tone="ghost" onClick={()=>setAllPresets(!allPresets)}>{allPresets?"نمایش کمتر":"همهٔ الگوها"}</Button>}
      <p className="pc-quiet">انتخاب الگو تنها فرم را پر می‌کند؛ مبلغ و امکان سفارش در پیش‌فاکتور بررسی می‌شود.</p>
    </section>}
  </article>;
}

export default function PartnerProducts(){
  const [items,setItems]=useState<ManagedProduct[]|null>(null);
  const [error,setError]=useState("");
  const [query,setQuery]=useState("");
  const [status,setStatus]=useState("all");
  useEffect(()=>{
    let alive=true;
    api<{items:ManagedProduct[]}>("/partner/products").then(data=>{if(alive)setItems(data.items);}).catch(err=>{if(alive)setError(err.message);});
    return()=>{alive=false;};
  },[]);
  const filtered=(items||[]).filter(p=>p.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())&&(status==="all"||(status==="available"?p.can_create===true:p.can_create!==true)));
  const ordered=[...filtered].sort((a,b)=>Number(Boolean(b.can_create))-Number(Boolean(a.can_create))||Number(productStatus(a)==="archived")-Number(productStatus(b)==="archived"));
  return <div className="space-y-4">
    <PageHead title="محصولات" description="محصولات قابل سفارش، تعرفه‌های مؤثر و اعتبارهای قبلی"/>
    <section className="pc-card flex flex-wrap items-end gap-3">
      <div className="grow min-w-0"><Field label="جست‌وجوی محصول"><input className={inputClass} value={query} onChange={e=>setQuery(e.target.value)}/></Field></div>
      <Field label="وضعیت سفارش"><select className={inputClass} value={status} onChange={e=>setStatus(e.target.value)}><option value="all">همه</option><option value="available">قابل سفارش</option><option value="unavailable">اعتبار و سوابق محصولات بسته</option></select></Field>
      {(query||status!=="all")&&<Button tone="ghost" onClick={()=>{setStatus("all");setQuery("");}}>پاک‌کردن</Button>}
    </section>
    {error?<Banner>{error}</Banner>:items===null?<ManagementLoading label="در حال دریافت محصولات…"/>:<>
      {items.length>0&&!items.some(p=>p.can_create)&&<Banner tone="warn">در حال حاضر محصولی برای خرید جدید در دسترس نیست. اعتبار و سوابق قبلی همچنان نمایش داده می‌شوند.</Banner>}
      {ordered.length===0?<section className="pc-card"><h2 className="pc-section-title">{items.length?"محصولی با این فیلتر پیدا نشد":"محصولی برای نمایش وجود ندارد"}</h2><p className="pc-quiet">{items.length?"عبارت جست‌وجو یا فیلتر را تغییر دهید.":"در صورت دسترسی یا داشتن اعتبار قبلی، محصول در این بخش نمایش داده خواهد شد."}</p></section>:<div className="grid grid-cols-1 md:grid-cols-2 gap-4">{ordered.map(p=><ProductCard key={p.id} product={p}/>)}</div>}
      <p className="pc-quiet" role="status">{formatInt(ordered.length)} محصول برای نمایش</p>
    </>}
  </div>;
}
