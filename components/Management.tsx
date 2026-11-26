"use client";

import { useEffect, useRef, useState, useId, type FormEvent, type ReactNode } from "react";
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
export function Pagination({current,pages,total,onChange}:{current:number;pages:number;total:number;onChange:(page:number)=>void}) {
  return <nav aria-label="صفحه‌بندی" className="pc-card flex flex-wrap items-center justify-between gap-3">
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
export function useEditRecord<T>(read: (session: string | null) => Promise<T>) {
  const [review, setReview] = useState<LatestEditRecord<T> | null>(null);
  const inFlight = useRef(false);
  const originalSession = useRef(sessionToken());
  async function load(message: string, known?: T) {
    if (inFlight.current) return;
    const session = originalSession.current;
    if (sessionToken() !== session) {
      setReview({latest: null, message, error: "نشست تغییر کرده است. دوباره وارد صفحه شوید.", loading: false});
      return;
    }
    if (known !== undefined) {
      setReview({latest: known, message, error: "", loading: false});
      return;
    }
    inFlight.current = true;
    setReview({latest: null, message, error: "", loading: true});
    try {
      const latest = await read(session);
      if (sessionToken() !== session) throw new Error("نشست تغییر کرده است. دوباره وارد صفحه شوید.");
      setReview({latest, message, error: "", loading: false});
    } catch (error) {
      const detail = error instanceof Error ? error.message : "";
      setReview({latest: null, message, error: detail, loading: false});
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

export function EditConflictReview<T, K extends string>({review, retry, compare, apply}: {
  review: LatestEditRecord<T>;
  retry: () => void;
  compare: (latest: T) => EditDifference<K>[];
  apply: (latest: T, choices: EditChoices<K>) => void;
}) {
  const [choices, setChoices] = useState<EditChoices<K>>({});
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

export function RelationEditor({productId,relation,title,mode="both",onSaved}:{
  productId:number; relation:PartnerProductRelation; title:ReactNode;
  mode?:"both"|"rates"|"access"; onSaved:(value:PartnerProductRelation)=>void;
}) {
  const [baseline,setBaseline]=useState(relation);
  const [draft,setDraft]=useState(()=>relationDraft(relation));
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState(false);
  const {privacy}=usePreferences();
  const inFlight=useRef(false);
  const logSession=useRef(sessionToken());
  const route = `/admin/products/${productId}/partners/${relation.partner_id}`;
  const review = useEditRecord(session => api<PartnerProductRelation>(route,{reviewSession:session}));
  const fields = relationFields;
  const scope = fields.filter(field => mode === "both" || (mode === "access") === (field.key === "purchase_allowed"));
  const baselineDraft = relationDraft(baseline);
  const changes = changedEditFields(baselineDraft,draft,scope);
  const dirty = Object.keys(changes).length > 0;
  const stale = baseline.version < relation.version;
  const blocked = pending || review.active;

  useEffect(() => {
    if (stale && !dirty && !review.active && !inFlight.current) {
      setBaseline(relation);
      setDraft(relationDraft(relation));
    }
  }, [relation, stale, dirty, review.active]);

  async function save(e:FormEvent) {
    e.preventDefault();
    if(inFlight.current||review.active||!dirty||((mode==="rates"||mode==="both")&&privacy)) return;
    setError("");setNotice("");
    if (stale) {
      void review.load("این رابطه پس از دریافت شما تغییر کرده است؛ نسخهٔ تازه را بررسی کنید.", relation);
      return;
    }
    const body:RelationPatch&{version:number}={version:baseline.version};
    if(changes.purchase_allowed!==undefined)body.purchase_allowed=changes.purchase_allowed==="default"?null:changes.purchase_allowed==="allow";
    if(changes.price_per_gb!==undefined)body.price_per_gb=changes.price_per_gb.trim()||null;
    if(changes.price_per_day!==undefined)body.price_per_day=changes.price_per_day.trim()||null;
    inFlight.current=true;setPending(true);
    try {
      const saved=await api<PartnerProductRelation>(route,{method:"PATCH",body,reviewSession:logSession.current});
      onSaved(saved);setBaseline(saved);setDraft(relationDraft(saved));
      setNotice("تنظیمات همین رابطه ذخیره شد.");
    } catch(err) {
      if (isEditConflict(err)) void review.load(err.message);
      else setError(err instanceof Error?err.message:"ذخیرهٔ رابطهٔ همکار ناموفق بود.");
    } finally {inFlight.current=false;setPending(false);}
  }

  function applyLatest(latest:PartnerProductRelation, choices:EditChoices<RelationKey>) {
    if (relation.version > latest.version) {
      void review.load("این رابطه دوباره تغییر کرده است؛ آخرین نسخه را بررسی کنید.",relation);
      return;
    }
    setDraft(reconcileEdit(baselineDraft,draft,relationDraft(latest),fields,choices));
    setBaseline(latest);
    onSaved(latest);
    review.clear();
    setNotice("انتخاب‌ها در فرم اعمال شد. برای ثبت پیش‌نویس، تنظیمات را ذخیره کنید.");
  }

  return <form className="pc-card pc-form-card space-y-3" onSubmit={save}>
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <strong>{title}</strong><Badge tone={relation.effective_purchase_allowed?"ok":"slate"}>{relation.effective_purchase_allowed?"خرید مجاز":"خرید غیرمجاز"}</Badge>
    </div>
    {mode!=="rates" && <Field label="دسترسی خرید اشتراک جدید"><select className={inputClass} value={draft.purchase_allowed} onChange={e=>setDraft({...draft,purchase_allowed:e.target.value})} disabled={blocked}>
      <option value="default">ارث‌بری سیاست محصول</option><option value="allow">اجازهٔ اختصاصی</option><option value="deny">عدم اجازهٔ اختصاصی</option>
    </select></Field>}
    {mode!=="access" && <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="نرخ اختصاصی هر گیگ (تومان)"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" placeholder="ارث‌بری نرخ پایه" value={privacy?"":draft.price_per_gb} onChange={e=>setDraft({...draft,price_per_gb:e.target.value})} disabled={blocked||privacy}/></Field>
        <Field label="نرخ اختصاصی هر روز (تومان)"><NumericInput className={inputClass+" pc-financial-input"} min="0" max="9223372036854775807" step="1" placeholder="ارث‌بری نرخ پایه" value={privacy?"":draft.price_per_day} onChange={e=>setDraft({...draft,price_per_day:e.target.value})} disabled={blocked||privacy}/></Field>
      </div>
      <p className="pc-quiet">نرخ مؤثر فعلی: <Money value={relation.effective_price_per_gb}/> / گیگ · <Money value={relation.effective_price_per_day}/> / روز</p>
    </>}
    {error && <Banner>{error}</Banner>}{notice&&<Banner tone="ok">{notice}</Banner>}
    {review.review && <EditConflictReview key={review.review.latest?.version ?? "loading"} review={review.review} retry={review.retry}
      compare={latest => editDifferences(baselineDraft,draft,relationDraft(latest),fields)} apply={applyLatest}/>}
    <Button className="w-full sm:w-auto sm:justify-self-end" type="submit" disabled={blocked||!dirty||(mode!=="access"&&privacy)}>{pending?"در حال ذخیره…":"ذخیرهٔ تنظیمات"}</Button>
  </form>;
}
