"use client";

import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { sessionRole, sessionToken, sessionUsername } from "@/lib/api";
import { Icon } from "@/components/Icons";

type Theme = "light" | "dark" | "system";
type Toast = { text: string; tone: "ok" | "error" | "warn"; id: number };
type Preferences = {
  privacy: boolean; setPrivacy: (value: boolean) => void;
  theme: Theme; setTheme: (value: Theme) => void;
  collapsed: boolean; setCollapsed: (value: boolean) => void;
  notify: (text: string, tone?: Toast["tone"]) => void;
};
const fallback: Preferences = { privacy: false, setPrivacy: () => {}, theme: "system", setTheme: () => {}, collapsed: false, setCollapsed: () => {}, notify: () => {} };
const Context = createContext<Preferences>(fallback);
export function usePreferences() { return useContext(Context); }
function read(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function write(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* preferences remain available until reload */ } }
function accountPreferenceKey() {
  const role = sessionRole(), token = sessionToken();
  if (!role || !token) return "";
  // Decode the stable subject for a display preference only. Authentication and authorization remain server-side.
  try {
    const encoded = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { sub, role: subjectRole } = JSON.parse(atob(encoded));
    if (subjectRole === role && typeof sub === "string" && /^\d+$/.test(sub)) return `pc.privacy.${role}.${sub}`;
  } catch { /* Malformed tokens are rejected by authenticated API requests. */ }
  const user = sessionUsername();
  return user ? `pc.privacy.${role}.${user}` : "";
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [theme, setThemeState] = useState<Theme>("system");
  // Prefer a masked first paint until the account preference has been read.
  const [privacy, setPrivacyState] = useState(true);
  const [collapsed, setCollapsedState] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const account = useRef("");
  useEffect(() => {
    const update = () => {
      const saved = read("pc.theme");
      setThemeState(saved === "dark" || saved === "light" ? saved : "system");
      setCollapsedState(read("pc.sidebar") === "closed");
      const key = accountPreferenceKey();
      if (key !== account.current) setToast(null);
      account.current = key;
      setPrivacyState(Boolean(key && read(key) === "enabled"));
    };
    update();
    window.addEventListener("storage", update);
    window.addEventListener("pc:session", update);
    return () => { window.removeEventListener("storage", update); window.removeEventListener("pc:session", update); };
  }, [pathname]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "dark" : "light") : theme;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    document.documentElement.dataset.privacy = privacy ? "on" : "off";
  }, [privacy]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const setTheme = (value: Theme) => { setThemeState(value); write("pc.theme", value); };
  const setPrivacy = (value: boolean) => {
    const key = accountPreferenceKey();
    setPrivacyState(value);
    if (key) write(key, value ? "enabled" : "disabled");
    setToast(null);
  };
  const setCollapsed = (value: boolean) => { setCollapsedState(value); write("pc.sidebar", value ? "closed" : "open"); };
  const notify = (text: string, tone: Toast["tone"] = "ok") => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, tone, id: Date.now() });
    timer.current = setTimeout(() => setToast(null), 3500);
  };
  return <Context.Provider value={{ theme, setTheme, privacy, setPrivacy, collapsed, setCollapsed, notify }}>
    {children}
    <div className="pc-toast-region" aria-live="polite" aria-atomic="true">
      {toast && <div className={`pc-toast pc-tone-${toast.tone === "ok" ? "ok" : toast.tone === "warn" ? "warn" : "bad"}`} key={toast.id}>
        <Icon name={toast.tone === "ok" ? "check" : "info"} /><span>{toast.text}</span>
        <button type="button" aria-label="بستن پیام" onClick={() => setToast(null)}><Icon name="close" /></button>
      </div>}
    </div>
  </Context.Provider>;
}

/** Explicit display-only privacy boundary; financial controls must separately require reveal. */
export function FinancialValue({ children, className = "" }: { children: ReactNode; className?: string }) {
  const { privacy } = usePreferences();
  return <span className={`pc-money-value ${className}`} aria-label={privacy ? "مقدار مالی پنهان" : undefined}>{privacy ? "••••" : children}</span>;
}
export function PrivacyGate({ children }: { children: ReactNode }) {
  const { privacy, setPrivacy } = usePreferences();
  if (!privacy) return <>{children}</>;
  return <div className="pc-privacy-gate"><Icon name="eyeOff" /><p>اطلاعات مالی پوشانده شده است. برای بررسی و تأیید، ابتدا مبلغ و اثر واقعی را مشاهده کنید.</p>
    <button type="button" className="pc-button pc-button-outline" onClick={() => setPrivacy(false)}>نمایش اطلاعات مالی</button>
  </div>;
}
export function PrivacyToggle() {
  const { privacy, setPrivacy } = usePreferences();
  return <button className="pc-tool" type="button" aria-label={privacy ? "نمایش اطلاعات مالی" : "پنهان‌کردن اطلاعات مالی"} title={privacy ? "نمایش اطلاعات مالی" : "حریم خصوصی"} aria-pressed={privacy} onClick={() => setPrivacy(!privacy)}><Icon name={privacy ? "eyeOff" : "eye"} /></button>;
}
export function ThemeSelector({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = usePreferences();
  return <label className={compact ? "pc-theme-control" : "pc-field"}>
    {compact ? <Icon name={theme === "dark" ? "moon" : theme === "light" ? "sun" : "monitor"} /> : <span className="pc-field-label">ظاهر برنامه</span>}
    <select className={compact ? "pc-theme-select" : "pc-input"} aria-label="انتخاب ظاهر برنامه" title="انتخاب ظاهر برنامه" value={theme} onChange={e => setTheme(e.target.value as Theme)}>
      <option value="system">سیستم</option><option value="light">روشن</option><option value="dark">تیره</option>
    </select>
  </label>;
}
export function PreferenceControls() {
  const { privacy, setPrivacy } = usePreferences();
  return <div className="space-y-3"><ThemeSelector />
    <label className="pc-setting-row"><span>حریم خصوصی — مخفی کردن اطلاعات مالی</span><input type="checkbox" checked={privacy} onChange={e => setPrivacy(e.target.checked)} /></label>
  </div>;
}
export function FluidTabs({ items, value, onChange, idPrefix }: { items: Array<{ id: string; label: string }>; value: string; onChange: (id: string) => void; idPrefix?: string }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  function keyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const length = items.length;
    const next = event.key === "ArrowRight" ? (index - 1 + length) % length : event.key === "ArrowLeft" ? (index + 1) % length : event.key === "Home" ? 0 : event.key === "End" ? length - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); onChange(items[next].id); refs.current[next]?.focus();
  }
  return <div className="pc-tabs pc-fluid-tabs" role="tablist" aria-label="بخش‌های صفحه">{items.map((item, index) => <button type="button" role="tab" id={idPrefix ? `${idPrefix}-tab-${item.id}` : undefined} aria-controls={idPrefix ? `${idPrefix}-panel-${item.id}` : undefined} ref={el => { refs.current[index] = el; }} key={item.id} aria-selected={value === item.id} tabIndex={value === item.id ? 0 : -1} onKeyDown={e => keyboard(e, index)} onClick={() => onChange(item.id)}>{item.label}</button>)}</div>;
}

export function useCopyText() {
  const { notify } = usePreferences();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function copy(text: string) {
    setError(""); setCopied(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true); notify("کپی شد");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
      return true;
    } catch {
      const message = "کپی انجام نشد؛ امکان دسترسی به کلیپ‌بورد را بررسی کنید.";
      setError(message); notify(message, "error"); return false;
    }
  }
  return { copied, error, copy };
}
