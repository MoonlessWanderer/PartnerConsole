"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "@/lib/api";
import { formatInt, formatToman } from "@/lib/format";
import { productStatus, productStatusLabels, partnerStatus, partnerStatusLabels, type ManagedProduct, type ManagedPartner, type PartnerProductRelation, type RelationPatch } from "@/lib/management";
import { Badge, Banner, Button, Field, NumericInput, inputClass } from "@/components/ui";
import { FinancialValue, usePreferences } from "@/components/Preferences";

export function ProductBadge({product}: {product: Pick<ManagedProduct,"archived"|"active">}) {
  const value=productStatus(product);
  return <Badge tone={value==="active"?"ok":"slate"}>{productStatusLabels[value]}</Badge>;
}
export function PartnerBadge({partner}: {partner: Pick<ManagedPartner,"banned"|"sales_suspended">}) {
  const value=partnerStatus(partner);
  return <Badge tone={value==="banned"?"bad":value==="paused"?"warn":"ok"}>{partnerStatusLabels[value]}</Badge>;
}
export function Money({value}:{value: number|string|null|undefined}) {
  return <FinancialValue>{value==null?"—":formatToman(value)}</FinancialValue>;
}
export function PrivacyGate({children}:{children:ReactNode}) {
  const {privacy,setPrivacy}=usePreferences();
  return <>
    {privacy && <section className="pc-card space-y-3"><h2 className="pc-section-title">اطلاعات مالی پوشانده شده</h2><p className="pc-quiet">برای بررسی یا ویرایش مبلغ‌ها و اعتبارها، نمایش اطلاعات مالی را فعال کنید.</p><Button onClick={()=>setPrivacy(false)}>نمایش اطلاعات مالی</Button></section>}
    {/* Keep drafts mounted while hidden. */}
    <div hidden={privacy}>{children}</div>
  </>;
}
export function Pagination({current,pages,total,onChange}:{current:number;pages:number;total:number;onChange:(page:number)=>void}) {
  return <nav aria-label="صفحه‌بندی" className="pc-card flex flex-wrap items-center justify-between gap-3">
    <span className="pc-quiet" role="status">{formatInt(total)} نتیجه · صفحهٔ {formatInt(current)} از {formatInt(pages)}</span>
    <div className="flex flex-wrap gap-2"><Button tone="ghost" disabled={current===1} onClick={()=>onChange(current-1)}>قبلی</Button><Button tone="ghost" disabled={current===pages} onClick={()=>onChange(current+1)}>بعدی</Button></div>
  </nav>;
}
export function ManagementLoading({label}:{label:string}) {
  return <section className="pc-card space-y-4" role="status" aria-label={label}>
    <span className="pc-quiet">{label}</span>
    {[0,1,2].map(i=><div key={i} aria-hidden="true" className="animate-pulse motion-reduce:animate-none flex flex-wrap gap-3"><span className="h-5 rounded bg-current opacity-10 grow max-w-xs"/><span className="h-5 rounded bg-current opacity-10 w-24"/></div>)}
  </section>;
}

export function RelationEditor({productId,relation,title,mode="both",onSaved}:{
  productId:number; relation:PartnerProductRelation; title:ReactNode;
  mode?:"both"|"rates"|"access"; onSaved:(value:PartnerProductRelation)=>void;
}) {
  const accessValue=(value:boolean|null):"default"|"allow"|"deny"=>value===null?"default":value?"allow":"deny";
  const [baseline,setBaseline]=useState(relation);
  const [access,setAccess]=useState<"default"|"allow"|"deny">(accessValue(relation.purchase_allowed));
  const [gb,setGb]=useState(relation.price_per_gb==null?"":String(relation.price_per_gb));
  const [days,setDays]=useState(relation.price_per_day==null?"":String(relation.price_per_day));
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState(false);
  const {privacy}=usePreferences();
  const inFlight=useRef(false);
  const dirty=(mode!=="rates"&&access!==accessValue(baseline.purchase_allowed))||
    (mode!=="access"&&(gb!==(baseline.price_per_gb==null?"":String(baseline.price_per_gb))||
      days!==(baseline.price_per_day==null?"":String(baseline.price_per_day))));
  const stale=baseline.version!==relation.version;
  function useIncoming(value:PartnerProductRelation){
    setBaseline(value);setAccess(accessValue(value.purchase_allowed));
    setGb(value.price_per_gb==null?"":String(value.price_per_gb));
    setDays(value.price_per_day==null?"":String(value.price_per_day));
  }
  useEffect(()=>{if(stale&&!dirty)useIncoming(relation);},[relation,stale,dirty]);

  const rate = (raw:string)=>raw.trim()===""?null:raw.trim();
  async function save(e:FormEvent) {
    e.preventDefault();
    if(inFlight.current||stale||((mode==="rates"||mode==="both")&&privacy)) return;
    setError("");setNotice("");
    const body:RelationPatch&{version:number}={version:baseline.version};
    if(mode!=="rates")body.purchase_allowed=access==="default"?null:access==="allow";
    if(mode!=="access"){body.price_per_gb=rate(gb);body.price_per_day=rate(days);}
    inFlight.current=true;setPending(true);
    try {
      const saved=await api<PartnerProductRelation>(`/admin/products/${productId}/partners/${relation.partner_id}`,{method:"PATCH",body});
      onSaved(saved);
      useIncoming(saved);
      setNotice("تنظیمات همین رابطه ذخیره شد.");
    } catch(err) { setError(err instanceof Error?err.message:"ذخیرهٔ رابطهٔ همکار ناموفق بود."); }
    finally {inFlight.current=false;setPending(false);}
  }

  return <form className="pc-card pc-form-card space-y-3" onSubmit={save}>
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <strong>{title}</strong><Badge tone={relation.effective_purchase_allowed?"ok":"slate"}>{relation.effective_purchase_allowed?"خرید مجاز":"خرید غیرمجاز"}</Badge>
    </div>
    {mode!=="rates" && <Field label="دسترسی خرید اشتراک جدید"><select className={inputClass} value={access} onChange={e=>setAccess(e.target.value as typeof access)} disabled={pending}>
      <option value="default">ارث‌بری سیاست محصول</option><option value="allow">اجازهٔ اختصاصی</option><option value="deny">عدم اجازهٔ اختصاصی</option>
    </select></Field>}
    {mode!=="access" && <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="نرخ اختصاصی هر گیگ (تومان)"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" placeholder="ارث‌بری نرخ پایه" value={gb} onChange={e=>setGb(e.target.value)} disabled={pending||privacy}/></Field>
        <Field label="نرخ اختصاصی هر روز (تومان)"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" placeholder="ارث‌بری نرخ پایه" value={days} onChange={e=>setDays(e.target.value)} disabled={pending||privacy}/></Field>
      </div>
      <p className="pc-quiet">نرخ مؤثر فعلی: <Money value={relation.effective_price_per_gb}/> / گیگ · <Money value={relation.effective_price_per_day}/> / روز</p>
    </>}
    {error && <Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {stale&&dirty&&<Banner tone="warn">این رابطه تغییر کرده است. پیش‌نویس شما نگه داشته شده؛ پیش از ذخیره باید نسخهٔ تازه را دریافت کنید. <Button tone="ghost" onClick={()=>{useIncoming(relation);setError("");setNotice("");}}>استفاده از نسخهٔ تازه</Button></Banner>}
    <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={pending||stale||(mode!=="access"&&privacy)}>{pending?"در حال ذخیره…":"ذخیرهٔ تنظیمات"}</Button>
  </form>;
}
