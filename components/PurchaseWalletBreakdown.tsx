import { FinancialValue } from "@/components/Preferences";
import { formatDays, formatGb, formatToman } from "@/lib/format";
import styles from "./SubscriptionPurchase.module.css";

export function PurchaseWalletBreakdown({
  gb, days, gbRate, dayRate, gbCost, dayCost,
}: {
  gb: string | number;
  days: number;
  gbRate: number;
  dayRate: number;
  gbCost: number;
  dayCost: number;
}) {
  return (
    <>
      <h3>از کیف پول</h3>
      <dl className={styles.wallet} aria-label="تفکیک پرداخت از کیف پول">
        <div>
          <dt><FinancialValue>{formatGb(gb)}</FinancialValue> × <FinancialValue>{formatToman(gbRate)}</FinancialValue></dt>
          <dd><FinancialValue>{formatToman(gbCost)}</FinancialValue></dd>
        </div>
        <div>
          <dt><FinancialValue>{formatDays(days)}</FinancialValue> × <FinancialValue>{formatToman(dayRate)}</FinancialValue></dt>
          <dd><FinancialValue>{formatToman(dayCost)}</FinancialValue></dd>
        </div>
      </dl>
    </>
  );
}
