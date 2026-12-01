"use client";

import { FinancialValue } from "@/components/Preferences";
import type { ReactNode } from "react";
import { Facts, WalletDebit } from "@/components/Design";
import { Banner } from "@/components/ui";
import type { Quote } from "@/lib/types";
import { formatDate, formatDays, formatGb, formatInt, formatToman } from "@/lib/format";

function quoteVolume(gb: string, bytes?: number | null) {
  if (Number(gb) === 0 && bytes != null && bytes > 0) return `${formatInt(bytes)} بایت`;
  return formatGb(gb);
}

export function QuoteBox({ quote }: { quote: Quote | null }) {
  if (!quote) return <p className="pc-quiet" role="status">خلاصهٔ هزینه پس از دریافت پیش‌فاکتور نمایش داده می‌شود.</p>;
  const resetBytes = quote.action === "reset_traffic" ? quote.used_bytes : null;

  const rows: [string, ReactNode][] = [
    ["مبدأ", <bdi dir="ltr">{formatDate(quote.base_jalali)}</bdi>],
    ["پایان", <bdi dir="ltr">{formatDate(quote.end_jalali)}</bdi>],
    ["حجم و مدت لازم", <>{quoteVolume(quote.need_gb, resetBytes)} و {formatDays(quote.need_days)}</>],
    ["سهم اعتبار", <FinancialValue>{formatGb(quote.gb_from_credit)} و {formatDays(quote.days_from_credit)}</FinancialValue>],
    ["نرخ هر گیگ / روز", <FinancialValue>{formatToman(quote.price_per_gb)} / {formatToman(quote.price_per_day)}</FinancialValue>],
    ["سهم کیف پول", <FinancialValue>{quoteVolume(quote.gb_paid, resetBytes)} و {formatDays(quote.days_paid)}</FinancialValue>],
  ];
  if (Number(quote.gb_refund) > 0 || quote.days_refund > 0) {
    rows.push(["برگشت پس از تأیید پنل", <FinancialValue>{formatGb(quote.gb_refund)} و {formatDays(quote.days_refund)}</FinancialValue>]);
  }
  if (quote.before_cap_gb != null || quote.after_cap_gb != null) rows.push(["سقف حجم قبل ← بعد", <>{formatGb(quote.before_cap_gb)} ← {formatGb(quote.after_cap_gb)}</>]);
  if (quote.before_end_jalali || quote.after_end_jalali) rows.push(["تاریخ پایان قبل ← بعد", <bdi dir="ltr">{formatDate(quote.before_end_jalali)} / {formatDate(quote.after_end_jalali)}</bdi>]);
  if (quote.used_gb != null) rows.push(["مصرف فعلی", quoteVolume(quote.used_gb, quote.used_bytes)]);
  if (quote.remaining_after_gb != null) rows.push(["ماندهٔ حجم پس از اقدام",quoteVolume(quote.remaining_after_gb, quote.remaining_after_bytes)]);
  if (quote.remaining_after_days != null) rows.push(["روز تقویمی مانده پس از اقدام",formatDays(quote.remaining_after_days)]);

  return (
    <div className="space-y-3 text-sm">
      <Facts rows={rows}/>
      <WalletDebit amount={quote.toman} />
      {quote.message ? <Banner>{quote.message}</Banner> :
        !quote.affordable && <Banner>کسری موجودی: <FinancialValue>{formatToman(quote.shortage_toman)}</FinancialValue></Banner>}
    </div>
  );
}
