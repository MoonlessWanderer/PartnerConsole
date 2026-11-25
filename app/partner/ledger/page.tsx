"use client";
import LedgerPage from "@/components/LedgerTable";
import { PageHead, Wallet } from "@/components/Design";
import { CreditSummary, useHomeSummary } from "@/components/HomeSummary";
import { Skeleton, Banner } from "@/components/ui";
export default function PartnerLedger(){
  const {summary,error}=useHomeSummary("partner");
  return <div className="space-y-4"><PageHead title="کیف پول و دفترکل" description="دارایی‌های قابل مصرف و سوابق واقعی تراکنش‌ها؛ تومان، حجم و روز جداگانه."/>
    {error?<Banner>{error}</Banner>:!summary?<Skeleton label="در حال بارگیری دارایی‌ها…"/>:<>{summary.balance_toman!==undefined&&<Wallet amount={summary.balance_toman} fingerprint={summary.wallet_fingerprint} accountKey={summary.account_key}/>}<CreditSummary summary={summary}/></>}
    <LedgerPage scope="partner" embedded/>
  </div>;
}
