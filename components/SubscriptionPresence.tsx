"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Banner } from "@/components/ui";
import { api, sessionToken } from "@/lib/api";
import type { SubscriptionPresence } from "@/lib/types";

const timeFormat = new Intl.DateTimeFormat("fa-IR", {
  timeZone: "Asia/Tehran", dateStyle: "short", timeStyle: "medium",
});

export function presenceLabel(presence?: SubscriptionPresence, expired = false) {
  const status = expired ? "stale" : presence?.status;
  switch (status) {
    case "online": return "آنلاین";
    case "offline": return "آفلاین";
    case "stale": return "دادهٔ اتصال قدیمی است";
    case "unsupported": return "دادهٔ اتصال در دسترس نیست";
    default: return "اتصال نامشخص";
  }
}

export function ConnectionTime({presence}: {presence?: SubscriptionPresence}) {
  const value = presence?.source_observed_at;
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return <time className="pc-quiet text-xs" dateTime={value}>آخرین مشاهدهٔ نود {timeFormat.format(new Date(value))}</time>;
}

export function usePresenceExpired(presence?: SubscriptionPresence): boolean {
  const deadline = presence?.valid_until;
  const [expired, setExpired] = useState<string | undefined>();
  useEffect(() => {
    if (!deadline) return;
    let timeout: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timeout);
      const remaining = Date.parse(deadline) - Date.now();
      if (remaining <= 0) setExpired(deadline);
      else timeout = setTimeout(() => setExpired(deadline), remaining);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", update);
    };
  }, [deadline]);
  return !!deadline && deadline === expired;
}

export function pollVisiblePresence(
  refresh: (current: () => boolean) => Promise<boolean>,
  {immediate = false, onError}: {immediate?: boolean; onError?: (error: unknown) => void} = {},
) {
  const token = sessionToken();
  let disposed = false;
  let running = false;
  let enabled = true;
  let timer: ReturnType<typeof setTimeout>;
  const current = () => !disposed && sessionToken() === token;
  function schedule(delay: number) {
    clearTimeout(timer);
    if (current() && enabled && document.visibilityState === "visible" && navigator.onLine) {
      timer = setTimeout(run, delay);
    }
  }
  async function run(first = false) {
    if (!current() || !enabled || running
      || (!first && (document.visibilityState !== "visible" || !navigator.onLine))) return;
    running = true;
    try {
      enabled = await refresh(current);
    } catch (error) {
      if (current()) onError?.(error);
    } finally {
      running = false;
      schedule(7_000);
    }
  }
  function resume() { schedule(0); }
  if (immediate) timer = setTimeout(() => run(true), 0);
  else schedule(7_000);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  return () => {
    disposed = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
  };
}

export function useDetailPresence(path: string, initial?: SubscriptionPresence) {
  const [latest, setLatest] = useState<{path: string; value: SubscriptionPresence}>();
  const enabled = Boolean(initial && initial.status !== "unsupported");
  useEffect(() => {
    if (!enabled) return;
    return pollVisiblePresence(async (current) => {
      const value = await api<SubscriptionPresence>(path + "/presence");
      if (current()) setLatest({path, value});
      return value.status !== "unsupported";
    });
  }, [path, enabled]);
  return latest?.path === path ? latest.value : initial;
}

export function SubscriptionConnection({presence, expired = false}: {presence?: SubscriptionPresence; expired?: boolean}) {
  const tone = !expired && presence?.status === "online" ? "pc-positive-text" : "pc-quiet";
  return <span className={tone + " block text-xs"}>{presenceLabel(presence, expired)}</span>;
}

export function UnavailableOnlineFilter({
  path, query, presence, expired,
}: {path: string; query: string; presence?: SubscriptionPresence; expired?: boolean}) {
  const otherFilters = new URLSearchParams(query);
  otherFilters.delete("presence");
  otherFilters.delete("offset");
  const href = otherFilters.size ? path + "?" + otherFilters : path;

  const message = expired || presence?.status === "stale" ? "دادهٔ اتصال قدیمی است. منتظر دریافت دادهٔ تازه بمانید."
    : presence?.coverage === "partial" ? "پوشش اتصال ناقص است و شمار کل اشتراک‌های آنلاین مشخص نیست."
    : "فیلتر آنلاین در دسترس نیست. دادهٔ معتبر اتصال دریافت نمی‌شود.";
  return <Banner tone="warn">
    <p>{message}</p>
    <ConnectionTime presence={presence}/>
    <Link className="pc-positive-text underline" href={href}>نمایش اشتراک‌ها بدون فیلتر آنلاین</Link>
  </Banner>;
}
