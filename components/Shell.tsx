"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { api, clearSession, logoutSession, sessionRole, sessionToken, sessionUsername } from "@/lib/api";
import { Banner, Button, Skeleton } from "@/components/ui";
import { PrivacyToggle, ThemeSelector, usePreferences } from "@/components/Preferences";
import { NotificationCenter } from "@/components/Notifications";
import { BrandMark, Icon, type IconName } from "@/components/Icons";

export type NavItem = { href: string; label: string; icon: IconName; group?: string };

export function AppShell({ role, items, loginPath, children }: {
  role: "admin" | "partner";
  items: NavItem[];
  loginPath: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [activeSession, setActiveSession] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [failedLogout, setFailedLogout] = useState<string | null>(null);
  const [pendingLogout, setPendingLogout] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(false);
  const { collapsed, setCollapsed } = usePreferences();
  const drawer = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const submitting = useRef<string | null>(null);
  const pending = activeSession !== null && pendingLogout === activeSession;
  const roleLabel = role === "partner" ? "پنل همکار" : "پنل مدیریت";
  const home = role === "partner" ? "/partner" : "/admin";
  const current = items.find(item => pathname === item.href || (item.href !== home && pathname.startsWith(item.href + "/")));
  const mobilePaths = role === "partner" ? [home, "/partner/subscriptions", "/partner/products", "/partner/ledger"] : [home, "/admin/partners", "/admin/subscriptions"];
  const mobileItems = mobilePaths.flatMap(path => items.filter(item => item.href === path));
  const accountPath = `${home}/account`;
  const sidebarItems = items.filter(item => item.href !== accountPath);
  const groupNames = [...new Set(sidebarItems.map(item => item.group || ""))];

  useEffect(() => {
    function syncSession() {
      const token = sessionToken();
      const valid = token && localStorage.getItem("pp_role") === role;
      setActiveSession(valid ? token : null);
      if (!valid) {
        router.replace(loginPath);
        return;
      }
      setUsername(sessionUsername());
    }
    syncSession();
    window.addEventListener("storage", syncSession);
    window.addEventListener("pc:session", syncSession);
    return () => { window.removeEventListener("storage", syncSession); window.removeEventListener("pc:session", syncSession); };
  }, [role, router, loginPath]);

  useEffect(() => {
    if (!activeSession) return;
    let ignore = false;
    api<{ username: string }>(`/${role}/me`).then(profile => {
      if (!ignore && activeSession === sessionToken()) setUsername(profile.username);
    }).catch(() => {});
    return () => { ignore = true; };
  }, [role, activeSession, pathname]);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update(); window.addEventListener("offline", update); window.addEventListener("online", update);
    return () => { window.removeEventListener("offline", update); window.removeEventListener("online", update); };
  }, []);

  useEffect(() => {
    const dialog = drawer.current;
    if (!open || !dialog) return;
    dialog.showModal();
    const desktop = window.matchMedia("(min-width: 1024px)");
    function closeOnDesktop() {
      if (desktop.matches) setOpen(false);
    }
    desktop.addEventListener("change", closeOnDesktop);
    return () => {
      dialog.close();
      desktop.removeEventListener("change", closeOnDesktop);
      trigger.current?.focus();
    };
  }, [open, activeSession]);

  async function logout() {
    const token = activeSession;
    const isCurrent = () => token === sessionToken() && role === sessionRole();
    if (!token || !isCurrent() || submitting.current === token) return;
    submitting.current = token;
    setPendingLogout(token);
    setFailedLogout(null);
    try {
      await logoutSession(role, token);
      if (isCurrent()) {
        clearSession();
        router.replace(loginPath);
      }
    } catch {
      if (isCurrent()) {
        setOpen(false);
        setFailedLogout(token);
      }
    } finally {
      if (submitting.current === token) {
        submitting.current = null;
        setPendingLogout(null);
      }
    }
  }

  function navEntry(item: NavItem) {
    const active = current === item;
    return <Link className="pc-nav-link" href={item.href} key={item.href} onClick={() => setOpen(false)}
      aria-current={active ? (pathname === item.href ? "page" : "location") : undefined} title={item.label} aria-label={item.label}>
      <Icon name={item.icon} /><span className="pc-nav-text">{item.label}</span>
    </Link>;
  }

  function account() {
    return <div className="pc-side-account">
      <Link href={accountPath} className="pc-nav-link pc-account-link" title="حساب من" aria-current={pathname.startsWith(accountPath) ? "page" : undefined} onClick={() => setOpen(false)}><Icon name="user" /><span className="pc-nav-text">حساب من</span></Link>
      <div className="pc-account">
        <span className="pc-avatar" aria-hidden="true">{username.slice(0, 1).toUpperCase() || "–"}</span>
        <div className="min-w-0 pc-account-text">
          <bdi className="block truncate font-bold" dir="ltr" title={username}>{username}</bdi>
          <div className="pc-quiet">{role === "admin" ? "مدیر سیستم" : "حساب همکار"}</div>
        </div>
      </div>
      <Button tone="ghost" label={pending ? "در حال خروج…" : "خروج"} disabled={pending} onClick={logout}><Icon name="exit" />{pending ? "در حال خروج…" : "خروج"}</Button>
    </div>;
  }

  function groupedNav() {
    return groupNames.map(group => <div className="pc-nav-group" key={group}>{group && <p className="pc-nav-caption">{group}</p>}{sidebarItems.filter(item => (item.group || "") === group).map(navEntry)}</div>);
  }

  if (!activeSession) return <div className="pc-session-skeleton"><Skeleton label="در حال بررسی نشست…" lines={3} /></div>;

  return <div className="pc-shell" data-collapsed={collapsed}>
    <aside className="pc-side pc-desktop-only" aria-label={roleLabel}>
      <div className="pc-side-brand"><Link href={home} aria-label="خانهٔ پنل"><BrandMark /></Link></div>
      <p className="pc-side-role">{roleLabel}</p>
      <nav aria-label="منوی اصلی">{groupedNav()}</nav>
      <button className="pc-collapse pc-tool" type="button" aria-label={collapsed ? "باز کردن سایدبار" : "جمع کردن سایدبار"} aria-expanded={!collapsed} title={collapsed ? "باز کردن سایدبار" : "جمع کردن سایدبار"} onClick={() => setCollapsed(!collapsed)}><Icon name="collapse" /><span className="pc-nav-text">جمع کردن منو</span></button>
      {account()}
    </aside>
    <div className="pc-shell-content">
      <header className="pc-top">
        <span className="pc-role-indicator pc-desktop-only">{roleLabel}<Icon name="left" /><strong>{current?.label || "حساب من"}</strong></span>
        <Link href={home} className="pc-mobile-only pc-top-brand" aria-label="خانهٔ پنل"><BrandMark /></Link>
        <div className="pc-header-tools">
          <PrivacyToggle /><ThemeSelector compact /><NotificationCenter key={activeSession} role={role} />
          <Link href={accountPath} className="pc-account pc-desktop-only" aria-label="حساب من">
            <bdi dir="ltr" className="pc-top-username max-w-48 truncate" title={username}>{username}</bdi><span className="pc-avatar" aria-hidden="true">{username.slice(0, 1).toUpperCase() || "–"}</span>
          </Link>
          <button type="button" className="pc-mobile-only pc-menu-trigger" aria-label="باز کردن منو"
            aria-expanded={open} aria-controls="pc-navigation" onClick={event => { trigger.current = event.currentTarget; setOpen(true); }}><Icon name="menu" /></button>
        </div>
      </header>
      <main className="pc-main">
        {offline && <div className="mb-4"><Banner tone="warn">اینترنت قطع است. عملیات حساس و مالی آفلاین ثبت نمی‌شوند؛ پس از اتصال دوباره وضعیت را بررسی کنید.</Banner></div>}
        {failedLogout === activeSession && <div className="mb-4"><Banner>خروج انجام نشد. اتصال اینترنت را بررسی کنید و دوباره روی خروج بزنید.</Banner></div>}
        <Fragment key={activeSession}><div className="pc-page-motion">{children}</div></Fragment>
      </main>
      <nav className="pc-mobile-nav" aria-label="ناوبری پایین">
        {mobileItems.map(navEntry)}
        <button type="button" aria-expanded={open} aria-controls="pc-navigation"
          data-active={Boolean(current && !mobileItems.includes(current))}
          onClick={event => { trigger.current = event.currentTarget; setOpen(true); }}>
          <Icon name="more" /><span>بیشتر</span>
        </button>
      </nav>
    </div>
    <dialog ref={drawer} id="pc-navigation" aria-labelledby="pc-navigation-title" className="pc-drawer"
      onCancel={event => { event.preventDefault(); setOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="pc-drawer-inner">
        <header className="pc-side-brand justify-between">
          <div id="pc-navigation-title"><BrandMark /></div>
          <button type="button" className="pc-menu-trigger" aria-label="بستن منو" onClick={() => setOpen(false)} autoFocus><Icon name="close" /></button>
        </header>
        <p className="pc-side-role">{roleLabel}</p>
        <nav aria-label="بخش‌های پنل">{groupedNav()}</nav>
        {account()}
      </div>
    </dialog>
  </div>;
}
