"use client";

import { useEffect,useState } from "react";
import { api } from "@/lib/api";
import { PageHead,ActionLink } from "@/components/Design";
import { Skeleton, Banner } from "@/components/ui";
import { Metric,SubscriptionsOverview,useHomeSummary } from "@/components/HomeSummary";
import { RecentTransactions } from "@/components/LedgerTable";
import { DateRangeControl,recentPeriod } from "@/components/ReportFilters";
import { Money } from "@/components/FinancialActivity";
import { formatDate,formatToman } from "@/lib/format";
import type { Report } from "@/components/ReportsPage";

export default function AdminHome(){
  const {summary,error}=useHomeSummary("admin");const [range,setRange]=useState(recentPeriod);const [report,setReport]=useState<Report|null>(null);const [reportError,setReportError]=useState("");
  useEffect(()=>{let active=true;setReport(null);setReportError("");const q=new URLSearchParams({...range,limit:"1",partner_limit:"1",product_limit:"1"});api<Report>(`/admin/reports?${q}`).then(v=>active&&setReport(v)).catch(e=>active&&setReportError(e.message));return()=>{active=false;};},[range.start,range.end]);
  return <div className="space-y-4"><PageHead title="داشبورد مدیریت" description="نمای کلی کسب‌وکار و مسیرهای اقدام"/>
    <div className="pc-card space-y-3"><DateRangeControl value={range} onChange={setRange}/></div>
    {reportError?<Banner>{reportError}</Banner>:report?<section className="pc-wallet"><p className="pc-wallet-label">برداشت قطعی تومان بابت سفارش‌های دوره</p><strong><Money value={report.metrics.toman} format={formatToman}/></strong><p className="pc-wallet-caption">{formatDate(report.period.start)} تا {formatDate(report.period.end)} · تاریخ ثبت سفارش قطعی</p>{report.metrics.missing_details>0&&<p>جمع فقط بر اساس اطلاعات تاریخی موجود</p>}<div className="mt-4"><ActionLink href="/admin/reports" secondary>گزارش کامل</ActionLink></div></section>:<Skeleton label="در حال بارگیری خلاصهٔ مالی…"/>}
    {error?<Banner>{error}</Banner>:<><div className="grid grid-cols-2 lg:grid-cols-4 gap-3"><Metric icon="users" label="همکاران" value={summary?.partners} href="/admin/partners"/><Metric icon="layers" label="اشتراک‌ها" value={summary?.subscription_count} href="/admin/subscriptions"/><Metric icon="product" label="محصولات" value={summary?.products} href="/admin/products"/><Metric icon="panels" label="پنل‌ها" value={summary?.panels} href="/admin/panels"/></div>{summary&&<SubscriptionsOverview summary={summary} scope="admin"/>}</>}
    <section className="pc-card"><h2 className="pc-section-title">دسترسی سریع</h2><div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><ActionLink icon="plus" href="/admin/partners/new">همکار جدید</ActionLink><ActionLink icon="product" href="/admin/products/new" secondary>محصول جدید</ActionLink><ActionLink icon="panels" href="/admin/panels/new" secondary>پنل جدید</ActionLink><ActionLink icon="wallet" href="/admin/partners" secondary>انتخاب همکار برای تعدیل</ActionLink></div></section>
    {summary&&<RecentTransactions scope="admin" rows={summary.recent}/>}
  </div>;
}
