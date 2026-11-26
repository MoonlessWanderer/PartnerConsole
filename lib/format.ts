const FA = "۰۱۲۳۴۵۶۷۸۹";

export function faDigits(value: string | number | null | undefined): string {
  return String(value ?? "").replace(/\d/g, (digit) => FA[Number(digit)] ?? digit);
}

export function formatInt(value: string | number | null | undefined): string {
  if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
    return faDigits(BigInt(value.trim()).toLocaleString("en-US"));
  }
  const num = Math.trunc(Number(value) || 0);
  return faDigits(num.toLocaleString("en-US"));
}

export function formatToman(value: string | number | null | undefined): string {
  return `${formatInt(value)} تومان`;
}

export function formatGb(value: string | number | null | undefined): string {
  const text = String(value ?? "").trim();
  if (!text || !Number.isFinite(Number(text))) return "—";
  // Quantities are transmitted as decimal strings. Passing them through a
  // binary float would lose digits for large balances with fractional credit.
  const decimal = /^([+-]?)(\d*)(?:\.(\d+))?$/.exec(text);
  if (!decimal) {
    const expanded = Number(text).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
    return `${faDigits(expanded)} گیگ`;
  }
  const [, sign, whole, fraction = ""] = decimal;
  const integer = whole.replace(/^0+(?=\d)/, "") || "0";
  const tail = fraction.replace(/0+$/, "");
  return `${sign === "-" ? "-" : ""}${faDigits(integer + (tail ? `.${tail}` : ""))} گیگ`;
}

export function formatDays(value: string | number | null | undefined): string {
  return `${formatInt(value)} روز`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  return faDigits(value);
}

export const STATUS_LABEL: Record<string, string> = {
  active: "فعال",
  expired: "منقضی",
  banned: "مسدود",
  banned_partner: "مسدود به‌خاطر همکار",
};

export const REASON_LABEL: Record<string, string> = {
  create: "ساخت اشتراک",
  increase: "افزایش",
  decrease: "کاهش",
  delete_refund: "بازگشت حذف",
  reset_traffic: "ریست ترافیک",
  admin_adjust: "تعدیل ادمین",
  operation_rollback: "برگشت عملیات",
};

export const ASSET_LABEL: Record<string, string> = {
  toman: "تومان",
  gb: "گیگ",
  days: "روز",
};

export function formatAmount(asset: string, amount: string | number): string {
  const sign = Number(amount) > 0 ? "+" : "";
  if (asset === "toman") return `${sign}${formatToman(amount)}`;
  if (asset === "days") return `${sign}${formatDays(amount)}`;
  return `${sign}${formatGb(amount)}`;
}
