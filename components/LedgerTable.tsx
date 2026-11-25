"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { ASSET_LABEL, REASON_LABEL, formatAmount,formatDate,formatInt } from "@/lib/format";
import { PageHead, ResponsiveTable } from "@/components/Design";
import { Banner } from "@/components/ui";
import { DateRangeControl,SelectOption,type NamedOption,type DateRange } from "@/components/ReportFilters";
import { Money,ReceiptDialog,eventName,type LedgerRow,type Scope } from "@/components/FinancialActivity";

const LIMIT=25;
const actorName=(actor:string)=>actor==="admin"?"مدیر":actor==="partner"?"همکار":"سیستم";
export function RecentTransactions({scope, rows}: {scope:Scope;rows:LedgerRow[]}) {
  const [opened,setOpened]=useState<number|null>(null);
  return <section className="pc-card"><div className="flex items-center justify-between gap-3 mb-4"><h2 className="pc-section-title !mb-0">تراکنش‌های اخیر</h2><Link className="pc-positive-text text-sm font-bold" href={`/${scope}/ledger`}>مشاهدهٔ همه</Link></div>
    {rows.length===0?<p className="pc-quiet">تراکنشی ثبت نشده است.</p>:<ul className="space-y-2">{rows.map(row=><li key={row.id} className="pc-list-row" style={{display:"flex"}}><div className="flex-1 min-w-0"><button type="button" className="font-bold text-right" onClick={()=>setOpened(row.id)}>{eventName(row.reason)}</button><p className="pc-quiet">{scope==="admin"&&row.partner_username&&<bdi>{row.partner_username} · </bdi>}{row.product_name&&<>{row.product_name} · </>}{formatDate(row.created_jalali)}</p></div><span className={Number(row.amount)<0?"pc-danger-text":"pc-positive-text"}><Money value={row.amount} format={v=>formatAmount(row.asset,v)}/></span></li>)}</ul>}
    {opened!=null&&<ReceiptDialog scope={scope} reference={{source:"ledger",id:opened}} onClose={()=>setOpened(null)}/>}
  </section>;
}
export default function LedgerPage({scope,partnerId,embedded=false}: {scope:Scope;partnerId?:number;embedded?:boolean}) {
  const [rows,setRows]=useState<LedgerRow[]|null>(null);const [total,setTotal]=useState(0);const [error,setError]=useState("");
  const [options,setOptions]=useState<{products:NamedOption[];partners:NamedOption[]}>({products:[],partners:[]});
  const [partner,setPartner]=useState(partnerId?String(partnerId):"");const [product,setProduct]=useState("");const [asset,setAsset]=useState("");const [reason,setReason]=useState("");
  const [range,setRange]=useState<DateRange>({start:"",end:""});const [offset,setOffset]=useState(0);const [opened,setOpened]=useState<number|null>(null);
  useEffect(()=>{
    if(partnerId){setPartner(String(partnerId));return;}
    if(scope==="admin")setPartner(new URLSearchParams(window.location.search).get("partner_id")??"");
  },[scope,partnerId]);
  useEffect(()=>{let active=true;api<typeof options>(`/${scope}/finance/options`).then(v=>active&&setOptions(v)).catch(err=>active&&setError(err.message));return()=>{active=false;};},[scope]);
  useEffect(()=>{let active=true;setRows(null);setError("");const query=new URLSearchParams({limit:String(LIMIT),offset:String(offset)});
    if(scope==="admin"&&partner)query.set("partner_id",partner);if(product)query.set("product_id",product);if(asset)query.set("asset",asset);if(reason)query.set("reason",reason);if(range.start)query.set("start",range.start);if(range.end)query.set("end",range.end);
    api<{items:LedgerRow[];total:number}>(`/${scope}/finance/ledger?${query}`).then(r=>{if(active){setRows(r.items);setTotal(r.total);}}).catch(err=>active&&setError(err.message));return()=>{active=false;};
  },[scope,partner,product,asset,reason,range.start,range.end,offset]);
  function filter(setter:(v:string)=>void,v:string){setter(v);setOffset(0);}
  const columns=["دلیل",...(scope==="admin"?["همکار"]:[]),"دارایی","مقدار","محصول","اشتراک","عامل","زمان","رسید"];
  return <div className="space-y-4">{!embedded&&<PageHead title={scope==="admin"?"دفترکل":"کیف پول و دفترکل"} description="سوابق تغییر موجودی، اعتبار حجم و اعتبار روز؛ دارایی‌ها جداگانه نمایش داده می‌شوند."/>}
    <section className="pc-card space-y-3"><h2 className="pc-section-title">فیلتر دفترکل</h2><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {scope==="admin"&&!partnerId&&<SelectOption label="همکار" selected={partner} onChange={v=>filter(setPartner,v)} options={options.partners}/>}<SelectOption label="محصول" selected={product} onChange={v=>filter(setProduct,v)} options={options.products}/>
      <label className="pc-field"><span className="pc-field-label">دارایی</span><select className="pc-input" value={asset} onChange={e=>filter(setAsset,e.target.value)}><option value="">همه</option>{Object.entries(ASSET_LABEL).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label className="pc-field"><span className="pc-field-label">نوع تراکنش</span><select className="pc-input" value={reason} onChange={e=>filter(setReason,e.target.value)}><option value="">همه</option>{Object.entries(REASON_LABEL).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    </div><DateRangeControl optional value={range} onChange={v=>{setRange(v);setOffset(0);}}/><button className="pc-button pc-button-outline" type="button" onClick={()=>{setPartner(partnerId?String(partnerId):"");setProduct("");setAsset("");setReason("");setRange({start:"",end:""});setOffset(0);}}>پاک‌کردن فیلترها</button></section>
    {error?<Banner>{error}</Banner>:rows===null?<p role="status" className="pc-card">در حال بارگیری دفترکل…</p>:<><ResponsiveTable label="دفترکل" icon="receipt" columns={columns} rows={rows.map(row=>{
      const reasonLabel=eventName(row.reason), amount=<bdi className={Number(row.amount)<0?"pc-danger-text":"pc-positive-text"}><Money value={row.amount} format={v=>formatAmount(row.asset,v)}/></bdi>;
      const subscription=row.subscription_id&&row.subscription_username?<Link className="pc-positive-text" href={`/${scope}/subscriptions/${row.subscription_id}`}><bdi>{row.subscription_username}</bdi></Link>:"—";
      const btn=<button className="pc-button pc-button-outline" type="button" onClick={()=>setOpened(row.id)}>رسید</button>;
      return {id:row.id,cells:[reasonLabel,...(scope==="admin"?[<bdi key="owner">{row.partner_username??"—"}</bdi>]:[]),ASSET_LABEL[row.asset]??row.asset,amount,row.product_name??"—",subscription,actorName(row.actor_type),formatDate(row.created_jalali),btn],title:reasonLabel,summary:<>{row.product_name&&<>{row.product_name} · </>}{subscription!=="—"&&<>{subscription} · </>}{actorName(row.actor_type)} · {formatDate(row.created_jalali)}</>,aside:amount,action:btn};
    })}/><div className="flex items-center gap-3"><button type="button" className="pc-button pc-button-outline" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-LIMIT))}>قبلی</button><span>{formatInt(total)} رکورد</span><button type="button" className="pc-button pc-button-outline" disabled={offset+LIMIT>=total} onClick={()=>setOffset(offset+LIMIT)}>بعدی</button></div></>}
    {opened!=null&&<ReceiptDialog scope={scope} reference={{source:"ledger",id:opened}} onClose={()=>setOpened(null)}/>}
  </div>;
}
