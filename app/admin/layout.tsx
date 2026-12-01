import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppShell, type NavItem } from "@/components/Shell";
import { ADMIN_ENTRY } from "@/lib/adminEntry";

export const metadata: Metadata = { manifest: "/manifest-admin.webmanifest" };

const items: NavItem[] = [
  { href: "/admin", label: "داشبورد", icon: "home" },
  { href: "/admin/panels", label: "پنل‌ها", icon: "panels", group: "مدیریت" },
  { href: "/admin/products", label: "محصولات", icon: "product", group: "مدیریت" },
  { href: "/admin/partners", label: "همکاران", icon: "users", group: "مدیریت" },
  { href: "/admin/subscriptions", label: "اشتراک‌ها", icon: "layers", group: "مدیریت" },
  { href: "/admin/ledger", label: "دفترکل", icon: "receipt", group: "مالی" },
  { href: "/admin/reports", label: "گزارش‌ها", icon: "reports", group: "مالی" },
  { href: "/admin/operations", label: "عملیات ناتمام", icon: "clock", group: "عملیات" },
  { href: "/admin/account", label: "حساب من", icon: "user" },
];

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <AppShell role="admin" items={items} loginPath={ADMIN_ENTRY}>{children}</AppShell>;
}
