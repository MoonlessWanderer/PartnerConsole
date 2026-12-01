"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { ASSET_LABEL,formatAmount,formatDate,formatDays,formatGb,formatInt,formatToman } from "@/lib/format";
import { PageHead, ResponsiveTable } from "@/components/Design";
import { usePreferences } from "@/components/Preferences";
import { Skeleton, Banner, Button, Field, inputClass } from "@/components/ui";
import { Money, ReceiptDialog, eventName, eventStatus, type Receipt, type Scope } from "@/components/FinancialActivity";
import { DateRangeControl,recentPeriod,type DateRange,type NamedOption } from "@/components/ReportFilters";
import { FinanceOption } from "@/components/FinanceOption";
import { Pagination } from "@/components/Management";

export type Metrics = {orders:number;toman:string;credit_gb:string;credit_days:string;refund_gb:string;refund_days:string;missing_details:number};
type Breakdown = Metrics & NamedOption;
export type Report = {period:DateRange;metrics:Metrics;products:Breakdown[];product_total:number;partners:Breakdown[];partner_total:number;adjustments:{asset:string;added:string;removed:string}[];items:Receipt[];total:number;excluded_operations:number};
const LIMIT=25;
const GROUP_LIMIT=20;
const firstGroup={q:"",page:1};
type GroupPage=typeof firstGroup;
const metricLabels:Array<[keyof Metrics,string,(value:string|number)=>string]> = [["toman","برداشت قطعی تومان",formatToman],["credit_gb","اعتبار حجم مصرف‌شده",formatGb],["credit_days","اعتبار روز مصرف‌شده",formatDays],["refund_gb","اعتبار حجم برگشتی",formatGb],["refund_days","اعتبار روز برگشتی",formatDays]];
export function ReportMetrics({metrics}: {metrics:Metrics}) {
  return <div className="grid grid-cols-2 gap-3 lg:grid-cols-3"><div className="pc-card"><p className="pc-quiet">سفارش‌های قطعی</p><strong className="text-2xl">{formatInt(metrics.orders)}</strong></div>{metricLabels.map(([key,label,format])=><div className="pc-card" key={key}><p className="pc-quiet">{label}</p><strong className="text-lg"><Money value={metrics[key]} format={format}/></strong></div>)}</div>;
}
function BreakdownTable({title,label,rows,total,group,onChange,onSelect}: {
  title:string;label:string;rows:Breakdown[] | undefined;total:number;group:GroupPage;onChange:(value:GroupPage)=>void;onSelect:(id:number)=>void;
}){
  const {privacy} = usePreferences();
  const [draft,setDraft]=useState(group.q);
  useEffect(()=>setDraft(group.q),[group.q]);
  const max=Math.max(1,...(rows??[]).map(r=>Number(r.toman)));
  return <section className="pc-card"><h2 className="pc-section-title">{title}</h2>
    <form className="flex flex-wrap items-end gap-2" role="search" onSubmit={event=>{event.preventDefault();onChange({q:draft.trim(),page:1});}}>
      <div className="min-w-0 grow"><Field label={`جست‌وجوی تفکیک ${label}`}><input className={inputClass} maxLength={120} value={draft} onChange={event=>setDraft(event.target.value)}/></Field></div>
      <Button tone="ghost" type="submit">جست‌وجو</Button>
      {group.q&&<Button tone="ghost" type="button" onClick={()=>onChange(firstGroup)}>پاک‌کردن</Button>}
    </form>
    {!rows?<Skeleton label="در حال بارگیری تفکیک…"/>:rows.length===0?<p className="pc-quiet">{group.q?"گروهی مطابق جست‌وجو پیدا نشد.":"سفارشی در این بازه وجود ندارد."}</p>:<div className="space-y-3">{rows.map(r=><div key={r.id} className="grid gap-2 py-2 border-b last:border-0" style={{borderColor:"var(--pc-border)"}}><div className="flex flex-wrap items-center justify-between gap-2"><button type="button" className="font-bold pc-positive-text text-right" onClick={()=>onSelect(r.id)}>{r.name}</button><strong><Money value={r.toman} format={formatToman}/></strong></div>
      {!privacy&&<div className="rounded-full h-2" style={{background:"var(--pc-border)"}} role="meter" aria-label="برداشت قطعی تومان" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Number(r.toman)}><div className="rounded-full h-full" style={{width:`${Number(r.toman)*100/max}%`,background:"var(--pc-brand)"}}/></div>}
      <div className="flex flex-wrap gap-x-3 gap-y-1 pc-quiet"><span>{formatInt(r.orders)} سفارش</span><span>مصرف <Money value={r.credit_gb} format={formatGb}/> · <Money value={r.credit_days} format={formatDays}/></span><span>برگشت <Money value={r.refund_gb} format={formatGb}/> · <Money value={r.refund_days} format={formatDays}/></span></div>
    </div>)}</div>}
    {rows&&total>GROUP_LIMIT&&<Pagination label={`صفحه‌بندی تفکیک ${label}`} current={group.page}
      pages={Math.ceil(total/GROUP_LIMIT)} total={total} onChange={page=>onChange({...group,page})}/>}
  </section>;
}
export default function ReportsPage({scope}: {scope:Scope}){
  const [range,setRange]=useState(recentPeriod);
  const [product,setProduct]=useState(""); const [partner,setPartner]=useState(""); const [offset,setOffset]=useState(0);
  const [productGroup,setProductGroup]=useState(firstGroup),[partnerGroup,setPartnerGroup]=useState(firstGroup);
  const [response,setResponse]=useState<{request:string;data?:Report;error?:string}>();
  const [opened,setOpened]=useState<Receipt|null>(null);
  const args=new URLSearchParams({...range,limit:String(LIMIT),offset:String(offset),
    product_limit:String(GROUP_LIMIT),product_offset:String((productGroup.page-1)*GROUP_LIMIT),product_q:productGroup.q});
  if(product)args.set("product_id",product);
  if(scope==="admin"){
    args.set("partner_limit",String(GROUP_LIMIT));
    args.set("partner_offset",String((partnerGroup.page-1)*GROUP_LIMIT));
    args.set("partner_q",partnerGroup.q);
    if(partner)args.set("partner_id",partner);
  }
  const request=`/${scope}/reports?${args}`;
  const current=response?.request===request?response:undefined;
  const data=current?.data,error=current?.error;
  useEffect(()=>{
    let active=true;
    api<Report>(request).then(data=>{if(active)setResponse({request,data});}).catch(err=>{if(active)setResponse({request,error:err.message});});
    return()=>{active=false;};
  },[request]);
  const resetPages=()=>{setOffset(0);setProductGroup(group=>({...group,page:1}));setPartnerGroup(group=>({...group,page:1}));};
  const chooseProduct=(v:string)=>{setProduct(v);resetPages();};const choosePartner=(v:string)=>{setPartner(v);resetPages();};
  return <div className="space-y-4"><PageHead title="گزارش‌ها" description="بر مبنای تاریخ ثبت عملیات قطعی؛ نه دریافت نقدی یا سود"/>
    <section className="pc-card space-y-3"><h2 className="pc-section-title">دوره و دامنهٔ گزارش</h2><DateRangeControl value={range} onChange={v=>{setRange(v);resetPages();}}/>
      <div className="grid gap-3 sm:grid-cols-2"><FinanceOption scope={scope} kind="product" label="محصول" selected={product} onChange={chooseProduct}/>{scope==="admin"&&<FinanceOption scope={scope} kind="partner" label="همکار" selected={partner} onChange={choosePartner}/>}</div>
      <button type="button" className="pc-button pc-button-outline" onClick={()=>{setRange(recentPeriod());setProduct("");setPartner("");setOffset(0);setProductGroup(firstGroup);setPartnerGroup(firstGroup);}}>پاک کردن فیلترها</button>
    </section>
    {error&&<Banner>{error}</Banner>}{!current&&<Skeleton label="در حال بارگیری گزارش…"/>}
    {data&&<><p className="pc-quiet">از {formatDate(data.period.start)} تا {formatDate(data.period.end)} · {formatInt(data.excluded_operations)} عملیات غیرقطعی/ناموفق در فروش محاسبه نشده‌اند.</p><ReportMetrics metrics={data.metrics}/>
      {!!data.metrics.missing_details&&<Banner>{formatInt(data.metrics.missing_details)} عملیات قطعی دارای جزئیات ناقص تاریخی‌اند. جمع‌ها فقط جزئیات موجود را شامل می‌شوند.</Banner>}</>}
    {(response?.data||data)&&<div className="grid gap-4 lg:grid-cols-2">
      <BreakdownTable title="تفکیک بر اساس محصول (نام جاری)" label="محصول" rows={error?[]:data?.products} total={data?.product_total??0} group={productGroup} onChange={setProductGroup} onSelect={id=>chooseProduct(String(id))}/>
      {scope==="admin"&&<BreakdownTable title="تفکیک بر اساس همکار (نام جاری)" label="همکار" rows={error?[]:data?.partners} total={data?.partner_total??0} group={partnerGroup} onChange={setPartnerGroup} onSelect={id=>choosePartner(String(id))}/>}
    </div>}
    {data&&<>
      <section className="pc-card"><h2 className="pc-section-title">تعدیل‌های مدیر (جدا از سفارش‌ها)</h2>{!data.adjustments.length?<p className="pc-quiet">تعدیلی در این بازه وجود ندارد.</p>:<ResponsiveTable label="تعدیل‌های مدیر" columns={["دارایی","افزایش","کاهش"]} rows={data.adjustments.map((r,i)=>({id:i,cells:[ASSET_LABEL[r.asset]??r.asset,<Money key="add" value={r.added} format={v=>formatAmount(r.asset,v)}/>,<Money key="sub" value={r.removed} format={v=>formatAmount(r.asset,-Number(v))}/>],title:ASSET_LABEL[r.asset]??r.asset,summary:<><Money value={r.added} format={v=>formatAmount(r.asset,v)}/> / <Money value={r.removed} format={v=>formatAmount(r.asset,-Number(v))}/></>}))}/>}</section>
      <h2 className="pc-section-title">عملیات تشکیل‌دهندهٔ گزارش</h2><ResponsiveTable label="ردیف‌های گزارش" columns={["عملیات","وضعیت","هدف","برداشت تومان","زمان ثبت","رسید"]} rows={data.items.map(item=>{const btn=<button type="button" className="pc-button pc-button-outline" onClick={()=>setOpened(item)}>رسید</button>;const value=<Money value={item.charge?.toman} format={formatToman}/>;return{id:item.id,cells:[eventName(item.kind),eventStatus(item.status),<bdi key="user">{item.username??"—"}</bdi>,value,formatDate(item.created_jalali),btn],title:eventName(item.kind),summary:<>{eventStatus(item.status)} · {formatDate(item.created_jalali)}</>,aside:value,action:btn};})}/>
      <div className="flex items-center gap-2"><button className="pc-button pc-button-outline" disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-LIMIT))}>قبلی</button><span>{formatInt(data.total)} رکورد</span><button className="pc-button pc-button-outline" disabled={offset+LIMIT>=data.total} onClick={()=>setOffset(offset+LIMIT)}>بعدی</button></div>
    </>}{opened&&<ReceiptDialog scope={scope} reference={opened} onClose={()=>setOpened(null)}/>}
  </div>;
}
