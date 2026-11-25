"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { ASSET_LABEL,formatAmount,formatDate,formatDays,formatGb,formatInt,formatToman } from "@/lib/format";
import { PageHead, ResponsiveTable } from "@/components/Design";
import { usePreferences } from "@/components/Preferences";
import { Banner } from "@/components/ui";
import { Money, ReceiptDialog, eventName, eventStatus, type Receipt, type Scope } from "@/components/FinancialActivity";
import { DateRangeControl,recentPeriod,SelectOption,type DateRange,type NamedOption } from "@/components/ReportFilters";

export type Metrics = {orders:number;toman:string;credit_gb:string;credit_days:string;refund_gb:string;refund_days:string;missing_details:number};
type Breakdown = Metrics & NamedOption;
export type Report = {period:DateRange;metrics:Metrics;products:Breakdown[];partners:Breakdown[];adjustments:{asset:string;added:string;removed:string}[];items:Receipt[];total:number;excluded_operations:number;filter_products:NamedOption[];filter_partners:NamedOption[]};
const LIMIT=25;
const metricLabels:Array<[keyof Metrics,string,(value:string|number)=>string]> = [["toman","برداشت قطعی تومان",formatToman],["credit_gb","اعتبار حجم مصرف‌شده",formatGb],["credit_days","اعتبار روز مصرف‌شده",formatDays],["refund_gb","اعتبار حجم برگشتی",formatGb],["refund_days","اعتبار روز برگشتی",formatDays]];
export function ReportMetrics({metrics}: {metrics:Metrics}) {
  return <div className="grid grid-cols-2 gap-3 lg:grid-cols-3"><div className="pc-card"><p className="pc-quiet">سفارش‌های قطعی</p><strong className="text-2xl">{formatInt(metrics.orders)}</strong></div>{metricLabels.map(([key,label,format])=><div className="pc-card" key={key}><p className="pc-quiet">{label}</p><strong className="text-lg"><Money value={metrics[key]} format={format}/></strong></div>)}</div>;
}
function BreakdownTable({ title, rows, onSelect }: {title:string; rows:Breakdown[];onSelect:(id:number)=>void}){
  const {privacy} = usePreferences();
  const max=Math.max(1,...rows.map(r=>Number(r.toman)));
  return <section className="pc-card"><h2 className="pc-section-title">{title}</h2>
    {rows.length===0?<p className="pc-quiet">سفارشی در این بازه وجود ندارد.</p>:<div className="space-y-3">{rows.map(r=><div key={r.id} className="grid gap-2 py-2 border-b last:border-0" style={{borderColor:"var(--pc-border)"}}><div className="flex flex-wrap items-center justify-between gap-2"><button type="button" className="font-bold pc-positive-text text-right" onClick={()=>onSelect(r.id)}>{r.name}</button><strong><Money value={r.toman} format={formatToman}/></strong></div>
      {!privacy&&<div className="rounded-full h-2" style={{background:"var(--pc-border)"}} role="meter" aria-label="برداشت قطعی تومان" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Number(r.toman)}><div className="rounded-full h-full" style={{width:`${Number(r.toman)*100/max}%`,background:"var(--pc-brand)"}}/></div>}
      <div className="flex flex-wrap gap-x-3 gap-y-1 pc-quiet"><span>{formatInt(r.orders)} سفارش</span><span>مصرف <Money value={r.credit_gb} format={formatGb}/> · <Money value={r.credit_days} format={formatDays}/></span><span>برگشت <Money value={r.refund_gb} format={formatGb}/> · <Money value={r.refund_days} format={formatDays}/></span></div>
    </div>)}</div>}
  </section>;
}
export default function ReportsPage({scope}: {scope:Scope}){
  const [range,setRange]=useState(recentPeriod);
  const [product,setProduct]=useState(""); const [partner,setPartner]=useState(""); const [offset,setOffset]=useState(0);
  const [data,setData]=useState<Report|null>(null);const [error,setError]=useState("");const [busy,setBusy]=useState(true);
  const [opened,setOpened]=useState<Receipt|null>(null);
  useEffect(()=>{
    let active=true;setBusy(true);setError("");
    const query=new URLSearchParams({...range,limit:String(LIMIT),offset:String(offset)});
    if(product)query.set("product_id",product);if(scope==="admin"&&partner)query.set("partner_id",partner);
    api<Report>(`/${scope}/reports?${query}`).then(result=>{if(active){setData(result);setBusy(false);}}).catch(err=>{if(active){setData(null);setError(err.message);setBusy(false);}});
    return()=>{active=false;};
  },[scope,range.start,range.end,product,partner,offset]);
  const chooseProduct=(v:string)=>{setProduct(v);setOffset(0);};const choosePartner=(v:string)=>{setPartner(v);setOffset(0);};
  return <div className="space-y-4"><PageHead title="گزارش‌ها" description="بر مبنای تاریخ ثبت عملیات قطعی؛ نه دریافت نقدی یا سود"/>
    <section className="pc-card space-y-3"><h2 className="pc-section-title">دوره و دامنهٔ گزارش</h2><DateRangeControl value={range} onChange={v=>{setRange(v);setOffset(0);}}/>
      <div className="grid gap-3 sm:grid-cols-2"><SelectOption label="محصول" selected={product} onChange={chooseProduct} options={data?.filter_products??[]}/>{scope==="admin"&&<SelectOption label="همکار" selected={partner} onChange={choosePartner} options={data?.filter_partners??[]}/>}</div>
      <button type="button" className="pc-button pc-button-outline" onClick={()=>{setRange(recentPeriod());chooseProduct("");choosePartner("");}}>پاک کردن فیلترها</button>
    </section>
    {error&&<Banner>{error}</Banner>}{busy&&<section className="pc-card" role="status">در حال بارگیری گزارش…</section>}
    {!busy&&data&&<><p className="pc-quiet">از {formatDate(data.period.start)} تا {formatDate(data.period.end)} · {formatInt(data.excluded_operations)} عملیات غیرقطعی/ناموفق در فروش محاسبه نشده‌اند.</p><ReportMetrics metrics={data.metrics}/>
      {!!data.metrics.missing_details&&<Banner>{formatInt(data.metrics.missing_details)} عملیات قطعی دارای جزئیات ناقص تاریخی‌اند. جمع‌ها فقط جزئیات موجود را شامل می‌شوند.</Banner>}
      <div className="grid gap-4 lg:grid-cols-2"><BreakdownTable title="تفکیک بر اساس محصول (نام جاری)" rows={data.products} onSelect={id=>chooseProduct(String(id))}/>{scope==="admin"&&<BreakdownTable title="تفکیک بر اساس همکار (نام جاری)" rows={data.partners} onSelect={id=>choosePartner(String(id))}/>}</div>
      <section className="pc-card"><h2 className="pc-section-title">تعدیل‌های مدیر (جدا از سفارش‌ها)</h2>{!data.adjustments.length?<p className="pc-quiet">تعدیلی در این بازه وجود ندارد.</p>:<ResponsiveTable label="تعدیل‌های مدیر" columns={["دارایی","افزایش","کاهش"]} rows={data.adjustments.map((r,i)=>({id:i,cells:[ASSET_LABEL[r.asset]??r.asset,<Money key="add" value={r.added} format={v=>formatAmount(r.asset,v)}/>,<Money key="sub" value={r.removed} format={v=>formatAmount(r.asset,-Number(v))}/>],title:ASSET_LABEL[r.asset]??r.asset,summary:<><Money value={r.added} format={v=>formatAmount(r.asset,v)}/> / <Money value={r.removed} format={v=>formatAmount(r.asset,-Number(v))}/></>}))}/>}</section>
      <h2 className="pc-section-title">عملیات تشکیل‌دهندهٔ گزارش</h2><ResponsiveTable label="ردیف‌های گزارش" columns={["عملیات","وضعیت","هدف","برداشت تومان","زمان ثبت","رسید"]} rows={data.items.map(item=>{const btn=<button type="button" className="pc-button pc-button-outline" onClick={()=>setOpened(item)}>رسید</button>;const value=<Money value={item.charge?.toman} format={formatToman}/>;return{id:item.id,cells:[eventName(item.kind),eventStatus(item.status),<bdi key="user">{item.username??"—"}</bdi>,value,formatDate(item.created_jalali),btn],title:eventName(item.kind),summary:<>{eventStatus(item.status)} · {formatDate(item.created_jalali)}</>,aside:value,action:btn};})}/>
      <div className="flex items-center gap-2"><button className="pc-button pc-button-outline" disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-LIMIT))}>قبلی</button><span>{formatInt(data.total)} رکورد</span><button className="pc-button pc-button-outline" disabled={offset+LIMIT>=data.total} onClick={()=>setOffset(offset+LIMIT)}>بعدی</button></div>
    </>}{opened&&<ReceiptDialog scope={scope} reference={opened} onClose={()=>setOpened(null)}/>}
  </div>;
}
