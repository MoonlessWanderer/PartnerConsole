import Link from "next/link";
import { Banner } from "@/components/ui";
import type { SubscriptionPresence } from "@/lib/types";

export function presenceLabel(presence?: SubscriptionPresence) {
  return presence?.status === "unsupported" ? "دادهٔ اتصال در دسترس نیست" : "اتصال نامشخص";
}

export function SubscriptionConnection({presence}: {presence?: SubscriptionPresence}) {
  return <span className="pc-quiet block text-xs">{presenceLabel(presence)}</span>;
}

export function UnavailableOnlineFilter({path, query}: {path: string; query: string}) {
  const otherFilters = new URLSearchParams(query);
  otherFilters.delete("presence");
  otherFilters.delete("offset");
  const href = otherFilters.size ? path + "?" + otherFilters : path;

  return <Banner tone="warn">
    <p>فیلتر آنلاین در دسترس نیست. دادهٔ معتبر اتصال دریافت نمی‌شود.</p>
    <Link className="pc-positive-text underline" href={href}>نمایش اشتراک‌ها بدون فیلتر آنلاین</Link>
  </Banner>;
}
