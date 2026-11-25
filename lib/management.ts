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
export type ManagedProduct = Product & Permissions & {
  version: number;
  description: string | null;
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
