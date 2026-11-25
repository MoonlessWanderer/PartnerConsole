"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button, inputClass } from "@/components/ui";
import { JalaliDateField } from "@/components/JalaliDateField";
import { formatDate } from "@/lib/format";

export const filterKeys = ["product_id", "panel_id", "partner_id", "status", "expiry_from", "expiry_to"] as const;
export function subscriptionQuery(params: URLSearchParams, admin = false) {
  const result = new URLSearchParams();
  for (const key of ["q", "offset", ...filterKeys]) {
    if (key === "partner_id" && !admin) continue;
    const value = params.get(key);
    if (value) result.set(key, value);
  }
  return result;
}
type Option = { id:number; name?:string; username?:string };
export function SubscriptionFilters({ role, query, onChange }: {role:"admin"|"partner"; query:string; onChange:(value:URLSearchParams)=>void}) {
  const [options,setOptions] = useState<{products:Option[];partners:Option[];panels:Option[]}>({products:[],partners:[],panels:[]});
  const [error,setError] = useState("");
  const [dateOpen,setDateOpen] = useState<"expiry_from"|"expiry_to"|null>(null);
  const params = new URLSearchParams(query);
  useEffect(()=>{
    let alive=true;
    async function load(){
      const product = await api<{items:Option[]}>(`/${role}/products`);
      const [partners,panels] = role === "admin" ? await Promise.all([
        api<{items:Option[]}>("/admin/partners?limit=200"),api<{items:Option[]}>("/admin/panels"),
      ]) : [{items:[]},{items:[]}];
      if(alive)setOptions({products:product.items,partners:partners.items,panels:panels.items});
    }
    load().catch(()=>{if(alive)setError("دریافت گزینه‌های فیلتر ممکن نشد.");});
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
      {selector("product_id","محصول",options.products)}
      {role==="admin"&&selector("partner_id","همکار",options.partners)}
      {role==="admin"&&selector("panel_id","پنل",options.panels)}
      <label className="pc-quiet">وضعیت<select className={inputClass+" w-full"} value={params.get("status")||""} onChange={e=>set("status",e.target.value)}><option value="">همه</option><option value="active">فعال</option><option value="expired">منقضی</option><option value="banned">مسدود</option><option value="banned_partner">مسدودی همکار</option><option value="near_expiry">نزدیک انقضا (۷ روز)</option></select></label>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {(["expiry_from","expiry_to"] as const).map(key=><Button key={key} type="button" tone="ghost" onClick={()=>setDateOpen(dateOpen===key?null:key)}>{key==="expiry_from"?"انقضا از":"انقضا تا"}: {params.get(key)?formatDate(params.get(key)):"انتخاب تاریخ"}</Button>)}
      {!!active&&<Button type="button" tone="ghost" onClick={()=>{const next=new URLSearchParams(query);filterKeys.forEach(key=>next.delete(key));next.delete("offset");onChange(next);setDateOpen(null);}}>پاک کردن فیلترها ({active.toLocaleString("fa-IR")})</Button>}
    </div>
    {dateOpen&&<div className="max-w-sm"><JalaliDateField value={params.get(dateOpen)||""} onChange={value=>{set(dateOpen,value);setDateOpen(null);}}/></div>}
    {error&&<p role="alert" className="pc-quiet">{error}</p>}
  </div>;
}
