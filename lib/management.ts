import type { Product } from "@/lib/types";

export const operationLabels = {
  allow_create: "ساخت اشتراک",
  allow_increase_gb: "افزایش حجم",
  allow_increase_days: "افزایش زمان",
  allow_decrease_gb: "کاهش حجم",
  allow_decrease_days: "کاهش زمان",
  allow_delete: "حذف اشتراک",
  allow_reset_traffic: "ریست ترافیک",
  allow_reset_link: "بازنشانی لینک",
  allow_ban: "مسدودسازی",
  allow_unban: "رفع مسدودی",
} as const;
export type Permission = keyof typeof operationLabels;
export type Permissions = Record<Permission, boolean>;
export type Preset = {
  id: number; title: string; traffic_cap_gb: string; days: number;
  sort_order: number; active: boolean; version: number;
};

export function presetIssue(product: Product, preset: Preset): string | null {
  const gb = Number(preset.traffic_cap_gb);
  if (product.min_order_gb != null && gb < Number(product.min_order_gb)) return "حجم الگو از حداقل سفارش کمتر است.";
  if (product.max_order_gb != null && gb > Number(product.max_order_gb)) return "حجم الگو از حداکثر سفارش بیشتر است.";
  if (product.min_order_days != null && preset.days < product.min_order_days) return "مدت الگو از حداقل سفارش کمتر است.";
  if (product.max_order_days != null && preset.days > product.max_order_days) return "مدت الگو از حداکثر سفارش بیشتر است.";
  return null;
}

export type ManagedProduct = Product & Permissions & {
  version: number;
  description: string | null;
  price_per_gb_exact?: string;
  price_per_day_exact?: string;
  archived: boolean;
  min_order_gb: string | null;
  max_order_gb: string | null;
  min_order_days: number | null;
  max_order_days: number | null;
  purchase_access: "all" | "selected";
  effective_purchase_allowed?: boolean;
  effective_price_per_gb?: number;
  effective_price_per_day?: number;
  can_create?: boolean;
  presets: Preset[];
};
export type PartnerProductRelation = {
  version: number;
  partner_id: number;
  username: string;
  display_name: string | null;
  purchase_allowed: boolean | null;
  price_per_gb: number | null;
  price_per_day: number | null;
  price_per_gb_exact?: string | null;
  price_per_day_exact?: string | null;
  effective_price_per_gb: number;
  effective_price_per_day: number;
  effective_purchase_allowed: boolean;
};
export type PartnerProductCredit = ManagedProduct & {
  credit_gb: string; credit_days: number;
  // Relation version is separate from the product version.
  relation_version?: number;
  purchase_allowed: boolean | null;
  override_price_per_gb?: number | null;
  override_price_per_day?: number | null;
  relation?: PartnerProductRelation;
};
export type ManagedPartner = {
  id: number; username: string; balance_toman: number; banned: boolean;
  created_jalali?: string | null; display_name: string | null; admin_note?: string | null;
  sales_suspended: boolean; version: number; subscription_count?: number; wallet_fingerprint?: string; account_key?: string;
};
export type PartnerDetail = ManagedPartner & { credits: PartnerProductCredit[] };
export type ProductSave = { product: ManagedProduct; warnings: string[] };
export type RelationPatch = {purchase_allowed?: boolean | null; price_per_gb?: string | null; price_per_day?: string | null};
export type ProductPatch = Partial<Omit<ManagedProduct,"price_per_gb"|"price_per_day">> & {price_per_gb?: string; price_per_day?: string};

export const productStatus = (p: Pick<ManagedProduct, "active" | "archived">) =>
  p.archived ? "archived" : p.active ? "active" : "disabled";
export const productStatusLabels = { active: "فعال", disabled: "غیرفعال", archived: "بایگانی" };
export const partnerStatus = (p: Pick<ManagedPartner,"banned"|"sales_suspended">) =>
  p.banned ? "banned" : p.sales_suspended ? "paused" : "active";
export const partnerStatusLabels = { active: "فعال", paused: "فروش متوقف", banned: "حساب مسدود" };

export const PAGE_SIZE = 12;
export function pageFor<T>(rows: T[], page: number) {
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.max(1, Math.min(pages, Number.isInteger(page) ? page : 1));
  return { current, pages, rows: rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE) };
}

export type EditValue = string | boolean | null;
export type EditField<K extends string = string> = {
  key: K;
  label: string;
  numbers?: boolean;
  financial?: boolean;
  labels?: Record<string, string>;
};
export type EditDifference<K extends string = string> = {
  field: EditField<K>;
  draft: EditValue;
  latest: EditValue;
  edited: boolean;
  overlaps: boolean;
};
export type EditChoices<K extends string = string> = Partial<Record<K, "draft" | "latest">>;

// Normalize only for equality. The draft keeps the exact input the user entered.
function canonicalEditValue(value: EditValue, numeric: boolean) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!numeric || !/^[+\-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return text;
  const [int, fraction = ""] = text.replace(/^[+\-]/, "").split(".");
  const whole = int.replace(/^0+(?=\d)/, "") || "0";
  const decimal = fraction.replace(/0+$/, "");
  const sign = text.startsWith("-") && (whole !== "0" || decimal) ? "-" : "";
  return sign + whole + (decimal ? "." + decimal : "");
}

export function sameEditValue(a: EditValue, b: EditValue, field: EditField) {
  return canonicalEditValue(a, !!field.numbers) === canonicalEditValue(b, !!field.numbers);
}

export function editDifferences<K extends string>(base: Record<K, EditValue>, draft: Record<K, EditValue>, latest: Record<K, EditValue>, fields: readonly EditField<K>[]): EditDifference<K>[] {
  return fields.flatMap(field => {
    const {key} = field;
    if (sameEditValue(base[key], latest[key], field)) return [];
    const edited = !sameEditValue(base[key], draft[key], field);
    return [{field, draft:draft[key], latest:latest[key], edited, overlaps:edited && !sameEditValue(draft[key], latest[key], field)}];
  });
}

export function reconcileEdit<K extends string, T extends Record<K, EditValue>>(base: T, draft: T, latest: T, fields: readonly EditField<K>[], choices: EditChoices<K>): T {
  const result = {...latest};
  for (const field of fields) {
    const key = field.key;
    const mineChanged = !sameEditValue(base[key], draft[key], field);
    const remoteChanged = !sameEditValue(base[key], latest[key], field);
    if (mineChanged && (!remoteChanged || choices[key] === "draft")) result[key] = draft[key];
  }
  return result;
}

export function changedEditFields<K extends string, T extends Record<K, EditValue>>(base: T, draft: T, fields: readonly EditField<K>[]): Partial<T> {
  const changes:Partial<T> = {};
  for (const field of fields) if (!sameEditValue(base[field.key], draft[field.key], field)) changes[field.key] = draft[field.key];
  return changes;
}
