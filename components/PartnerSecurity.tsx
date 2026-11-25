"use client";

import { FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { api, clearSession, sessionToken } from "@/lib/api";
import { ADMIN_ENTRY } from "@/lib/adminEntry";
import { formatInt } from "@/lib/format";
import { Icon, IconTile } from "@/components/Icons";
import { Badge, Banner, Button, Card, inputClass } from "@/components/ui";
import { Modal } from "@/components/Modal";
import { Facts, PageHead } from "@/components/Design";
import { FluidTabs, PreferenceControls } from "@/components/Preferences";

type Role = "admin" | "partner";
type Session = { id: string; device: string; browser: string; created_at: number; last_active_at: number;
  expires_at: number; status: "active" | "expired" | "revoked"; is_current: boolean };
type LoginEvent = { id: number; result: string; device: string; browser: string; created_at: number };
type Security = { profile: { id: number; role: Role; username: string; display_name: string | null };
  sessions: Session[]; login_events: LoginEvent[]; history_retention_days: number;
  session_retention_days: number; result_limit: number; active_sessions: number };
type Mutation = { ok: boolean; revoked: number; reauthenticate: boolean };
type Revoke = { scope: "one" | "others" | "all"; session?: Session };

const DEVICE_NAMES: Record<string, string> = { desktop: "رایانه", mobile: "تلفن همراه", tablet: "تبلت", unknown: "دستگاه ناشناخته" };
const EVENT_NAMES: Record<string, string> = { success: "ورود موفق", invalid_credentials: "ورود ناموفق",
  blocked: "حساب مسدود", rate_limited: "محدودیت تلاش ورود" };
const STATUS_NAMES = { active: "فعال", expired: "منقضی", revoked: "باطل‌شده" };
const dateTime = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: "Asia/Tehran", dateStyle: "medium", timeStyle: "short" });
function timestamp(value: number) { return dateTime.format(new Date(value * 1000)); }
function deviceTitle(device: string, browser: string) {
  return <>{DEVICE_NAMES[device] ?? DEVICE_NAMES.unknown}{" · "}<bdi>{browser === "unknown" ? "مرورگر ناشناخته" : browser}</bdi></>;
}

function PasswordInput({ label, value, onChange, autoComplete, minLength }: {
  label: string; value: string; onChange: (value: string) => void; autoComplete: string; minLength?: number;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return <div className="pc-field">
    <label htmlFor={id} className="pc-field-label">{label}</label>
    <div className="flex items-stretch gap-2">
      <input className={inputClass + " min-w-0 flex-1"} id={id} type={visible ? "text" : "password"}
        dir="ltr" value={value} onChange={event => onChange(event.target.value)} minLength={minLength}
        maxLength={200} autoComplete={autoComplete} required />
      <button type="button" className="pc-button pc-button-outline" onClick={() => setVisible(v => !v)}
        aria-pressed={visible} aria-label={visible ? `پنهان‌کردن ${label}` : `نمایش ${label}`}>
        <Icon name={visible ? "eyeOff" : "eye"} />
      </button>
    </div>
  </div>;
}

function PasswordDialog({ role, own, pending, error, onClose, onSubmit }: {
  role: Role; own: boolean; pending: boolean; error: string; onClose: () => void;
  onSubmit: (current: string, password: string) => void;
}) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [validation, setValidation] = useState("");
  const min = own && role === "admin" ? 12 : 8;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < min || password !== repeat) {
      setValidation(password !== repeat ? "تکرار رمز با رمز جدید یکسان نیست." : `رمز باید دست‌کم ${formatInt(min)} نویسه باشد.`);
      return;
    }
    setValidation("");
    onSubmit(current, password);
  }
  return <Modal title={own ? "تغییر رمز عبور" : "بازنشانی رمز همکار"} onClose={onClose} error={error || validation}>
    <form className="space-y-4" onSubmit={submit}>
      <Banner tone="warn">{own ? "با ثبت رمز جدید، همهٔ نشست‌های این حساب از جمله نشست فعلی باطل می‌شوند. باید دوباره وارد شوید."
        : "با بازنشانی رمز، همهٔ نشست‌های همین همکار باطل می‌شوند و او باید با رمز جدید وارد شود."}</Banner>
      {own && <PasswordInput label="رمز فعلی" value={current} onChange={setCurrent} autoComplete="current-password" />}
      <PasswordInput label="رمز جدید" value={password} onChange={setPassword} autoComplete="new-password" minLength={min} />
      <PasswordInput label="تکرار رمز جدید" value={repeat} onChange={setRepeat} autoComplete="new-password" minLength={min} />
      <p className="pc-quiet text-sm">حداقل {formatInt(min)} و حداکثر ۲۰۰ نویسه.</p>
      <div className="flex flex-wrap gap-2 justify-end">
        <Button tone="ghost" onClick={onClose} disabled={pending}>انصراف</Button>
        <Button type="submit" disabled={pending}>{pending ? "در حال ثبت…" : "ثبت رمز جدید"}</Button>
      </div>
    </form>
  </Modal>;
}

function SecurityPanel({ role, partnerId }: { role: Role; partnerId?: number }) {
  const own = partnerId === undefined;
  const base = own ? `/${role}/account` : `/admin/partners/${partnerId}/security`;
  const readPath = own ? `${base}/security` : base;
  const [data, setData] = useState<Security | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [revoke, setRevoke] = useState<Revoke | null>(null);
  const [pending, setPending] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const requestId = useRef(0);
  const active = useRef(false);
  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    const token = sessionToken();
    setLoading(true);
    setError("");
    try {
      const value = await api<Security>(readPath, { reviewSession: token });
      if (active.current && id === requestId.current && sessionToken() === token) setData(value);
    } catch (failure) {
      if (active.current && id === requestId.current && sessionToken() === token) {
        setData(null);
        setError(failure instanceof Error ? failure.message : "دریافت اطلاعات امنیتی ناموفق بود.");
      }
    } finally {
      if (active.current && id === requestId.current && sessionToken() === token) setLoading(false);
    }
  }, [readPath]);
  useEffect(() => {
    active.current = true;
    setData(null);
    void refresh();
    return () => { active.current = false; requestId.current += 1; };
  }, [refresh]);
  const close = () => { if (!pending) { setDialogError(""); setRevoke(null); setPasswordOpen(false); } };
  async function mutate(path: string, body: object, success: string) {
    if (pending) return;
    const token = sessionToken();
    setPending(true);
    setDialogError("");
    try {
      const result = await api<Mutation>(path, { method: "POST", body, reviewSession: token });
      if (!active.current || sessionToken() !== token) return;
      if (result.reauthenticate) {
        sessionStorage.setItem("pc_reauth_notice", "نشست فعلی با موفقیت باطل شد. دوباره وارد شوید.");
        clearSession();
        window.location.replace(role === "admin" ? ADMIN_ENTRY : "/");
        return;
      }
      setPasswordOpen(false);
      setRevoke(null);
      setNotice(success);
      void refresh();
    } catch (failure) {
      if (active.current && sessionToken() === token) setDialogError(failure instanceof Error ? failure.message : "ثبت درخواست ناموفق بود.");
    } finally {
      if (active.current && sessionToken() === token) setPending(false);
    }
  }
  return <div className="space-y-4">
    {notice && <Banner tone="ok">{notice}</Banner>}
    {error && <Card><Banner>{error}</Banner><div className="mt-3"><Button tone="ghost" onClick={() => void refresh()}>تلاش دوباره</Button></div></Card>}
    {!data && loading && <Card className="pc-quiet" ><p role="status" aria-live="polite">در حال دریافت اطلاعات حساب و نشست‌ها…</p></Card>}
    {data && <>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3"><IconTile name="lock" /><div><h2 className="font-bold">امنیت حساب</h2>
            <p className="pc-quiet text-sm">{own ? "رمز عبور و دسترسی دستگاه‌های خود را مدیریت کنید." : "دسترسی دستگاه‌های این همکار و رمز عبور او را مدیریت کنید."}</p></div></div>
          <Button tone="ghost" onClick={() => { setDialogError(""); setPasswordOpen(true); }} disabled={loading}>{own ? "تغییر رمز عبور" : "بازنشانی رمز"}</Button>
        </div>
      </Card>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div><h2 className="font-bold">نشست‌ها</h2><p className="pc-quiet text-sm">نوع دستگاه و مرورگر تقریبی است. آخرین فعالیت از درخواست‌های واقعی ثبت می‌شود.</p></div>
          <Button tone="danger" disabled={loading || data.active_sessions <= (own ? 1 : 0)} onClick={() => { setDialogError(""); setRevoke({ scope: own ? "others" : "all" }); }}>
            {own ? "ابطال سایر نشست‌ها" : "ابطال همهٔ نشست‌های همکار"}
          </Button>
        </div>
        {data.sessions.length === 0 ? <p className="pc-quiet" role="status">نشستی برای نمایش ثبت نشده است.</p> : <ul className="pc-list">
          {data.sessions.map(row => <li key={row.id} className="pc-list-row flex-wrap !items-start gap-3">
            <IconTile name={row.device === "desktop" ? "monitor" : "shield"} />
            <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2 mb-1"><strong className="text-sm">{deviceTitle(row.device, row.browser)}</strong>
              <Badge tone={row.status === "active" ? "ok" : "slate"}>{STATUS_NAMES[row.status]}</Badge>
              {own && row.is_current && <Badge tone="ok">این دستگاه</Badge>}
            </div><div className="pc-quiet text-sm space-y-1"><p>ایجاد: {timestamp(row.created_at)}</p><p>آخرین فعالیت: {timestamp(row.last_active_at)}</p><p>انقضا: {timestamp(row.expires_at)}</p></div></div>
            {row.status === "active" && <Button tone="ghost" disabled={loading} onClick={() => { setDialogError(""); setRevoke({ scope: "one", session: row }); }}>ابطال نشست</Button>}
          </li>)}
        </ul>}
        <p className="pc-quiet text-xs mt-3">حداکثر {formatInt(data.result_limit)} نشست اخیر؛ نشست‌های منقضی تا {formatInt(data.session_retention_days)} روز پس از انقضا نگهداری می‌شوند.</p>
      </Card>
      <Card>
        <h2 className="font-bold mb-2">تاریخچهٔ ورود</h2>
        <p className="pc-quiet text-sm mb-4">فقط رویدادهای واقعی پس از فعال‌شدن ثبت تاریخچه و در {formatInt(data.history_retention_days)} روز اخیر نمایش داده می‌شوند.</p>
        {data.login_events.length === 0 ? <p className="pc-quiet" role="status">رویداد ورودی ثبت نشده است.</p> : <ul className="pc-list">
          {data.login_events.map(row => <li key={row.id} className="pc-list-row flex-wrap !items-start gap-3">
            <IconTile name={row.result === "success" ? "check" : "shield"} />
            <div className="min-w-0 flex-1"><strong className="text-sm">{deviceTitle(row.device, row.browser)}</strong><p className="pc-quiet text-sm">{timestamp(row.created_at)}</p></div>
            <Badge tone={row.result === "success" ? "ok" : "warn"}>{EVENT_NAMES[row.result] ?? "نامشخص"}</Badge>
          </li>)}
        </ul>}
      </Card>
    </>}
    {passwordOpen && <PasswordDialog role={role} own={own} pending={pending} error={dialogError} onClose={close}
      onSubmit={(current, password) => void mutate(`${base}/password`, { ...(own ? { current_password: current } : {}), new_password: password }, "رمز همکار تغییر کرد و نشست‌های او باطل شدند.")} />}
    {revoke && <Modal title="تأیید ابطال نشست" onClose={close} error={dialogError}>
      <p className="mb-4">{revoke.scope === "others" ? "نشست فعلی شما باقی می‌ماند و همهٔ نشست‌های دیگر این حساب باطل می‌شوند."
        : revoke.scope === "all" ? "همهٔ نشست‌های این همکار باطل می‌شوند."
          : revoke.session?.is_current ? "نشست فعلی شما باطل می‌شود و باید دوباره وارد شوید." : "دسترسی همین دستگاه باطل می‌شود و برای ورود دوباره به رمز عبور نیاز دارد."}</p>
      <div className="flex flex-wrap gap-2 justify-end">
        <Button tone="ghost" disabled={pending} onClick={close}>انصراف</Button>
        <Button tone="danger" disabled={pending} onClick={() => void mutate(`${base}/sessions/revoke`, { scope: revoke.scope, ...(revoke.session ? { session_id: revoke.session.id } : {}) }, "ابطال نشست‌ها انجام شد.")}>{pending ? "در حال ثبت…" : "ابطال نشست"}</Button>
      </div>
    </Modal>}
  </div>;
}

export function PartnerSecurity({ partnerId }: { partnerId: number }) {
  return <SecurityPanel key={partnerId} role="admin" partnerId={partnerId} />;
}

export function AccountPage({ role }: { role: Role }) {
  const [tab, setTab] = useState<"profile" | "security" | "appearance">("profile");
  const [profile, setProfile] = useState<{ id: number; username: string; display_name?: string | null } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const token = sessionToken();
    api<typeof profile>(`/${role}/me`, { reviewSession: token }).then(value => {
      if (active && sessionToken() === token) setProfile(value);
    }).catch(reason => { if (active && sessionToken() === token) setError(reason instanceof Error ? reason.message : "دریافت اطلاعات ناموفق بود."); });
    return () => { active = false; };
  }, [role]);
  const tabs = [{ id: "profile", label: "حساب" }, { id: "security", label: "امنیت و نشست‌ها" },
    { id: "appearance", label: "ظاهر و حریم خصوصی" }];
  return <>
    <PageHead title="حساب و امنیت" description="مدیریت حساب، رمز عبور، نشست‌ها و ترجیحات نمایش" />
    <FluidTabs items={tabs} value={tab} onChange={key => setTab(key as typeof tab)} idPrefix="account" />
    <section role="tabpanel" id="account-panel-profile" aria-labelledby="account-tab-profile" hidden={tab !== "profile"}>
      <Card><div className="flex items-center gap-3 mb-4"><IconTile name="user" /><h2 className="font-bold">اطلاعات حساب</h2></div>
        {error ? <Banner>{error}</Banner> : profile ? <Facts rows={[["نام کاربری", <bdi key="name">{profile.username}</bdi>], ["نقش", role === "admin" ? "مدیر" : "همکار"], ...(profile.display_name ? [["نام نمایشی", profile.display_name] as [string, string]] : [])]} /> : <p className="pc-quiet" role="status">در حال دریافت اطلاعات حساب…</p>}
      </Card>
    </section>
    <section role="tabpanel" id="account-panel-security" aria-labelledby="account-tab-security" hidden={tab !== "security"}><SecurityPanel role={role} /></section>
    <section role="tabpanel" id="account-panel-appearance" aria-labelledby="account-tab-appearance" hidden={tab !== "appearance"}>
      <Card><h2 className="font-bold mb-4">ترجیحات نمایش</h2><PreferenceControls /></Card>
    </section>
  </>;
}
