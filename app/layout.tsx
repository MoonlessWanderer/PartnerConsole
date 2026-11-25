import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { PreferencesProvider } from "@/components/Preferences";
import { PwaRegistration } from "@/components/PwaRegistration";
import "./globals.css";

export const metadata: Metadata = {
  title: "Partner Console",
  description: "Partner Console for creating and managing subscriptions",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "PartnerConsole", statusBarStyle: "default" },
  icons: { icon: "/icons/partnerconsole-192.png", apple: "/icons/partnerconsole-192.png" },
};
export const viewport: Viewport = { themeColor: "#07584f", viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fa" dir="rtl" suppressHydrationWarning>
      <body><PreferencesProvider><PwaRegistration />{children}</PreferencesProvider></body>
    </html>
  );
}
