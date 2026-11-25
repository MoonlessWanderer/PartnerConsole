"use client";
import { Skeleton } from "@/components/ui";

import { useEffect,useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { formatDate,formatInt } from "@/lib/format";
import { Icon } from "@/components/Icons";
import { Modal } from "@/components/Modal";
import { eventName,eventStatus,ReceiptDialog,type ReceiptRef,type Scope } from "@/components/FinancialActivity";

type Notice={id:string;source:ReceiptRef["source"]|"account";source_id:number;kind:string;status:string;read:boolean;created_jalali:string|null};
type Notices={items:Notice[];unread:number;total:number};
const LIMIT=25;
export function NotificationCenter({role}:{role:Scope}){
  const [open,setOpen]=useState(false);const [data,setData]=useState<Notices|null>(null);const [error,setError]=useState("");const [receipt,setReceipt]=useState<ReceiptRef|null>(null);const [offset,setOffset]=useState(0);
  function refresh(next=offset){setError("");api<Notices>(`/${role}/notifications?offset=${next}&limit=${LIMIT}`).then(setData).catch(err=>setError(err.message));}
  useEffect(()=>{let active=true;setData(null);setOffset(0);api<Notices>(`/${role}/notifications?limit=${LIMIT}`).then(v=>active&&setData(v)).catch(e=>active&&setError(e.message));return()=>{active=false;};},[role]);
  function markRead(item:Notice){setError("");api(`/${role}/notifications/${encodeURIComponent(item.id)}/read`,{method:"POST"}).then(()=>refresh()).catch(e=>setError(e.message));}
  function page(next:number){setOffset(next);refresh(next);}
  return <><button className="pc-tool relative" type="button" aria-label={`اعلان‌های مهم${data?.unread?`، ${formatInt(data.unread)} خوانده‌نشده`:""}`} title="اعلان‌های مهم" onClick={()=>{setOpen(true);page(0);}}><Icon name="bell"/>{!!data?.unread&&<span className="absolute -top-1 -right-1 rounded-full bg-red-700 text-white px-1 text-[10px]">{formatInt(data.unread)}</span>}</button>
    {open&&!receipt&&<Modal title="اعلان‌های مهم" error={error} onClose={()=>setOpen(false)}>{!data&&!error?<Skeleton label="در حال دریافت اعلان‌ها…" lines={2}/>:data?.items.length===0?<p className="pc-quiet">اعلان مهمی وجود ندارد.</p>:<><ul className="space-y-3">{data?.items.map(item=><li className="pc-card !p-3" key={item.id}><div className="flex gap-2 items-start"><span className={`pc-badge ${item.read?"":"pc-tone-warn"}`}>{item.read?"خوانده شده":"جدید"}</span><div className="flex-1"><strong>{eventName(item.kind)}{item.source!=="account"&&<> · {eventStatus(item.status)}</>}</strong><p className="pc-quiet">زمان ثبت: {formatDate(item.created_jalali)}</p></div></div><div className="flex gap-2 flex-wrap mt-2">{item.source==="account"?<Link className="pc-button pc-button-outline" href={`/${role}/account`} onClick={()=>setOpen(false)}>امنیت حساب</Link>:<button className="pc-button pc-button-outline" type="button" onClick={()=>setReceipt({id:item.source_id,source:item.source as ReceiptRef["source"]})}>مشاهدهٔ رویداد</button> }{!item.read&&<button type="button" className="pc-button pc-button-soft" onClick={()=>markRead(item)}>خوانده شد</button>}</div></li>)}</ul>{data&&<div className="mt-4 flex gap-2 items-center"><button type="button" className="pc-button pc-button-outline" disabled={!offset} onClick={()=>page(Math.max(0,offset-LIMIT))}>قبلی</button><span>{formatInt(data.unread)} خوانده نشده</span><button type="button" className="pc-button pc-button-outline" disabled={offset+LIMIT>=data.total} onClick={()=>page(offset+LIMIT)}>بعدی</button></div>}</>}</Modal>}
    {receipt&&<ReceiptDialog scope={role} reference={receipt} onClose={()=>setReceipt(null)}/>}
  </>;
}
