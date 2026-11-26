"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ActivityTimeline } from "@/components/FinancialActivity";
import { SubscriptionFilters, subscriptionQuery } from "@/components/SubscriptionFilters";
import { ConnectionTime, pollVisiblePresence, presenceLabel, SubscriptionConnection, UnavailableOnlineFilter,
  useDetailPresence, usePresenceExpired } from "@/components/SubscriptionPresence";
import { api } from "@/lib/api";
import { partnerSubscriptionReturn } from "@/lib/partner-context";
import { STATUS_LABEL, formatDate, formatDays, formatGb, formatInt } from "@/lib/format";
import type { SubscriptionPage, SubscriptionRow } from "@/lib/types";
import { Skeleton, Badge, Banner, Button, inputClass } from "@/components/ui";
import { ActionLink, Facts, PageHead, ResponsiveTable } from "@/components/Design";
import { Icon, IconTile } from "@/components/Icons";
import { Modal } from "@/components/Modal";
import { UsageMeter, nonnegativeGb } from "@/components/UsageMeter";

const root="/admin/subscriptions";
function badge(row: SubscriptionRow) {
  return <Badge tone={row.status==="active"?"ok":row.status==="expired"?"warn":row.status.startsWith("banned")?"bad":"slate"}>{STATUS_LABEL[row.status]||row.status}</Badge>;
}

function Index() {
  const router=useRouter();
  const params=useSearchParams();
  const query=params.get("q")||"";
  const listQuery=subscriptionQuery(new URLSearchParams(params.toString()),true).toString();
  const onlineFilter=params.get("presence")==="online";
  const rawOffset=Number(params.get("offset")||0);
  const offset=Number.isSafeInteger(rawOffset)&&rawOffset>=0?rawOffset:0;
  const pageSize=50;
  const [data,setData]=useState<SubscriptionPage|null>(null);
  const [draft,setDraft]=useState(query);
  const [error,setError]=useState("");
  const expired=usePresenceExpired(data?.presence);
  const total=data?.total;
  const items=data?.items;
  useEffect(()=>setDraft(query),[query]);
  useEffect(()=>{
    let initial=true;
    setData(null);setError("");
    const apiParams=new URLSearchParams(listQuery);apiParams.set("limit",String(pageSize));apiParams.set("offset",String(offset));
    return pollVisiblePresence(async (current)=>{
      const result=await api<SubscriptionPage>(root+"?"+apiParams.toString());
      if(current()){setData(result);setError("");initial=false;}
      return result.presence != null && result.presence.status !== "unsupported";
    }, {immediate:true,onError:(err)=>{if(initial)setError(err instanceof Error?err.message:"دریافت اشتراک‌ها ممکن نشد.");}});
  },[listQuery,offset]);
  function visit(q:string) {
    const next=new URLSearchParams(listQuery);next.delete("offset");if(q)next.set("q",q);else next.delete("q");
    setFilter(next);
  }
  function setFilter(next:URLSearchParams){router.replace(next.size?root+"?"+next.toString():root,{scroll:false});}
  function page(value:number){const next=new URLSearchParams(listQuery);if(value>0)next.set("offset",String(value));else next.delete("offset");setFilter(next);}
  return <div className="space-y-4">
    <PageHead title="اشتراک‌ها" description="مشاهده و مدیریت دسترسی اشتراک‌ها" />
    <form className="pc-card flex flex-wrap gap-2" role="search" onSubmit={event=>{event.preventDefault();visit(draft.trim());}}>
      <input className={inputClass+" flex-1 min-w-0"} aria-label="نام کاربری" placeholder="جست‌وجوی نام کاربری" dir="ltr" value={draft} onChange={e=>setDraft(e.target.value)} />
      <Button type="submit" tone="ghost"><Icon name="search"/>جست‌وجو</Button>
      {draft && <Button tone="ghost" onClick={()=>{setDraft("");visit("");}}>پاک‌کردن</Button>}
    </form>
    <div className="pc-card"><SubscriptionFilters role="admin" query={listQuery} onChange={setFilter}/></div>
    {total!=null&&!(onlineFilter&&expired)&&<p role="status" className="pc-quiet">{formatInt(total)} اشتراک
      {onlineFilter&&(data?.presence?.coverage==="partial"?" آنلاین در پوشش نود":" آنلاین")}</p>}
    {onlineFilter&&!expired&&total!=null&&<ConnectionTime presence={data?.presence}/>}
    {error ? <Banner>{error}</Banner> : !items ? <Skeleton/> : onlineFilter&&(total==null||expired) ?
      <UnavailableOnlineFilter path={root} query={listQuery} presence={data?.presence} expired={expired}/> :
      <ResponsiveTable label="اشتراک‌ها" icon="layers" columns={["نام کاربری","همکار","محصول","مصرف / سقف حجم","انقضا","مانده روز","وضعیت","جزئیات"]}
        empty={onlineFilter?"در این محدوده اشتراک آنلاینی نیست.":query?"اشتراکی با این نام کاربری پیدا نشد.":"اشتراکی نیست."} rows={items.map(row=>{
          const name=<bdi dir="ltr">{row.username}</bdi>;
          const status=badge(row);
          const action=<ActionLink href={root+"/"+row.id+(listQuery?"?"+new URLSearchParams({listQuery}):"")} secondary>جزئیات</ActionLink>;
          const owner=<bdi dir="ltr">{row.partner_username}</bdi>;
          const used=row.used_gb==null?"نامشخص":formatGb(row.used_gb);
          const cap=formatGb(row.traffic_cap_gb);
          const expires=<bdi dir="ltr">{formatDate(row.expired_jalali)}</bdi>;
          const remaining=formatDays(row.days_left);
          const rowExpired=expired&&!!row.presence?.valid_until;
          return {id:row.id,cells:[name,owner,row.product_name,<>{used} / {cap}</>,expires,remaining,<>{status}<SubscriptionConnection presence={row.presence} expired={rowExpired}/></>,action],
            title:name,summary:<><p>{row.product_name} · {remaining} مانده</p><Facts rows={[
              ["همکار",owner],["مصرف",used],["سقف حجم",cap],["انقضا",expires],["اتصال",presenceLabel(row.presence,rowExpired)],
            ]}/></>,aside:status,action};
        })}/>}
    {total!=null&&!(onlineFilter&&expired)&&(total>pageSize||offset>0)&&<nav className="flex items-center gap-2" aria-label="صفحه‌بندی اشتراک‌ها"><Button tone="ghost" disabled={offset===0} onClick={()=>page(Math.max(0,offset-pageSize))}>صفحه قبل</Button><Button tone="ghost" disabled={offset+pageSize>=total} onClick={()=>page(offset+pageSize)}>صفحه بعد</Button></nav>}
  </div>;
}

function Detail({ id }: { id:string }) {
  const params=useSearchParams();
  const query=subscriptionQuery(new URLSearchParams(params.get("listQuery")||params.toString()),true).toString();
  const partnerBack=partnerSubscriptionReturn(params);
  const back=partnerBack??(query?root+"?"+query:root);
  const route=root+"/"+id;
  const [row,setRow]=useState<SubscriptionRow|null>(null);
  const presence=useDetailPresence(route,row?.presence);
  const expired=usePresenceExpired(presence);
  const [error,setError]=useState("");
  const [note,setNote]=useState("");
  const [customerNote,setCustomerNote]=useState("");
  const [editNote,setEditNote]=useState(false);
  const [copied,setCopied]=useState("");
  const [confirm,setConfirm]=useState(false);
  const [pending,setPending]=useState(false);
  const [timelineVersion,setTimelineVersion]=useState(0);
  const inFlight=useRef(false);
  useEffect(()=>{
    let active=true;
    api<SubscriptionRow>(route).then(data=>{if(active){setRow(data);setCustomerNote(data.note||"");}}).catch(err=>{if(active)setError(err.message);});
    return ()=>{active=false;};
  },[route]);

  async function changeAccess() {
    if(!row||inFlight.current) return;
    inFlight.current=true;setPending(true);setError("");setNote("");
    try {
      await api(route+(row.banned?"/unban":"/ban"),{method:"POST"});
      setConfirm(false);setNote("وضعیت دسترسی اشتراک تغییر کرد.");
      setTimelineVersion(version=>version+1);
      try { setRow(await api<SubscriptionRow>(route)); }
      catch { setError("وضعیت تغییر کرد، اما بارگیری مجدد اشتراک ممکن نشد."); }
    } catch(err) { setError(err instanceof Error?err.message:"تغییر مسدودی ناموفق بود"); }
    finally { inFlight.current=false;setPending(false); }
  }

  async function copy(value:string|null|undefined) {
    if(!value) return;
    setError(""); setNote("");
    try { await navigator.clipboard.writeText(value);setCopied(value);window.setTimeout(()=>setCopied(old=>old===value?"":old),1800);setNote("کپی شد."); }
    catch { setError("کپی لینک ممکن نشد."); }
  }

  async function saveCustomerNote(){
    if(!row||inFlight.current)return;
    inFlight.current=true;setPending(true);setError("");
    try{const updated=await api<SubscriptionRow>(route+"/note",{method:"POST",body:{note:customerNote}});setRow(old=>old?{...old,note:updated.note}:old);setEditNote(false);setNote("یادداشت ذخیره شد.");}
    catch(err){setError(err instanceof Error?err.message:"ذخیره ناموفق بود");}finally{inFlight.current=false;setPending(false);}
  }
  const action=row?.banned?"رفع مسدودیت":"مسدود کردن اشتراک";
  const warning=row?.banned?(row.blocked_by_partner_ban?"این اشتراک به‌صورت استثنایی آزاد می‌شود؛ حساب همکار همچنان مسدود خواهد بود.":"مسدودی این اشتراک برداشته می‌شود."):"با مسدود کردن، زمان اشتراک همچنان می‌گذرد.";
  const cap=nonnegativeGb(row?.traffic_cap_gb);
  const used=row?.live_error?null:nonnegativeGb(row?.used_gb);
  return <div className="space-y-4">
    <PageHead title="جزئیات اشتراک" back={{href:back,label:partnerBack?"همکار":"اشتراک‌ها"}}/>
    {error&&!confirm&&<Banner>{error}</Banner>}
    {note&&<Banner tone="ok">{note}</Banner>}
    {!row ? !error&&<Skeleton/> : <>
      <div className="pc-identity"><IconTile name="layers"/><div><bdi dir="ltr" className="break-all font-bold">{row.username}</bdi><Button tone="ghost" onClick={()=>copy(row.username)} label="کپی نام کاربری">{copied===row.username?"کپی شد":"کپی"}</Button><p className="pc-quiet">{row.product_name}</p></div><div className="ms-auto">{badge(row)}</div></div>
      <div className="pc-grid-two">
        <section className="pc-card"><h2 className="pc-section-title">مشخصات اشتراک</h2><Facts rows={[
          ["همکار",<bdi dir="ltr">{row.partner_username||"—"}</bdi>],["محصول",row.product_name||"—"],["پنل",row.panel_name||"—"],["سقف حجم",formatGb(row.traffic_cap_gb)],
          ["تاریخ انقضا",<bdi dir="ltr">{formatDate(row.expired_jalali)}</bdi>],["زمان باقی‌مانده",formatDays(row.days_left)],
          ["وضعیت اتصال",<>{presenceLabel(presence,expired)} <ConnectionTime presence={presence}/></>],
        ]}/></section>
        <section className="pc-card space-y-3"><h2 className="pc-section-title">مصرف ترافیک</h2>
          <UsageMeter usedGb={row.live_error ? null : row.used_gb} capGb={row.traffic_cap_gb} />
          {row.live_error ? <Banner>{row.live_error}</Banner> : <>
            {row.used_at_jalali&&<p className="pc-quiet">زمان دریافت: <bdi dir="ltr">{row.used_at_jalali}</bdi></p>}
            <Facts rows={[["مصرف",formatGb(row.used_gb)],["حجم مانده",formatGb(used!==null&&cap!==null&&cap>0?Math.max(0,cap-used):null)],["دانلود",formatGb(row.download_gb)],["آپلود",formatGb(row.upload_gb)]]}/>
            {row.subscribe_url ? <div className="pc-copy-control"><input className={inputClass} dir="ltr" readOnly aria-label="لینک اشتراک" value={row.subscribe_url}/><Button tone="ghost" onClick={()=>copy(row.subscribe_url)}><Icon name="copy"/>{copied===row.subscribe_url?"کپی شد":"کپی"}</Button></div>:
             <span className="pc-quiet">لینک از پنل دریافت نشد.</span>}
          </>}
        </section>
      </div>
      <section className="pc-card space-y-3">
        <h2 className="pc-section-title">دسترسی اشتراک</h2>
        <Facts rows={[["وضعیت",badge(row)]]}/>
        <Button tone={row.banned?"primary":"danger"} onClick={()=>setConfirm(true)}>{action}</Button>
      </section>
      <section className="pc-card space-y-3"><h2 className="pc-section-title">یادداشت مشتری</h2>{editNote?<><textarea className={inputClass+" w-full"} rows={3} maxLength={2000} value={customerNote} onChange={e=>setCustomerNote(e.target.value)} disabled={pending}/><Button disabled={pending} onClick={saveCustomerNote}>ذخیره یادداشت</Button><Button tone="ghost" disabled={pending} onClick={()=>{setCustomerNote(row.note||"");setEditNote(false);}}>انصراف</Button></>:<><p>{row.note||"یادداشتی ثبت نشده است."}</p><Button tone="ghost" onClick={()=>setEditNote(true)}>ویرایش یادداشت</Button></>}</section>
      <ActivityTimeline scope="admin" subscriptionId={row.id} refreshVersion={timelineVersion}/>
      {confirm&&<Modal title={action} error={error} onClose={()=>{if(!pending)setConfirm(false);}}>
        <Banner tone="warn">{warning}</Banner>
        <div className="mt-4 flex gap-2"><Button disabled={pending} tone={row.banned?"primary":"danger"} onClick={changeAccess}>{pending?"در حال ثبت…":action}</Button>
          <Button tone="ghost" disabled={pending} onClick={()=>setConfirm(false)}>انصراف</Button></div>
      </Modal>}
    </>}
  </div>;
}

export default function AdminSubscriptions() {
  const {id}=useParams<{id?:string}>();
  return <Suspense fallback={<Skeleton/>}>{id?<Detail key={id} id={id}/>:<Index/>}</Suspense>;
}
