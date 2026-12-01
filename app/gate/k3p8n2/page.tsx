"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { sessionRole, sessionToken } from "@/lib/api";
import { LoginForm } from "@/components/LoginForm";

export default function AdminEntryPage() {
  const router = useRouter();
  useEffect(() => {
    const path = window.location.pathname;
    if (path.startsWith("/") && !path.startsWith("//")) {
      sessionStorage.setItem("pp_admin_entry", path);
    }
    if (sessionToken() && sessionRole() === "admin") router.replace("/admin");
  }, [router]);
  return <LoginForm role="admin" />;
}
