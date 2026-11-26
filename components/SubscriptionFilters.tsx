"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button, inputClass } from "@/components/ui";
import { JalaliDateField, useCalendarDisclosure } from "@/components/JalaliDateField";
import { formatDate } from "@/lib/format";
import { FinanceOption } from "@/components/FinanceOption";

export const filterKeys = ["product_id", "panel_id", "partner_id", "status", "expiry_from", "expiry_to", "presence"] as const;
export function subscriptionQuery(params: URLSearchParams, admin = false) {
  const result = new URLSearchParams();
  for (const key of ["q", "offset", ...filterKeys]) {
    if (key === "partner_id" && !admin) continue;
    const value = params.get(key);
    if (key === "presence" && value !== "online") continue;
    if (value) result.set(key, value);
  }
  return result;
}
type Option = { id:number; name?:string; username?:string };
export function SubscriptionFilters({ role, query, onChange }: {role:"admin"|"partner"; query:string; onChange:(value:URLSearchParams)=>void}) {
  const [panels,setPanels] = useState<Option[]>([]);
  const [error,setError] = useState("");
  const { open:dateOpen, calendarId, triggerProps, close } = useCalendarDisclosure<"expiry_from" | "expiry_to">();
  const params = new URLSearchParams(query);
  useEffect(()=>{
    if(role!=="admin")return;
    let alive=true;
    api<{items:Option[]}>("/admin/panels").then(result=>{if(alive)setPanels(result.items);})
      .catch(()=>{if(alive)setError("دریافت گزینه‌های پنل ممکن نشد.");});
    return ()=>{alive=false;};
  },[role]);
  function set(key:string,value:string){
    const next = new URLSearchParams(query);
    if(value)next.set(key,value);else next.delete(key);
    next.delete("offset");onChange(next);
  }
  function selector(key:string,label:string,items:Option[]){return <label className="pc-quiet">{label}<select className={inputClass+" w-full"} value={params.get(key)||""} onChange={e=>set(key,e.target.value)}><option value="">همه</option>{items.map(item=><option key={item.id} value={item.id}>{item.name||item.username||item.id}</option>)}</select></label>}
  const active=filterKeys.filter(key=>params.has(key)).length;
  return <div className="space-y-3" aria-label="فیلترهای اشتراک">
    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
      <FinanceOption scope={role} kind="product" label="محصول" selected={params.get("product_id")||""} onChange={value=>set("product_id",value)}/>
      {role==="admin"&&<FinanceOption scope={role} kind="partner" label="همکار" selected={params.get("partner_id")||""} onChange={value=>set("partner_id",value)}/>}
      {role==="admin"&&selector("panel_id","پنل",panels)}
      <label className="pc-quiet">وضعیت<select className={inputClass+" w-full"} value={params.get("status")||""} onChange={e=>set("status",e.target.value)}><option value="">همه</option><option value="active">فعال</option><option value="expired">منقضی</option><option value="banned">مسدود</option><option value="banned_partner">مسدودی همکار</option><option value="near_expiry">نزدیک انقضا (۷ روز)</option></select></label>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {(["expiry_from","expiry_to"] as const).map(key=><button key={key} type="button" className="pc-button pc-button-outline" {...triggerProps(key)}>{key==="expiry_from"?"انقضا از":"انقضا تا"}: {params.get(key)?formatDate(params.get(key)):"انتخاب تاریخ"}</button>)}
      {!!active&&<Button type="button" tone="ghost" onClick={()=>{const next=new URLSearchParams(query);filterKeys.forEach(key=>next.delete(key));next.delete("offset");onChange(next);close(false);}}>پاک کردن فیلترها ({active.toLocaleString("fa-IR")})</Button>}
    </div>
    <div id={calendarId} className="max-w-sm" hidden={!dateOpen}>
      {dateOpen&&<JalaliDateField key={dateOpen} value={params.get(dateOpen)||""} onEscape={close} onChange={value=>{set(dateOpen,value);close();}}/>}
    </div>
    {error&&<p role="alert" className="pc-quiet">{error}</p>}
  </div>;
}
