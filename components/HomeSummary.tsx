"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatDays,formatGb,formatInt,formatDate,STATUS_LABEL } from "@/lib/format";
import { IconTile,type IconName } from "@/components/Icons";
import { ActionLink } from "@/components/Design";
import type { Scope,LedgerRow } from "@/components/FinancialActivity";
import type { SubscriptionPresence, SubscriptionRow } from "@/lib/types";
import { ConnectionTime, pollVisiblePresence, presenceLabel, usePresenceExpired } from "@/components/SubscriptionPresence";
import { Money } from "@/components/FinancialActivity";

export type Summary = {subscription_count:number; states:Record<string,number>;near_expiry_count:number;near_expiry:SubscriptionRow[];recent:LedgerRow[];panels?:number;products?:number;partners?:number;username?:string;display_name?:string|null;sales_suspended?:boolean;buyable_product_count?:number;balance_toman?:number;account_key?:string;wallet_fingerprint?:string;credits?:{id:number;name:string;credit_gb:string;credit_days:number}[];presence?:SubscriptionPresence};
export function useHomeSummary(scope:Scope){
  const [summary,setSummary]=useState<Summary|null>(null);const [error,setError]=useState("");
  useEffect(()=>{let active=true;api<Summary>(`/${scope}/home-summary`).then(v=>active&&setSummary(v)).catch(err=>active&&setError(err.message));return()=>{active=false;};},[scope]);
  const enabled = Boolean(summary?.presence && summary.presence.status !== "unsupported");
  useEffect(() => {
    if (!enabled) return;
    return pollVisiblePresence(async (current) => {
      const presence = await api<SubscriptionPresence>(`/${scope}/home-summary/presence`);
      if (current()) setSummary((previous) => previous ? {...previous, presence} : null);
      return presence.status !== "unsupported";
    });
  }, [scope, enabled]);
  return {summary,error};
}
export function Metric({icon,label,value,href}: {icon:IconName;label:string;value?:number;href:string}){
  return <Link href={href} className="pc-card flex items-center gap-3 min-w-0"><IconTile name={icon}/><div className="min-w-0"><p className="pc-quiet">{label}</p><strong className="text-2xl">{value===undefined?"—":formatInt(value)}</strong></div></Link>;
}
export function SubscriptionsOverview({summary,scope}: {summary:Summary;scope:Scope}){
  const total=Math.max(1,summary.subscription_count);
  const presence = summary.presence;
  const expired = usePresenceExpired(presence);
  const online = expired || presence?.status === "stale" ? null : presence?.online_count;
  const partial = presence?.coverage === "partial";
  return <div className="grid gap-4 lg:grid-cols-2"><section className="pc-card"><div className="mb-3 flex items-center justify-between"><h2 className="pc-section-title !mb-0">وضعیت اشتراک‌ها</h2><Link className="pc-positive-text text-sm" href={`/${scope}/subscriptions`}>همه</Link></div>
    <Link href={`/${scope}/subscriptions?presence=online`} className="mb-3 flex flex-wrap justify-between gap-x-2 rounded">
      <span className="pc-positive-text">{partial ? "اشتراک‌های آنلاین در پوشش نود" : "اشتراک‌های آنلاین"}</span>
      <span className="pc-quiet">{online != null ? formatInt(online) : presenceLabel(presence, expired)}</span>
    </Link>
    <ConnectionTime presence={presence}/>
    <p className="pc-quiet mb-3">وضعیت ثبت‌شده؛ مصرف زنده در این خلاصه خوانده نمی‌شود.</p>{Object.entries(summary.states).map(([key,count])=><Link key={key} href={`/${scope}/subscriptions?status=${key}`} className="block py-2"><div className="flex items-center justify-between mb-1"><span>{STATUS_LABEL[key]??key}</span><strong>{formatInt(count)}</strong></div><div className="h-2 rounded-full" style={{background:"var(--pc-border)"}}><span className="block h-full rounded-full" style={{width:`${count*100/total}%`,background:key==="active"?"var(--pc-brand)":key==="expired"?"var(--pc-muted)":"var(--pc-danger)"}}/></div></Link>)}</section>
    <section className="pc-card"><div className="flex items-center justify-between mb-3"><h2 className="pc-section-title !mb-0">نزدیک انقضا</h2><strong>{formatInt(summary.near_expiry_count)}</strong></div><p className="pc-quiet mb-3">تا پایان روز هفتم آینده، بر اساس زمان تهران</p>
      {summary.near_expiry.length===0?<p>اشتراک نزدیک انقضا وجود ندارد.</p>:<ul className="space-y-2">{summary.near_expiry.map(row=><li key={row.id} className="flex justify-between items-center gap-3"><Link href={`/${scope}/subscriptions/${row.id}`} className="pc-positive-text"><bdi>{row.username}</bdi></Link><span className="pc-quiet">{formatDate(row.expired_jalali)}</span></li>)}</ul>}
      <div className="mt-4"><ActionLink href={`/${scope}/subscriptions?status=near_expiry`} secondary>مشاهدهٔ همه</ActionLink></div>
    </section></div>;
}
export function CreditSummary({summary}: {summary:Summary}){
  return <section className="pc-card"><div className="flex justify-between items-center mb-3"><h2 className="pc-section-title !mb-0">اعتبار محصولات</h2><Link className="pc-positive-text" href="/partner/products">مشاهدهٔ همه</Link></div>{!summary.credits?.length?<p className="pc-quiet">اعتبار محصولی ثبت نشده است.</p>:<ul className="space-y-3">{summary.credits.map(c=><li key={c.id} className="flex flex-wrap justify-between items-center gap-2"><strong>{c.name}</strong><div className="flex gap-3"><Money value={c.credit_gb} format={formatGb}/><Money value={c.credit_days} format={formatDays}/></div></li>)}</ul>}</section>;
}
