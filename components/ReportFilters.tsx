"use client";

import { JalaliDateField, useCalendarDisclosure } from "@/components/JalaliDateField";
import { addJalaliDays, todayJalali } from "@/lib/jalali";
import { formatDate } from "@/lib/format";

export type NamedOption = {id:number;name:string};
export type DateRange = {start:string;end:string};
export const recentPeriod = (days=30):DateRange => ({start:addJalaliDays(todayJalali(),1-days),end:todayJalali()});
export function DateRangeControl({ value,onChange,optional=false }: { value:DateRange; onChange:(v:DateRange)=>void; optional?:boolean }) {
  const { open, calendarId, triggerProps, close } = useCalendarDisclosure<"start" | "end">();
  return <div className="space-y-2"><div className="flex flex-wrap items-center gap-2">
    <button type="button" className="pc-button pc-button-outline" {...triggerProps("start")}>از {formatDate(value.start)}</button>
    <button type="button" className="pc-button pc-button-outline" {...triggerProps("end")}>تا {formatDate(value.end)}</button>
    {[1,7,30].map(days=><button key={days} className="pc-button pc-button-soft" type="button" onClick={()=>{onChange(recentPeriod(days));close(false);}}>{days===1?"امروز":days===7?"۷ روز اخیر":"۳۰ روز اخیر"}</button>)}
    {optional&&<button className="pc-button pc-button-outline" type="button" onClick={()=>{onChange({start:"",end:""});close(false);}}>همهٔ تاریخ‌ها</button>}
    </div>
    <div id={calendarId} className="max-w-sm" hidden={!open}>
      {open&&<JalaliDateField key={open} value={value[open] || todayJalali()} onEscape={close}
        onChange={date=>{onChange({...value,start:open==="start"?date:(value.start||date),end:open==="end"?date:(value.end||date)});close();}}
        minExclusive={open==="end"&&value.start?addJalaliDays(value.start,-1):undefined}
        maxExclusive={open==="start"&&value.end?addJalaliDays(value.end,1):undefined}/>}
    </div>
  </div>;
}
export function SelectOption({label,selected,onChange,options}: {label:string;selected:string;onChange:(v:string)=>void;options:NamedOption[]}) {
  return <label className="pc-field"><span className="pc-field-label">{label}</span><select className="pc-input" value={selected} onChange={e=>onChange(e.target.value)}><option value="">همه</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>;
}
