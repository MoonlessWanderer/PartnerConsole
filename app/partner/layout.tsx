"use client";

import type { ReactNode } from "react";
import { AppShell, type NavItem } from "@/components/Shell";

const items: NavItem[] = [
  { href: "/partner", label: "داشبورد", icon: "home" },
  { href: "/partner/subscriptions", label: "اشتراک‌ها", icon: "layers" },
  { href: "/partner/products", label: "محصولات", icon: "product" },
  { href: "/partner/ledger", label: "حساب مالی", icon: "wallet" },
  { href: "/partner/reports", label: "گزارش‌ها", icon: "reports" },
  { href: "/partner/account", label: "حساب من", icon: "user" },
];

export default function PartnerLayout({ children }: { children: ReactNode }) {
  return <AppShell role="partner" items={items} loginPath="/">{children}</AppShell>;
}
