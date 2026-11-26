"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { ASSET_LABEL, REASON_LABEL, formatAmount, formatDate, formatDays, formatGb, formatInt, formatToman } from "@/lib/format";
import { Facts } from "@/components/Design";
import { Skeleton, Banner } from "@/components/ui";
import { Modal } from "@/components/Modal";
import { FinancialValue } from "@/components/Preferences";
import { Icon } from "@/components/Icons";

export type Scope = "admin" | "partner";
export type LedgerRow = { id: number; partner_id: number; partner_username: string|null; asset: string; amount: string; product_id: number|null; product_name: string|null; subscription_id: number|null; subscription_username: string|null; reason: string; actor_type: string; actor_id?: number|null; created_jalali: string|null };
export type ReceiptRef = { source: "operation" | "ledger"; id: number };
export type Receipt = ReceiptRef & {
  kind: string; status: string; created_jalali: string|null; partner_id?: number; product_id?: number; product_name?: string|null;
  subscription_id?: number|null; username?: string|null; actor_type?: string|null; actor_id?: number|null;
  charge?: { toman: string|null; credit_gb: string|null; credit_days: string|null; need_gb: string|null; need_days: string|null };
  refund?: { gb: string|null; days: string|null; state: string|null }; old_cap?: string|null; new_cap?: string|null; old_end?: string|null; new_end?: string|null;
  price_per_gb?: string|null; price_per_day?: string|null; ledger_entry?: LedgerRow; historical_details_unavailable?: boolean;
};
export const eventName = (kind: string) => REASON_LABEL[kind] ?? ({ delete: "حذف اشتراک", ban: "مسدودسازی", unban: "رفع مسدودی", reset_link: "بازنشانی لینک", admin_adjust: "تعدیل اعتبار", password_changed: "تغییر رمز حساب", password_reset: "بازنشانی رمز توسط مدیر" } as Record<string,string>)[kind] ?? kind;
export const eventStatus = (status: string) => ({ completed: "قطعی", attention: "نیاز به رسیدگی", pending: "در حال تعیین تکلیف", failed: "ناموفق", closed: "بسته شده", recorded: "رکورد دفترکل" } as Record<string,string>)[status] ?? status;
const actorName = (actor?: string|null) => actor === "admin" ? "مدیر" : actor === "partner" ? "همکار" : actor === "system" ? "سیستم" : "در دسترس نیست";
export function Money({ value, format }: { value: string|number|null|undefined; format: (value: string|number)=>string }) {
  return <FinancialValue>{value == null ? "در دسترس نیست" : format(value)}</FinancialValue>;
}
function RefLabel({ scope, receipt }: { scope: Scope; receipt: Receipt }) {
  if (!receipt.username) return <span>—</span>;
  return receipt.subscription_id ? <Link className="pc-positive-text" href={`/${scope}/subscriptions/${receipt.subscription_id}`}><bdi>{receipt.username}</bdi></Link> : <bdi>{receipt.username}</bdi>;
}
export function ReceiptDialog({scope, reference, onClose}: {scope:Scope; reference:ReceiptRef; onClose:()=>void}) {
  const [receipt, setReceipt] = useState<Receipt|null>(null);
  const [error, setError] = useState("");
  useEffect(()=>{
    let active=true;
    setError(""); setReceipt(null);
    api<Receipt>(`/${scope}/finance/receipts/${reference.source}/${reference.id}`).then(value=>active&&setReceipt(value)).catch(err=>active&&setError(err.message));
    return()=>{active=false;};
  },[scope,reference.source,reference.id]);
  let rows: Array<[ReactNode,ReactNode]> = [];
  if (receipt) {
    rows = [["عملیات",eventName(receipt.kind)], ["شناسه",formatInt(receipt.id)], ["وضعیت", eventStatus(receipt.status)], ["زمان ثبت",formatDate(receipt.created_jalali)]];
    if (receipt.source === "operation") {
      rows.push(["محصول (لحظهٔ عملیات)", receipt.product_name ?? "در دسترس نیست"],["اشتراک",<RefLabel key="ref" receipt={receipt} scope={scope}/>], ["عامل", actorName(receipt.actor_type)]);
      if(receipt.charge && ["create","increase","reset_traffic"].includes(receipt.kind)) {
        rows.push([receipt.status==="completed"?"برداشت قطعی تومان":"تومان ثبت‌شده در قصد عملیات",<Money key="toman" value={receipt.charge.toman} format={formatToman}/>], ["اعتبار حجم",<Money key="gb" value={receipt.charge.credit_gb} format={formatGb}/>], ["اعتبار روز",<Money key="days" value={receipt.charge.credit_days} format={formatDays}/>]);
      }
      if(receipt.refund?.state) rows.push([receipt.refund.state === "credited" ? "حجم برگشتی قطعی" : "حجم برگشتی (هنوز قطعی نیست)",<Money key="gb_back" value={receipt.refund.gb} format={formatGb}/>], [receipt.refund.state === "credited" ? "روز برگشتی قطعی" : "روز برگشتی (هنوز قطعی نیست)",<Money key="days_back" value={receipt.refund.days} format={formatDays}/>]);
      if(receipt.old_cap!=null || receipt.new_cap != null) rows.push(["سقف پیشین",<Money key="before" value={receipt.old_cap} format={formatGb}/>],["سقف بعدی",<Money key="after" value={receipt.new_cap} format={formatGb}/>]);
      if(receipt.old_end!=null || receipt.new_end!=null) rows.push(["پایان پیشین",formatDate(receipt.old_end)],["پایان بعدی",formatDate(receipt.new_end)]);
      rows.push(["نرخ تاریخی گیگ",<Money key="rate_gb" value={receipt.price_per_gb} format={formatToman}/>], ["نرخ تاریخی روز",<Money key="rate_day" value={receipt.price_per_day} format={formatToman}/>]);
    }
    if (receipt.ledger_entry) {
      const entry=receipt.ledger_entry;
      rows.push(["ردیف دفترکل",formatInt(entry.id)], ["دارایی",ASSET_LABEL[entry.asset]??entry.asset], ["تغییر ثبت‌شده",<Money key="amount" value={entry.amount} format={v=>formatAmount(entry.asset,v)}/>],["نام جاری محصول",entry.product_name??"—"],["عامل ثبت",actorName(entry.actor_type)]);
    }
  }
  return <Modal title="رسید داخلی" onClose={onClose} error={error}>
    {!receipt && !error && <Skeleton label="در حال دریافت اطلاعات رسید…"/>}
    {receipt && <><div className="mb-3"><span className={`pc-badge ${receipt.status === "completed" ? "pc-tone-ok" : "pc-tone-warn"}`}>{eventStatus(receipt.status)}</span></div>
      {receipt.status !== "completed" && receipt.source==="operation" && <div className="mb-3"><Banner>این عملیات نتیجهٔ قطعی موفق ندارد. مقادیر ثبت‌شده به معنی تسویهٔ قطعی نیستند.</Banner></div>}
      {receipt.historical_details_unavailable && <p className="pc-quiet mb-3">ارتباط معتبر این ردیف با یک عملیات تاریخی ثبت نشده؛ فقط دادهٔ واقعی دفترکل نمایش داده می‌شود.</p>}
      <Facts rows={rows}/></>}
    <button className="pc-button pc-button-outline mt-4 w-full" type="button" onClick={onClose}>بستن</button>
  </Modal>;
}
export function ActivityTimeline({ scope, subscriptionId, partnerId, limit=12, refreshVersion=0 }: {
  scope: Scope; subscriptionId?:number; partnerId?:number; limit?:number; refreshVersion?:number;
}) {
  const [items,setItems]=useState<Receipt[]|null>(null);
  const [error,setError]=useState("");
  const [opened,setOpened]=useState<ReceiptRef|null>(null);
  useEffect(()=>{
    let active=true;
    setItems(null); setError("");
    const query=new URLSearchParams({limit:String(limit)});
    if(subscriptionId)query.set("subscription_id",String(subscriptionId));
    if(scope==="admin"&&partnerId)query.set("partner_id",String(partnerId));
    api<{items:Receipt[]}>(`/${scope}/finance/timeline?${query}`).then(result=>active&&setItems(result.items)).catch(err=>active&&setError(err.message));
    return()=>{active=false;};
  },[scope,subscriptionId,partnerId,limit,refreshVersion]);
  return <section className="pc-card my-4"><h2 className="pc-section-title">روند رویدادهای مالی و اشتراک</h2>
    {error?<Banner>{error}</Banner>:items===null?<Skeleton label="در حال بارگیری رویدادها…" lines={2}/>:items.length===0?<p className="pc-quiet">هنوز رویدادی برای نمایش ثبت نشده است.</p>:<ol className="space-y-2">
      {items.map(item=><li key={`${item.source}:${item.id}`} className="pc-list-row" style={{display:"flex"}}><Icon name="clock"/><div className="flex-1 min-w-0"><strong>{eventName(item.kind)}</strong><p className="pc-quiet">{eventStatus(item.status)} · {formatDate(item.created_jalali)} {item.username&&<> · <bdi>{item.username}</bdi></>}</p></div><button type="button" className="pc-button pc-button-outline" onClick={()=>setOpened(item)}>رسید</button></li>)}
    </ol>}
    {opened&&<ReceiptDialog scope={scope} reference={opened} onClose={()=>setOpened(null)}/>}
  </section>;
}
