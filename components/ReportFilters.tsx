"use client";

import { useState } from "react";
import { JalaliDateField } from "@/components/JalaliDateField";
import { addJalaliDays, todayJalali } from "@/lib/jalali";
import { formatDate } from "@/lib/format";

export type NamedOption = {id:number;name:string};
export type DateRange = {start:string;end:string};
export const recentPeriod = (days=30):DateRange => ({start:addJalaliDays(todayJalali(),1-days),end:todayJalali()});
export function DateRangeControl({ value,onChange,optional=false }: { value:DateRange; onChange:(v:DateRange)=>void; optional?:boolean }) {
  const [open,setOpen]=useState<"start"|"end"|null>(null);
  return <div className="space-y-2"><div className="flex flex-wrap items-center gap-2">
    <button type="button" className="pc-button pc-button-outline" aria-expanded={open==="start"} onClick={()=>setOpen(open==="start"?null:"start")}>از {formatDate(value.start)}</button>
    <button type="button" className="pc-button pc-button-outline" aria-expanded={open==="end"} onClick={()=>setOpen(open==="end"?null:"end")}>تا {formatDate(value.end)}</button>
    {[1,7,30].map(days=><button key={days} className="pc-button pc-button-soft" type="button" onClick={()=>{onChange(recentPeriod(days));setOpen(null);}}>{days===1?"امروز":days===7?"۷ روز اخیر":"۳۰ روز اخیر"}</button>)}
    {optional&&<button className="pc-button pc-button-outline" type="button" onClick={()=>{onChange({start:"",end:""});setOpen(null);}}>همهٔ تاریخ‌ها</button>}
  </div>{open&&<div className="max-w-sm"><JalaliDateField value={value[open] || todayJalali()} onChange={date=>{onChange({...value,start:open==="start"?date:(value.start||date),end:open==="end"?date:(value.end||date)});setOpen(null);}} minExclusive={open==="end"&&value.start?addJalaliDays(value.start,-1):undefined} maxExclusive={open==="start"&&value.end?addJalaliDays(value.end,1):undefined}/></div>}</div>;
}
export function SelectOption({label,selected,onChange,options}: {label:string;selected:string;onChange:(v:string)=>void;options:NamedOption[]}) {
  return <label className="pc-field"><span className="pc-field-label">{label}</span><select className="pc-input" value={selected} onChange={e=>onChange(e.target.value)}><option value="">همه</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>;
}
