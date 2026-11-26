"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useId, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { api, ApiError, sessionToken } from "@/lib/api";
import { faDigits, formatInt, formatToman } from "@/lib/format";
import { productStatus, productStatusLabels, partnerStatus, partnerStatusLabels, type ManagedProduct, type ManagedPartner, type PartnerProductRelation, type RelationPatch, changedEditFields, editDifferences, reconcileEdit, type EditChoices, type EditDifference, type EditField, type EditValue } from "@/lib/management";
import { Badge, Banner, Button, Field, NumericInput, inputClass } from "@/components/ui";
import { FinancialValue, usePreferences } from "@/components/Preferences";

export function ProductBadge({product}: {product: Pick<ManagedProduct,"archived"|"active">}) {
  const value=productStatus(product);
  return <Badge tone={value==="active"?"ok":"slate"}>{productStatusLabels[value]}</Badge>;
}
export function PartnerBadge({partner}: {partner: Pick<ManagedPartner,"banned"|"sales_suspended">}) {
  const value=partnerStatus(partner);
  return <Badge tone={value==="banned"?"bad":value==="paused"?"warn":"ok"}>{partnerStatusLabels[value]}</Badge>;
}
export function Money({value}:{value: number|string|null|undefined}) {
  return <FinancialValue>{value==null?"—":formatToman(value)}</FinancialValue>;
}
export function PrivacyGate({children}:{children:ReactNode}) {
  const {privacy,setPrivacy}=usePreferences();
  return <>
    {privacy && <section className="pc-card space-y-3"><h2 className="pc-section-title">اطلاعات مالی پوشانده شده</h2><p className="pc-quiet">برای بررسی یا ویرایش مبلغ‌ها و اعتبارها، نمایش اطلاعات مالی را فعال کنید.</p><Button onClick={()=>setPrivacy(false)}>نمایش اطلاعات مالی</Button></section>}
    {/* Keep drafts mounted while hidden. */}
    <div key="financial-draft" hidden={privacy}>{children}</div>
  </>;
}
export function Pagination({current,pages,total,onChange,label="صفحه‌بندی"}:{current:number;pages:number;total:number;onChange:(page:number)=>void;label?:string}) {
  return <nav aria-label={label} className="pc-card flex flex-wrap items-center justify-between gap-3">
    <span className="pc-quiet" role="status">{formatInt(total)} نتیجه · صفحهٔ {formatInt(current)} از {formatInt(pages)}</span>
    <div className="flex flex-wrap gap-2"><Button tone="ghost" disabled={current===1} onClick={()=>onChange(current-1)}>قبلی</Button><Button tone="ghost" disabled={current===pages} onClick={()=>onChange(current+1)}>بعدی</Button></div>
  </nav>;
}
export function ManagementLoading({label}:{label:string}) {
  return <section className="pc-card space-y-4" role="status" aria-label={label}>
    <span className="pc-quiet">{label}</span>
    {[0,1,2].map(i=><div key={i} aria-hidden="true" className="animate-pulse motion-reduce:animate-none flex flex-wrap gap-3"><span className="h-5 rounded bg-current opacity-10 grow max-w-xs"/><span className="h-5 rounded bg-current opacity-10 w-24"/></div>)}
  </section>;
}

export function isEditConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === "edit_conflict";
}

type LatestEditRecord<T> = { latest: T | null; error: string; loading: boolean; message: string };

async function loadEditRecord<T>(
  session: string | null, read: (session: string | null) => Promise<T>, setReview: (state: LatestEditRecord<T>) => void,
  message: string, known?: T,
) {
  if (sessionToken() !== session) {
    setReview({latest: null, message, error: "نشست تغییر کرده است. دوباره وارد صفحه شوید.", loading: false});
    return;
  }
  if (known !== undefined) {
    setReview({latest: known, message, error: "", loading: false});
    return;
  }
  setReview({latest: null, message, error: "", loading: true});
  try {
    const latest = await read(session);
    if (sessionToken() !== session) throw new Error("نشست تغییر کرده است. دوباره وارد صفحه شوید.");
    setReview({latest, message, error: "", loading: false});
  } catch (error) {
    setReview({latest: null, message, error: error instanceof Error ? error.message : "", loading: false});
  }
}

export function useEditRecord<T>(read: (session: string | null) => Promise<T>) {
  const [review, setReview] = useState<LatestEditRecord<T> | null>(null);
  const inFlight = useRef(false);
  const originalSession = useRef(sessionToken());
  async function load(message: string, known?: T) {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await loadEditRecord(originalSession.current, read, setReview, message, known);
    } finally {
      inFlight.current = false;
    }
  }
  return {
    review,
    active: review !== null,
    load,
    retry: () => review && load(review.message),
    clear: () => setReview(null),
  };
}

function EditValueText({value, field}: {value: EditValue; field: EditField}) {
  const text = value === null || value === "" ? field.labels?.empty ?? "خالی" :
    field.labels?.[String(value)] ?? (typeof value === "boolean" ? value ? "بله" : "خیر" : field.numbers ? faDigits(value) : value);
  return field.financial ? <FinancialValue>{text}</FinancialValue> : <bdi className="break-words whitespace-pre-wrap">{text}</bdi>;
}

export function EditConflictReview<T, K extends string>({review, retry, compare, apply, savedChoices, onChoicesChange}: {
  review: LatestEditRecord<T>;
  retry: () => void;
  compare: (latest: T) => EditDifference<K>[];
  apply: (latest: T, choices: EditChoices<K>) => void;
  savedChoices?: EditChoices<K>;
  onChoicesChange?: (choices: EditChoices<K>) => void;
}) {
  const [localChoices, setLocalChoices] = useState<EditChoices<K>>({});
  const choices = savedChoices ?? localChoices;
  const setChoices = onChoicesChange ?? setLocalChoices;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const {privacy} = usePreferences();
  useEffect(() => {heading.current?.focus();}, []);
  const latest = review.latest;
  const differences = latest === null ? [] : compare(latest);
  const hiddenFinancialChoice = privacy && differences.some(change => change.field.financial && change.overlaps);
  const choicesComplete = differences.every(change => !change.overlaps || choices[change.field.key]);
  return <section className="pc-card space-y-4" aria-labelledby={id}>
    <h2 className="pc-section-title" id={id} tabIndex={-1} ref={heading}>بررسی تعارض ویرایش</h2>
    <Banner tone="warn">{review.message} پیش‌نویس شما حفظ شده است.</Banner>
    {review.loading && <p className="pc-quiet" role="status">در حال دریافت آخرین نسخه…</p>}
    {!review.loading && latest === null && <>
      <Banner>دریافت آخرین نسخه ممکن نشد. {review.error}</Banner>
      <Button tone="ghost" onClick={() => {setChoices({}); retry();}}>تلاش دوباره برای دریافت آخرین نسخه</Button>
    </>}
    {latest !== null && <>
      <p className="pc-quiet">تغییرهای جداگانه حفظ می‌شوند. برای هر تغییر مشترک، مقدار مورد نظر را انتخاب کنید و سپس فرم همان بخش را دوباره ذخیره کنید.</p>
      {differences.length === 0 && <p className="pc-quiet">مقدار متفاوتی در فیلدهای قابل ویرایش پیدا نشد.</p>}
      {differences.map(({field,draft,latest: value,overlaps,edited}) => (
        <fieldset key={field.key} className="space-y-2 rounded-xl border border-[var(--pc-border)] px-3 pb-3" disabled={privacy && field.financial}>
          <legend className="text-sm font-bold px-1">{field.label}</legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
            <div><p className="pc-quiet">پیش‌نویس شما</p><EditValueText value={draft} field={field}/></div>
            <div><p className="pc-quiet">آخرین نسخه</p><EditValueText value={value} field={field}/></div>
          </div>
          {overlaps ? <Field label={`انتخاب مقدار ${field.label}`}>
            <select className={inputClass} value={choices[field.key] || ""} onChange={event => setChoices({...choices,[field.key]:event.target.value as "draft" | "latest"})}>
              <option value="" disabled>انتخاب کنید</option>
              <option value="draft">پیش‌نویس من</option>
              <option value="latest">آخرین نسخه</option>
            </select>
          </Field> : <p className="pc-quiet">{edited ? "هر دو ویرایش به مقدار یکسان رسیده‌اند." : "این تغییر از آخرین نسخه حفظ می‌شود."}</p>}
        </fieldset>
      ))}
      {hiddenFinancialChoice && <p className="pc-quiet">برای انتخاب بین نرخ‌ها، نمایش اطلاعات مالی را فعال کنید.</p>}
      <Button tone="ghost" disabled={!choicesComplete || hiddenFinancialChoice} onClick={() => apply(latest, choices)}>اعمال انتخاب‌ها در فرم</Button>
    </>}
  </section>;
}

const relationFields: EditField<RelationKey>[] = [
  {key:"purchase_allowed",label:"دسترسی خرید",labels:{allow:"اجازهٔ اختصاصی",deny:"عدم اجازهٔ اختصاصی",default:"ارث‌بری سیاست محصول"}},
  {key:"price_per_gb",label:"نرخ اختصاصی هر گیگ",numbers:true,financial:true,labels:{empty:"ارث‌بری نرخ پایه"}},
  {key:"price_per_day",label:"نرخ اختصاصی هر روز",numbers:true,financial:true,labels:{empty:"ارث‌بری نرخ پایه"}},
];
const relationDraft = (relation: PartnerProductRelation) => ({
  purchase_allowed: relation.purchase_allowed === null ? "default" : relation.purchase_allowed ? "allow" : "deny",
  price_per_gb: relation.price_per_gb_exact ?? (relation.price_per_gb === null ? "" : String(relation.price_per_gb)),
  price_per_day: relation.price_per_day_exact ?? (relation.price_per_day === null ? "" : String(relation.price_per_day)),
});
type RelationKey = keyof ReturnType<typeof relationDraft>;

type RelationEditorState = {
  baseline: PartnerProductRelation;
  draft: ReturnType<typeof relationDraft>;
  review: LatestEditRecord<PartnerProductRelation> | null;
  reviewChoices: EditChoices<RelationKey>;
  error: string;
  notice: string;
  pending: boolean;
};

export function createRelationEditorStore() {
  const states = new Map<string, RelationEditorState>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    session: sessionToken(),
    get: (key: string) => states.get(key),
    set(key: string, state: RelationEditorState) {
      states.set(key, state);
      for (const listener of listeners.get(key) ?? []) listener();
    },
    subscribe(key: string, listener: () => void) {
      const active = listeners.get(key) ?? new Set<() => void>();
      active.add(listener);
      listeners.set(key, active);
      return () => {
        active.delete(listener);
        if (!active.size) listeners.delete(key);
      };
    },
  };
}

export function RelationEditor({productId,relation,title,mode="both",onSaved,drafts,baseProduct}:{
  productId:number; relation:PartnerProductRelation; title:ReactNode;
  mode?:"both"|"rates"|"access"; onSaved?:(value:PartnerProductRelation)=>void;
  drafts?:ReturnType<typeof createRelationEditorStore>;
  baseProduct?:Pick<ManagedProduct,"price_per_gb"|"price_per_day"|"purchase_access">;
}) {
  const [localStore]=useState(createRelationEditorStore);
  const store=drafts??localStore;
  const key=`${productId}:${relation.partner_id}`;
  const initial=useMemo<RelationEditorState>(()=>({
    baseline:relation,draft:relationDraft(relation),review:null,reviewChoices:{},error:"",notice:"",pending:false,
  }),[relation]);
  const subscribe=useCallback((listener:()=>void)=>store.subscribe(key,listener),[store,key]);
  const read=useCallback(()=>store.get(key)??initial,[store,key,initial]);
  const {baseline,draft,error,notice,pending,review,reviewChoices}=useSyncExternalStore(subscribe,read,()=>initial);
  const {privacy}=usePreferences();
  const route = `/admin/products/${productId}/partners/${relation.partner_id}`;
  const scope = relationFields.filter(field => mode === "both" || (mode === "access") === (field.key === "purchase_allowed"));
  const baselineDraft = relationDraft(baseline);
  const changes = changedEditFields(baselineDraft,draft,scope);
  const dirty = Object.keys(changes).length > 0;
  const stale = baseline.version < relation.version;
  const blocked = pending || !!review;
  const visible = relation.version < baseline.version ? baseline : relation;
  const effectiveAccess=baseProduct ? visible.purchase_allowed ?? (baseProduct.purchase_access==="all") : visible.effective_purchase_allowed;
  const effectiveGb=baseProduct ? visible.price_per_gb_exact ?? visible.price_per_gb ?? baseProduct.price_per_gb : visible.effective_price_per_gb;
  const effectiveDay=baseProduct ? visible.price_per_day_exact ?? visible.price_per_day ?? baseProduct.price_per_day : visible.effective_price_per_day;

  useEffect(() => {
    const state=read();
    if (state.baseline.version < relation.version && !state.review && !state.pending &&
        !Object.keys(changedEditFields(relationDraft(state.baseline),state.draft,relationFields)).length) {
      store.set(key,{...state,baseline:relation,draft:relationDraft(relation)});
    }
  }, [relation,read,store,key]);

  function update(patch: Partial<RelationEditorState>) {
    store.set(key,{...read(),...patch});
  }

  function loadReview(message:string, known?:PartnerProductRelation) {
    if(read().review?.loading)return;
    update({reviewChoices:{}});
    return loadEditRecord(store.session,session=>api<PartnerProductRelation>(route,{reviewSession:session}),
      review=>update({review}),message,known);
  }

  async function save(e:FormEvent) {
    e.preventDefault();
    const state=read();
    if(state.pending||state.review||!dirty||(mode!=="access"&&privacy)) return;
    update({error:"",notice:""});
    if (stale) {
      void loadReview("این رابطه پس از دریافت شما تغییر کرده است؛ نسخهٔ تازه را بررسی کنید.", relation);
      return;
    }
    const body:RelationPatch&{version:number}={version:baseline.version};
    if(changes.purchase_allowed!==undefined)body.purchase_allowed=changes.purchase_allowed==="default"?null:changes.purchase_allowed==="allow";
    if(changes.price_per_gb!==undefined)body.price_per_gb=changes.price_per_gb.trim()||null;
    if(changes.price_per_day!==undefined)body.price_per_day=changes.price_per_day.trim()||null;
    update({pending:true});
    try {
      const saved=await api<PartnerProductRelation>(route,{method:"PATCH",body,reviewSession:store.session});
      const keep=changedEditFields(baselineDraft,draft,relationFields.filter(field=>!scope.includes(field)));
      update({baseline:saved,draft:{...relationDraft(saved),...keep},notice:"تنظیمات همین رابطه ذخیره شد."});
      onSaved?.(saved);
    } catch(err) {
      if (isEditConflict(err)) void loadReview(err.message);
      else update({error:err instanceof Error?err.message:"ذخیرهٔ رابطهٔ همکار ناموفق بود."});
    } finally {update({pending:false});}
  }

  function applyLatest(latest:PartnerProductRelation, choices:EditChoices<RelationKey>) {
    if (relation.version > latest.version) {
      void loadReview("این رابطه دوباره تغییر کرده است؛ آخرین نسخه را بررسی کنید.",relation);
      return;
    }
    update({baseline:latest,draft:reconcileEdit(baselineDraft,draft,relationDraft(latest),relationFields,choices),review:null,reviewChoices:{},
      notice:"انتخاب‌ها در فرم اعمال شد. برای ثبت پیش‌نویس، تنظیمات را ذخیره کنید."});
    onSaved?.(latest);
  }

  return <form className="pc-card pc-form-card space-y-3" onSubmit={save}>
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <strong>{title}</strong><Badge tone={effectiveAccess?"ok":"slate"}>{effectiveAccess?"خرید مجاز":"خرید غیرمجاز"}</Badge>
    </div>
    {mode!=="rates" && <Field label="دسترسی خرید اشتراک جدید"><select className={inputClass} value={draft.purchase_allowed} onChange={e=>update({draft:{...draft,purchase_allowed:e.target.value}})} disabled={blocked}>
      <option value="default">ارث‌بری سیاست محصول</option><option value="allow">اجازهٔ اختصاصی</option><option value="deny">عدم اجازهٔ اختصاصی</option>
    </select></Field>}
    {mode!=="access" && <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="نرخ اختصاصی هر گیگ (تومان)"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" placeholder="ارث‌بری نرخ پایه" value={privacy?"":draft.price_per_gb} onChange={e=>update({draft:{...draft,price_per_gb:e.target.value}})} disabled={blocked||privacy}/></Field>
        <Field label="نرخ اختصاصی هر روز (تومان)"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" placeholder="ارث‌بری نرخ پایه" value={privacy?"":draft.price_per_day} onChange={e=>update({draft:{...draft,price_per_day:e.target.value}})} disabled={blocked||privacy}/></Field>
      </div>
      <p className="pc-quiet">نرخ مؤثر فعلی: <Money value={effectiveGb}/> / گیگ · <Money value={effectiveDay}/> / روز</p>
    </>}
    {error && <Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {review && <EditConflictReview key={review.latest?.version ?? "loading"} review={review} retry={()=>void loadReview(review.message)}
      savedChoices={reviewChoices} onChoicesChange={reviewChoices=>update({reviewChoices})}
      compare={latest => editDifferences(baselineDraft,draft,relationDraft(latest),relationFields)} apply={applyLatest}/>}
    <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked||!dirty||(mode!=="access"&&privacy)}>{pending?"در حال ذخیره…":"ذخیرهٔ تنظیمات"}</Button>
  </form>;
}
