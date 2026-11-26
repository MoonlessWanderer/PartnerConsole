"use client";

import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, sessionToken } from "@/lib/api";
import { formatAmount, formatDate, formatDays, formatGb, formatInt, formatToman, STATUS_LABEL } from "@/lib/format";
import { type ManagedPartner, type PartnerDetail, type PartnerProductRelation, type PartnerProductCredit, PAGE_SIZE, changedEditFields, editDifferences, reconcileEdit, type EditChoices, type EditField } from "@/lib/management";
import { partnerContext, partnerSubscriptionContext } from "@/lib/partner-context";
import type { SubscriptionRow } from "@/lib/types";
import { Badge, Banner, Button, Field, NumericInput, inputClass } from "@/components/ui";
import { ActionLink, Facts, PageHead, ResponsiveTable, Wallet } from "@/components/Design";
import { EditConflictReview, isEditConflict, useEditRecord, ManagementLoading, Money, Pagination, PartnerBadge, PrivacyGate, ProductBadge, RelationEditor } from "@/components/Management";
import { FinancialValue, FluidTabs, usePreferences } from "@/components/Preferences";
import { Modal } from "@/components/Modal";
import { PartnerSecurity } from "@/components/PartnerSecurity";
import LedgerPage from "@/components/LedgerTable";

const root="/admin/partners";
const partnerPattern="[A-Za-z0-9_.-]{3,64}";
const tabs=[{id:"profile",label:"مشخصات"},{id:"products",label:"محصولات و تعرفه‌ها"},{id:"finance",label:"حساب مالی"},{id:"subscriptions",label:"اشتراک‌ها"},{id:"security",label:"امنیت و نشست‌ها"}];

function querySuffix(params:URLSearchParams){return params.size?"?"+params.toString():"";}

type PartnerListRow = Pick<ManagedPartner,"id"|"username"|"display_name"|"balance_toman"|"banned"|"sales_suspended"|"subscription_count">;
type PartnerListResult = {items:PartnerListRow[];total:number};

function PartnersIndex(){
  const router=useRouter();
  const params=useSearchParams(),q=(params.get("q")||"").slice(0,120);
  const requestedStatus=params.get("status")||"";
  const status=["active","paused","banned"].includes(requestedStatus)?requestedStatus:"all";
  const requestedPage=Number(params.get("page")||"1");
  const page=Number.isSafeInteger(requestedPage)&&requestedPage>0&&(requestedPage-1)*PAGE_SIZE<=2147483647?requestedPage:1;
  const request=new URLSearchParams({q,status,limit:String(PAGE_SIZE),offset:String((page-1)*PAGE_SIZE)}).toString();
  const [draft,setDraft]=useState(q);
  const [response,setResponse]=useState<{request:string;data?:PartnerListResult;error?:string}>();
  const result=response?.request===request?response.data:undefined;
  const error=response?.request===request?response.error:undefined;
  useEffect(()=>setDraft(q),[q]);
  useEffect(()=>{
    let alive=true;
    api<PartnerListResult>(root+"?"+request).then(data=>{if(alive)setResponse({request,data});})
      .catch(err=>{if(alive)setResponse({request,error:err.message});});
    return()=>{alive=false;};
  },[request]);
  const pages=Math.max(1,Math.ceil((result?.total??0)/PAGE_SIZE));
  useEffect(()=>{
    if(!result||page<=pages)return;
    const next=new URLSearchParams(partnerContext(params));
    if(pages===1)next.delete("page");else next.set("page",String(pages));
    router.replace(root+querySuffix(next),{scroll:false});
  },[page,pages,params,result,router]);
  function visit(query:string,filter:string,page=1){
    const p=new URLSearchParams();
    if(query)p.set("q",query);if(filter!=="all")p.set("status",filter);if(page>1)p.set("page",String(page));
    router.replace(root+querySuffix(p),{scroll:false});
  }
  const suffix=querySuffix(partnerContext(params));
  return <div className="space-y-4">
    <PageHead title="همکاران" description="اطلاعات، دسترسی و حساب مالی همکاران" action={<ActionLink href={root+"/new"+suffix} icon="plus">همکار جدید</ActionLink>}/>
    <form className="pc-card flex flex-wrap items-end gap-3" role="search" onSubmit={e=>{e.preventDefault();visit(draft.trim(),status);}}>
      <div className="grow min-w-0"><Field label="جست‌وجوی همکار"><input className={inputClass} maxLength={120} placeholder="نام یا نام کاربری" value={draft} onChange={e=>setDraft(e.target.value)}/></Field></div>
      <Field label="وضعیت"><select className={inputClass} value={status} onChange={e=>visit(q,e.target.value)}><option value="all">همه</option><option value="active">فعال</option><option value="paused">فروش متوقف</option><option value="banned">حساب مسدود</option></select></Field>
      <Button type="submit" tone="ghost">جست‌وجو</Button>
      {(q||status!=="all")&&<Button tone="ghost" onClick={()=>{setDraft("");visit("","all");}}>پاک‌کردن</Button>}
    </form>
    {error?<Banner>{error}</Banner>:!result||page>pages?<ManagementLoading label="در حال دریافت همکاران…"/>:<>
      <ResponsiveTable label="همکاران" icon="user" columns={["همکار","موجودی کیف پول","اشتراک‌ها","وضعیت","مدیریت"]} empty={q||status!=="all"?"همکاری مطابق فیلتر پیدا نشد.":"هنوز همکاری ثبت نشده است."}
        rows={result.items.map(p=>{
          const name=<div>{p.display_name&&<strong>{p.display_name}</strong>}<div><bdi dir="ltr">{p.username}</bdi></div><small className="pc-quiet">شناسهٔ {formatInt(p.id)}</small></div>;
          const badge=<><PartnerBadge partner={p}/>{p.banned&&p.sales_suspended&&<Badge tone="warn">فروش متوقف</Badge>}</>;
          const action=<ActionLink href={root+"/"+p.id+suffix} secondary>مدیریت</ActionLink>;
          return {id:p.id,title:name,summary:<><Money value={p.balance_toman}/>{p.subscription_count!=null&&<> · {formatInt(p.subscription_count)} اشتراک</>}</>,aside:badge,action,
            cells:[name,<Money value={p.balance_toman}/>,p.subscription_count==null?"—":formatInt(p.subscription_count),badge,action]};
        })}/>
      <Pagination current={page} pages={pages} total={result.total} onChange={p=>visit(q,status,p)}/>
    </>}
  </div>;
}

function CreatePartner(){
  const router=useRouter(),params=useSearchParams();
  const suffix=querySuffix(partnerContext(params));
  const [username,setUsername]=useState("");
  const [displayName,setDisplayName]=useState("");
  const [password,setPassword]=useState("");
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const inFlight=useRef(false);
  async function save(e:FormEvent){
    e.preventDefault();if(inFlight.current)return;
    inFlight.current=true;setPending(true);setError("");
    try{
      const result=await api<ManagedPartner>(root,{method:"POST",body:{username,password,display_name:displayName.trim()||null}});
      setPassword("");router.push(root+"/"+result.id+suffix);
    }catch(err){setError(err instanceof Error?err.message:"ساخت همکار ناموفق بود.");}
    finally{inFlight.current=false;setPending(false);}
  }
  return <div className="space-y-4">
    <PageHead title="همکار جدید" back={{href:root+suffix,label:"همکاران"}}/>
    <form className="pc-card pc-form-card max-w-2xl" onSubmit={save}>
      <h2 className="pc-section-title">اطلاعات حساب</h2>
      <Field label="نام کاربری"><input className={inputClass} dir="ltr" autoComplete="off" required pattern={partnerPattern} value={username} onChange={e=>setUsername(e.target.value)}/></Field>
      <p className="pc-quiet">۳ تا ۶۴ نویسه از حروف انگلیسی، عدد، زیرخط، نقطه و خط تیره</p>
      {error&&<Banner>{error}</Banner>}
      <Field label="نام نمایشی (اختیاری)"><input className={inputClass} maxLength={120} value={displayName} onChange={e=>setDisplayName(e.target.value)}/></Field>
      <Field label="رمز اولیه (حداقل ۸ نویسه)"><input className={inputClass} type="password" dir="ltr" autoComplete="new-password" minLength={8} maxLength={200} value={password} onChange={e=>setPassword(e.target.value)} required/></Field>
      <div className="flex flex-wrap gap-2"><Button disabled={pending} type="submit">{pending?"در حال ثبت…":"ساخت همکار"}</Button><ActionLink secondary href={root+suffix}>انصراف</ActionLink></div>
    </form>
  </div>;
}

function CreditRows({items,base,context}:{items:PartnerProductCredit[];base:string;context:URLSearchParams}){
  return <ResponsiveTable label="اعتبار محصولات" icon="product" columns={["محصول","اعتبار حجم","اعتبار روز","وضعیت","تعدیل"]} empty="اعتبار محصولی برای نمایش وجود ندارد." rows={items.map(p=>{
    const args=new URLSearchParams(context);args.set("product",String(p.id));
    const action=<ActionLink secondary href={base+"/credits/adjust"+querySuffix(args)}>تعدیل اعتبار</ActionLink>;
    const gb=<FinancialValue>{formatGb(p.credit_gb)}</FinancialValue>,days=<FinancialValue>{formatDays(p.credit_days)}</FinancialValue>;
    const badge=<ProductBadge product={p}/>;
    return {id:p.id,title:p.name,summary:<>{gb} · {days}</>,aside:badge,action,cells:[p.name,gb,days,badge,action]};
  })}/>;
}

function PartnerSubscriptions({partnerId,context,initialQuery,initialPage}:{partnerId:number;context:URLSearchParams;initialQuery:string;initialPage:number}){
  const [query,setQuery]=useState(initialQuery),[draft,setDraft]=useState(initialQuery);
  const [page,setPage]=useState(Math.max(1,initialPage||1));
  const [data,setData]=useState<{items:SubscriptionRow[];total:number}|null>(null);
  const [error,setError]=useState("");
  const size=12;
  useEffect(()=>{
    let alive=true;setData(null);setError("");
    const args=new URLSearchParams({partner_id:String(partnerId),q:query,limit:String(size),offset:String((page-1)*size)});
    api<{items:SubscriptionRow[];total:number}>("/admin/subscriptions?"+args).then(res=>{if(alive)setData(res);}).catch(err=>{if(alive)setError(err.message);});
    return()=>{alive=false;};
  },[partnerId,query,page]);
  function submit(e:FormEvent){e.preventDefault();setQuery(draft.trim());setPage(1);}
  return <div className="space-y-4">
    <form className="pc-card flex flex-wrap items-end gap-3" role="search" onSubmit={submit}>
      <div className="grow min-w-0"><Field label="جست‌وجوی اشتراک‌های همکار"><input className={inputClass} dir="ltr" value={draft} onChange={e=>setDraft(e.target.value)}/></Field></div>
      <Button type="submit" tone="ghost">جست‌وجو</Button>
      {query&&<Button tone="ghost" onClick={()=>{setDraft("");setQuery("");setPage(1);}}>پاک‌کردن</Button>}
    </form>
    {error?<Banner>{error}</Banner>:!data?<ManagementLoading label="در حال دریافت اشتراک‌های همکار…"/>:<>
      <ResponsiveTable label="اشتراک‌های همکار" icon="layers" columns={["نام کاربری","محصول","سقف حجم","پایان","وضعیت","جزئیات"]} rows={data.items.map(row=>{
        const params=partnerSubscriptionContext(context,partnerId,query,page);
        const action=<ActionLink href={"/admin/subscriptions/"+row.id+querySuffix(params)} secondary>جزئیات</ActionLink>;
        const badge=<Badge tone={row.status==="active"?"ok":row.status==="expired"?"warn":"bad"}>{STATUS_LABEL[row.status]||row.status}</Badge>;
        const title=<bdi dir="ltr">{row.username}</bdi>;
        return {id:row.id,title,summary:<>{row.product_name||"—"} · {formatDays(row.days_left)}</>,aside:badge,action,cells:[title,row.product_name||"—",formatGb(row.traffic_cap_gb),formatDate(row.expired_jalali),badge,action]};
      })} empty={query?"اشتراکی با این نام پیدا نشد.":"این همکار اشتراکی ندارد."}/>
      <Pagination current={page} pages={Math.max(1,Math.ceil(data.total/size))} total={data.total} onChange={setPage}/>
    </>}
  </div>;
}

const partnerDraft = (partner: PartnerDetail) => ({
  username:partner.username, display_name:partner.display_name || "", admin_note:partner.admin_note || "",
  sales_suspended:partner.sales_suspended,
});
type PartnerField = keyof ReturnType<typeof partnerDraft>;
const profileFields: EditField<PartnerField>[] = [
  {key:"username",label:"نام کاربری"},{key:"display_name",label:"نام نمایشی"},{key:"admin_note",label:"یادداشت خصوصی مدیر"},
];
const partnerFields: EditField<PartnerField>[] = [
  ...profileFields, {key:"sales_suspended",label:"تعلیق فروش",labels:{true:"متوقف",false:"فعال"}},
];

function PartnerDetailForm({initial,context,initialTab,initialSubQuery,initialSubPage}:{initial:PartnerDetail;context:URLSearchParams;initialTab:string;initialSubQuery:string;initialSubPage:number}){
  const [selected,setSelected]=useState(initial);
  const [profile,setProfile]=useState(() => partnerDraft(initial));
  const [tab,setTab]=useState(tabs.some(t=>t.id===initialTab)?initialTab:"profile");
  const [visited,setVisited]=useState(()=>new Set([tabs.some(t=>t.id===initialTab)?initialTab:"profile"]));
  function changeTab(id:string){setTab(id);setVisited(previous=>new Set([...previous,id]));}
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState(false);
  const [confirm,setConfirm]=useState<"sales"|"ban"|null>(null);
  const locked=useRef(false);
  const base=root+"/"+selected.id,suffix=querySuffix(context);
  const reviewSession=useRef(sessionToken());
  const review=useEditRecord(session=>api<PartnerDetail>(base,{reviewSession:session}));
  const baseline=partnerDraft(selected);
  const retrySales=profile.sales_suspended!==baseline.sales_suspended;
  const blocked=pending||review.active;

  function installPartner(latest: PartnerDetail) {
    setSelected(previous => {
      const known = new Map(previous.credits.map(product => [product.id,product.relation]));
      return {...latest,credits:latest.credits.map(product => {
        const relation = known.get(product.id);
        return relation && (!product.relation || relation.version > product.relation.version) ? {...product,relation} : product;
      })};
    });
  }

  async function mutation(action:()=>Promise<void>, intendedSales?: boolean){
    if(locked.current||review.active)return;
    locked.current=true;setPending(true);setError("");setNotice("");
    try{await action();}
    catch(err){
      if (isEditConflict(err)) {
        if (intendedSales !== undefined) setProfile(old=>({...old,sales_suspended:intendedSales}));
        setConfirm(null);
        void review.load(err.message);
      } else setError(err instanceof Error?err.message:"عملیات ناموفق بود.");
    }
    finally{locked.current=false;setPending(false);}
  }

  function saveProfile(e:FormEvent){
    e.preventDefault();
    const changes=changedEditFields(baseline,profile,profileFields);
    if(!Object.keys(changes).length)return;
    void mutation(async()=>{
      const body={
        ...changes,version:selected.version,
        ...(changes.display_name===undefined?{}:{display_name:changes.display_name.trim()||null}),
        ...(changes.admin_note===undefined?{}:{admin_note:changes.admin_note.trim()||null}),
      };
      const saved=await api<PartnerDetail>(base,{method:"PATCH",body,reviewSession:reviewSession.current});
      installPartner(saved);
      setProfile({...partnerDraft(saved),...(retrySales?{sales_suspended:profile.sales_suspended}:{})});
      setNotice("مشخصات همکار ذخیره شد.");
    });
  }

  function changeState(){
    if(confirm==="sales"){
      const intendedSales=retrySales?profile.sales_suspended:!selected.sales_suspended;
      void mutation(async()=>{
        const saved=await api<PartnerDetail>(base,{method:"PATCH",body:{version:selected.version,sales_suspended:intendedSales},reviewSession:reviewSession.current});
        const keep=changedEditFields(baseline,profile,profileFields);
        installPartner(saved);setProfile({...partnerDraft(saved),...keep});setConfirm(null);setNotice("وضعیت فروش تغییر کرد.");
      },intendedSales);
    } else if(confirm==="ban")void mutation(async()=>{
      await api(base+(selected.banned?"/unban":"/ban"),{method:"POST",reviewSession:reviewSession.current});
      setConfirm(null);setNotice("وضعیت مسدودی حساب تغییر کرد.");
      try{
        const latest=await api<PartnerDetail>(base,{reviewSession:reviewSession.current});
        if(latest.version!==selected.version && Object.keys(changedEditFields(baseline,profile,partnerFields)).length){
          void review.load("مشخصات همکار هم تغییر کرده است؛ نسخهٔ تازه را بررسی کنید.",latest);
        } else {
          if(latest.version!==selected.version)setProfile(partnerDraft(latest));
          installPartner(latest);
        }
      } catch{setError("وضعیت حساب تغییر کرد اما بارگیری مجدد ممکن نشد. صفحه را دوباره باز کنید.");}
    });
  }

  function applyLatest(latest: PartnerDetail, choices: EditChoices<PartnerField>) {
    setProfile(reconcileEdit(baseline,profile,partnerDraft(latest),partnerFields,choices));
    installPartner(latest);
    review.clear();
    setNotice("انتخاب‌ها در فرم اعمال شد. برای ثبت پیش‌نویس، بخش مورد نظر را ذخیره کنید.");
  }

  function relationSaved(productId:number,relation:PartnerProductRelation){
    setSelected(old=>({...old,credits:old.credits.map(p=>p.id===productId&&(!p.relation||p.relation.version<=relation.version)?{...p,relation}:p)}));
  }
  const allowed=selected.credits.filter(p=>p.relation?.effective_purchase_allowed).length;
  return <div className="space-y-4">
    <PageHead title={selected.display_name||selected.username} description="مدیریت همکار" back={{href:root+suffix,label:"همکاران"}}/>
    <div className="pc-identity flex-wrap">
      <span className="pc-avatar">{(selected.display_name||selected.username)[0]?.toUpperCase()}</span>
      <div className="min-w-0"><bdi dir="ltr" className="break-all font-bold">{selected.username}</bdi><div className="pc-quiet">شناسهٔ {formatInt(selected.id)}</div></div>
      <div className="ms-auto flex items-center flex-wrap gap-2"><PartnerBadge partner={selected}/>{selected.banned&&selected.sales_suspended&&<Badge tone="warn">فروش متوقف</Badge>}<Button tone="ghost" disabled={blocked} onClick={()=>setConfirm("sales")}>{retrySales?"بررسی دوبارهٔ تغییر فروش":selected.sales_suspended?"ازسرگیری فروش":"تعلیق فروش"}</Button></div>
    </div>
    <div className="pc-card grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div><p className="pc-quiet">موجودی تومان</p><strong><Money value={selected.balance_toman}/></strong></div>
      <div><p className="pc-quiet">تعداد اشتراک‌ها</p><strong>{selected.subscription_count==null?"—":formatInt(selected.subscription_count)}</strong></div>
      <div><p className="pc-quiet">دسترسی خرید محصولات</p><strong>{formatInt(allowed)} محصول</strong></div>
    </div>
    <FluidTabs items={tabs} value={tab} onChange={changeTab} idPrefix="partner"/>
    {error&&!confirm&&<Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {review.review&&<EditConflictReview review={review.review} retry={review.retry}
      compare={latest=>editDifferences(baseline,profile,partnerDraft(latest),partnerFields)} apply={applyLatest}/>}
    <div id="partner-panel-profile" hidden={tab!=="profile"} role="tabpanel" aria-labelledby="partner-tab-profile">
      <div className="pc-grid-two">
        <form className="pc-card pc-form-card" onSubmit={saveProfile}>
          <h2 className="pc-section-title">اطلاعات همکار</h2>
          <Field label="نام کاربری"><input className={inputClass} dir="ltr" required pattern={partnerPattern} disabled={blocked} value={profile.username} onChange={e=>setProfile({...profile,username:e.target.value})}/></Field>
          <Field label="نام نمایشی (اختیاری)"><input className={inputClass} maxLength={120} disabled={blocked} value={profile.display_name} onChange={e=>setProfile({...profile,display_name:e.target.value})}/></Field>
          <Field label="یادداشت خصوصی مدیر"><textarea className={inputClass} rows={4} maxLength={4000} disabled={blocked} value={profile.admin_note} onChange={e=>setProfile({...profile,admin_note:e.target.value})}/></Field>
          <p className="pc-quiet">این یادداشت فقط برای مدیر نمایش داده می‌شود.</p>
          <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked}>ذخیرهٔ مشخصات</Button>
        </form>
        <section className="pc-card space-y-4">
          <h2 className="pc-section-title">اطلاعات حساب</h2>
          <Facts rows={[["تاریخ عضویت",formatDate(selected.created_jalali)],["وضعیت فروش",selected.sales_suspended?"متوقف":"فعال"],["وضعیت حساب",selected.banned?"مسدود":"فعال"]]}/>
          <div className="space-y-2">
            <h3 className="font-bold text-sm">مسدودی حساب</h3>
            <p className="pc-quiet">{selected.banned?"رفع مسدودی فقط اشتراک‌هایی را باز می‌کند که به دلیل مسدودی همکار متوقف شده‌اند.":"مسدودی حساب ورود همکار و اشتراک‌های باز او را می‌بندد. این اقدام با تعلیق فروش متفاوت است."}</p>
            <Button tone={selected.banned?"ghost":"danger"} disabled={blocked} onClick={()=>setConfirm("ban")}>{selected.banned?"رفع مسدودی حساب":"مسدود کردن حساب"}</Button>
          </div>
        </section>
      </div>
    </div>
    <div id="partner-panel-products" hidden={tab!=="products"} role="tabpanel" aria-labelledby="partner-tab-products">
      <PrivacyGate><div className="space-y-4">
        <section className="pc-card space-y-2"><h2 className="pc-section-title">محصولات و تعرفه‌ها</h2><p className="pc-quiet">نرخ خالی یعنی ارث‌بری نرخ پایه؛ نرخ صفر معتبر است. دسترسی خرید اشتراک جدید از همین رابطه در صفحهٔ محصول نیز ویرایش می‌شود و لغو آن اشتراک‌ها و اعتبارهای پیشین را حذف نمی‌کند.</p></section>
        {!selected.credits.length?<p className="pc-card pc-quiet">محصولی ثبت نشده است.</p>:<div className="pc-grid-two">{selected.credits.map(p=>p.relation?<RelationEditor key={p.id} productId={p.id} relation={p.relation} onSaved={r=>relationSaved(p.id,r)} title={<>{p.name} <ProductBadge product={p}/></>}/>:<section className="pc-card" key={p.id}><strong>{p.name}</strong><Banner>اطلاعات رابطه قابل دریافت نیست.</Banner></section>)}</div>}
      </div></PrivacyGate>
    </div>
    <div id="partner-panel-finance" hidden={tab!=="finance"} role="tabpanel" aria-labelledby="partner-tab-finance" className="space-y-4">
      <div className="pc-grid-two"><Wallet amount={selected.balance_toman} fingerprint={selected.wallet_fingerprint} accountKey={selected.account_key}/><section className="pc-card space-y-3"><h2 className="pc-section-title">مدیریت دارایی</h2><p className="pc-quiet">کیف پول تومان و اعتبار مربوط به هر محصول مستقل هستند؛ تعدیل با پیش‌فاکتور و تأیید ثبت می‌شود.</p><ActionLink href={base+"/wallet"+suffix}>تعدیل موجودی تومان</ActionLink></section></div>
      <CreditRows items={selected.credits} base={base} context={context}/>
      {visited.has("finance")&&<LedgerPage scope="admin" partnerId={selected.id} embedded/>}
    </div>
    <div id="partner-panel-subscriptions" hidden={tab!=="subscriptions"} role="tabpanel" aria-labelledby="partner-tab-subscriptions">{visited.has("subscriptions")&&<PartnerSubscriptions partnerId={selected.id} context={context} initialQuery={initialSubQuery} initialPage={initialSubPage}/>}</div>
    <div id="partner-panel-security" hidden={tab!=="security"} role="tabpanel" aria-labelledby="partner-tab-security">{visited.has("security")&&<PartnerSecurity partnerId={selected.id}/>}</div>
    {confirm&&<Modal title={confirm==="sales"?(selected.sales_suspended?"ازسرگیری فروش":"تعلیق فروش"):(selected.banned?"رفع مسدودی حساب":"مسدودی حساب")} error={error} onClose={()=>{if(!pending)setConfirm(null);}}>
      <Banner tone="warn">{confirm==="sales"?(selected.sales_suspended?"خریدهای جدید دوباره طبق مجوزها و دسترسی محصولات قابل انجام خواهند بود.":"ساخت، افزایش، تمدید و خرید جدید با تومان یا اعتبار محصول متوقف می‌شود. سرویس مشتریان قطع نمی‌شود و مدیریت غیرخریدی طبق مجوزها باقی می‌ماند."):(selected.banned?"فقط اشتراک‌هایی باز می‌شوند که به‌خاطر مسدودی همکار بسته شده‌اند.":"مسدودی حساب ورود همکار و اشتراک‌های باز او را می‌بندد.")}</Banner>
      <div className="mt-4 flex gap-2 flex-wrap"><Button disabled={blocked} tone={confirm==="ban"&&!selected.banned?"danger":"primary"} onClick={changeState}>{pending?"در حال ثبت…":"تأیید"}</Button><Button disabled={blocked} tone="ghost" onClick={()=>setConfirm(null)}>انصراف</Button></div>
    </Modal>}
  </div>;
}

type Asset="toman"|"gb"|"days";
type AdjustRequest={asset:Asset;amount:string;product_id:number|null};
type AdjustQuote={asset:Asset;product_id:number|null;partner_id:number;before:string;amount:string;after:string;consent_token:string};
type AdjustSnapshot={partnerId:number;username:string;productName?:string;body:AdjustRequest};
const adjustAssetLabel:Record<Asset,string>={toman:"تومان سراسری",gb:"اعتبار حجم محصول",days:"اعتبار روز محصول"};
function exactAsset(asset:Asset,value:string|number){
  return asset==="gb"?formatGb(value):asset==="days"?formatDays(value):formatToman(value);
}
function Adjustment({initial,context,wallet,initialProduct}:{initial:PartnerDetail;context:URLSearchParams;wallet:boolean;initialProduct:number}){
  const [selected,setSelected]=useState(initial);
  const [asset,setAsset]=useState<"gb"|"days">("gb");
  const [amount,setAmount]=useState("");
  const [productId,setProductId]=useState(initial.credits.some(p=>p.id===initialProduct)?initialProduct:initial.credits[0]?.id||0);
  const [review,setReview]=useState<{snapshot:AdjustSnapshot;quote:AdjustQuote}|null>(null);
  const [reviewSession]=useState(sessionToken);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [quoting,setQuoting]=useState(false);
  const [pending,setPending]=useState(false);
  const [followUp,setFollowUp]=useState(false);
  const activeQuote=useRef<AdjustSnapshot|null>(null);
  const inFlight=useRef(false);
  const {privacy}=usePreferences();
  const base=root+"/"+selected.id;
  const financeContext=new URLSearchParams(context);financeContext.set("tab","finance");
  const back=base+querySuffix(financeContext);
  const kind:Asset=wallet?"toman":asset;
  const product=selected.credits.find(p=>p.id===productId);

  function clearQuote(){
    activeQuote.current=null;
    setReview(null);setQuoting(false);setError("");
  }

  function edit(update:()=>void){
    if(inFlight.current||followUp)return;
    clearQuote();update();
  }

  async function quote(e:FormEvent){
    e.preventDefault();if(activeQuote.current||inFlight.current||privacy||!amount.trim()||(!wallet&&!product))return;
    const snapshot:AdjustSnapshot={partnerId:selected.id,username:selected.username,productName:wallet?undefined:product?.name,
      body:{asset:kind,amount:amount.trim(),product_id:wallet?null:productId}};
    activeQuote.current=snapshot;
    setQuoting(true);setError("");setNotice("");
    try{
      const reply=await api<AdjustQuote>(`${root}/${snapshot.partnerId}/adjust/quote`,{method:"POST",body:snapshot.body,reviewSession});
      if(activeQuote.current!==snapshot)return;
      if(reply.partner_id!==snapshot.partnerId||reply.product_id!==snapshot.body.product_id||reply.asset!==snapshot.body.asset||
        !reply.consent_token||!reply.amount||Number(reply.amount)!==Number(snapshot.body.amount)){
        throw new Error("پیش‌فاکتور با درخواست تعدیل همخوانی ندارد. دوباره پیش‌فاکتور بگیرید.");
      }
      setReview({snapshot,quote:reply});
    }catch(err){
      if(activeQuote.current!==snapshot)return;
      activeQuote.current=null;
      setError(err instanceof Error?err.message:"پیش‌فاکتور تعدیل دریافت نشد.");
      setQuoting(false);
    }finally{
      if(activeQuote.current===snapshot)setQuoting(false);
    }
  }
  async function commit(){
    if(!review||activeQuote.current!==review.snapshot||inFlight.current||privacy)return;
    const {snapshot,quote}=review;
    inFlight.current=true;setPending(true);setError("");
    try{
      const result=await api<Pick<PartnerDetail,"id"|"balance_toman"|"credits">>(`${root}/${snapshot.partnerId}/adjust`,{method:"POST",body:{...snapshot.body,consent_token:quote.consent_token},reviewSession});
      if(result.id!==snapshot.partnerId)throw new ApiError("پاسخ ثبت تعدیل با حساب همخوانی ندارد. همان تعدیل را پیگیری کنید.",502);
      setSelected(current=>({...current,...result}));setAmount("");clearQuote();setFollowUp(false);setNotice("تعدیل با موفقیت در دفترکل ثبت شد.");
    }catch(err){
      if(err instanceof ApiError&&err.code==="financial_consent"){clearQuote();setFollowUp(false);}
      else if(err instanceof ApiError&&(err.status===0||err.status>=500||err.code==="operation_status"))setFollowUp(true);
      setError(err instanceof Error?err.message:"ثبت تعدیل ناموفق بود.");
    }finally{inFlight.current=false;setPending(false);}
  }
  const current=wallet?selected.balance_toman:product?(asset==="gb"?product.credit_gb:product.credit_days):null;
  return <div className="space-y-4">
    <PageHead title={wallet?"تعدیل موجودی تومان":"تعدیل اعتبار محصول"} back={{href:back,label:"حساب مالی همکار"}}/>
    {error&&!review&&<Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    <PrivacyGate><div className="pc-grid-two">
      <form className="pc-card pc-form-card" onSubmit={quote}>
        <h2 className="pc-section-title">تعدیل دارایی</h2>
        {!wallet?<><Field label="نوع دارایی"><select className={inputClass} value={asset} onChange={e=>edit(()=>setAsset(e.target.value as typeof asset))}><option value="gb">{adjustAssetLabel.gb}</option><option value="days">{adjustAssetLabel.days}</option></select></Field>
          <Field label="محصول"><select className={inputClass} required value={productId} onChange={e=>edit(()=>setProductId(Number(e.target.value)))}><option value={0} disabled>انتخاب محصول</option>{selected.credits.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></>:<Facts rows={[["نوع دارایی",adjustAssetLabel.toman]]}/>}
        <Field label="مقدار تعدیل (منفی برای کسر)"><NumericInput className={inputClass+" pc-financial-input"} dir="ltr" inputMode="decimal" step={kind==="gb"?"0.000001":"1"} required value={amount} onChange={e=>edit(()=>setAmount(e.target.value))}/></Field>
        <div className="flex gap-2 flex-wrap"><Button type="submit" disabled={quoting||pending||privacy||(!wallet&&!product)}>{quoting?"در حال بررسی…":"دریافت پیش‌فاکتور"}</Button><ActionLink secondary href={back}>بازگشت</ActionLink></div>
      </form>
      <section className="pc-card space-y-3"><h2 className="pc-section-title">ماندهٔ فعلی</h2><Facts rows={[["همکار",<bdi dir="ltr">{selected.username}</bdi>],["مانده فعلی",<FinancialValue>{current==null?"—":exactAsset(kind,current)}</FinancialValue>]]}/><Banner tone="warn">تغییر فقط پس از تأیید پیش‌فاکتور در دفترکل ثبت می‌شود.</Banner></section>
    </div></PrivacyGate>
    {review&&<Modal title="تأیید تعدیل" error={error} onClose={()=>{if(!inFlight.current&&!followUp)clearQuote();}}>
      <div className="space-y-4">
        <Facts rows={[["همکار",<bdi dir="ltr">{review.snapshot.username}</bdi>],...(review.snapshot.productName!==undefined?[["محصول",review.snapshot.productName] as [string,string]]:[]),["نوع دارایی",adjustAssetLabel[review.snapshot.body.asset]],["مانده پیش از تغییر",<FinancialValue>{exactAsset(review.quote.asset,review.quote.before)}</FinancialValue>],["مقدار تعدیل",<FinancialValue>{formatAmount(review.quote.asset,review.quote.amount)}</FinancialValue>],["مانده پس از تغییر",<FinancialValue>{exactAsset(review.quote.asset,review.quote.after)}</FinancialValue>]]}/>
        {privacy&&<Button disabled={pending||followUp} onClick={clearQuote}>بازگشت برای نمایش مبلغ دقیق</Button>}
        <div className="flex gap-2 flex-wrap"><Button disabled={pending||privacy} onClick={commit}>{pending?"در حال ثبت…":followUp?"پیگیری همان تعدیل":"تأیید و ثبت تعدیل"}</Button><Button tone="ghost" disabled={pending||followUp} onClick={()=>{if(!inFlight.current&&!followUp)clearQuote();}}>انصراف</Button></div>
      </div>
    </Modal>}
  </div>;
}

function DetailRoute({id}:{id:string}){
  const params=useSearchParams(),pathname=usePathname(),base=root+"/"+id;
  const context=partnerContext(params);
  const wallet=pathname===base+"/wallet",adjust=pathname===base+"/credits/adjust";
  const initialTab=pathname===base+"/credits"?"finance":pathname===base+"/access"?"profile":params.get("tab")||"profile";
  const [data,setData]=useState<PartnerDetail|null>(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    let alive=true;setError("");setData(null);
    api<PartnerDetail>(base).then(row=>{if(alive)setData(row);}).catch(err=>{if(alive)setError(err.message);});
    return()=>{alive=false;};
  },[base]);
  if(!data)return <div className="space-y-4"><PageHead title="همکار" back={{href:root+querySuffix(context),label:"همکاران"}}/>{error?<Banner>{error}</Banner>:<ManagementLoading label="در حال دریافت حساب…"/>}</div>;
  return wallet||adjust?<Adjustment key={base+pathname} initial={data} context={context} wallet={wallet} initialProduct={Number(params.get("product"))}/>:
    <PartnerDetailForm key={base} initial={data} context={context} initialTab={initialTab} initialSubQuery={params.get("sub_q")||""} initialSubPage={Number(params.get("sub_page")||"1")}/>;
}
export default function PartnersPage(){
  const params=useParams<{id?:string}>(),pathname=usePathname();
  return <Suspense fallback={<ManagementLoading label="در حال بارگیری…"/>}>{pathname===root+"/new"?<CreatePartner/>:params.id?<DetailRoute id={params.id}/>:<PartnersIndex/>}</Suspense>;
}
