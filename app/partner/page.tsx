"use client";

import { PageHead,Wallet,ActionLink } from "@/components/Design";
import { Skeleton, Banner } from "@/components/ui";
import { CreditSummary,Metric,SubscriptionsOverview,useHomeSummary } from "@/components/HomeSummary";
import { RecentTransactions } from "@/components/LedgerTable";

export default function PartnerHome(){
  const {summary,error}=useHomeSummary("partner");
  return <div className="space-y-4"><PageHead title={summary?<>سلام، <bdi>{summary.display_name||summary.username}</bdi></>:"داشبورد همکار"} description="نمای کلی حساب و کارهای جاری"/>
    {error?<Banner>{error}</Banner>:!summary?<Skeleton label="در حال بارگیری اطلاعات حساب…"/>:<>
      {summary.sales_suspended&&<Banner>فروش برای حساب شما معلق است؛ مدیریت اشتراک‌های قبلی طبق مجوزها امکان‌پذیر است.</Banner>}
      {summary.balance_toman!==undefined&&<Wallet amount={summary.balance_toman} fingerprint={summary.wallet_fingerprint} accountKey={summary.account_key}/>}
      <div className="grid grid-cols-2 gap-3"><Metric icon="layers" label="اشتراک‌ها" value={summary.subscription_count} href="/partner/subscriptions"/><Metric icon="clock" label="نزدیک انقضا" value={summary.near_expiry_count} href="/partner/subscriptions?status=near_expiry"/></div>
      {!summary.sales_suspended&&summary.buyable_product_count===0&&<Banner>در حال حاضر محصول مجازی برای ساخت اشتراک جدید ندارید؛ برای دسترسی با مدیر تماس بگیرید.</Banner>}
      {!summary.sales_suspended&&summary.buyable_product_count!==0?<ActionLink href="/partner/subscriptions/new" icon="plus">اشتراک جدید</ActionLink>:<button className="pc-button pc-button-primary" disabled>اشتراک جدید</button>}
      <ActionLink href="/partner/subscriptions" icon="layers" secondary>مدیریت اشتراک‌ها</ActionLink>
      <SubscriptionsOverview summary={summary} scope="partner"/><CreditSummary summary={summary}/><RecentTransactions scope="partner" rows={summary.recent}/>
    </>}
  </div>;
}
