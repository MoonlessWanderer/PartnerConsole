import { FinancialValue } from "@/components/Preferences";
import { formatDays, formatToman } from "@/lib/format";
import styles from "./SubscriptionPurchase.module.css";

const volume = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 6 });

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
          <dt><FinancialValue>{volume.format(Number(gb))} گیگ</FinancialValue> × <FinancialValue>{formatToman(gbRate)}</FinancialValue></dt>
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
