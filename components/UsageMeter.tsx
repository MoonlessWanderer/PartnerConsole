const trafficNumber = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 6 });
const trafficPercent = new Intl.NumberFormat("fa-IR", { style: "percent", maximumFractionDigits: 1 });
const levelLabel = { normal: "عادی", warn: "هشدار", danger: "بحرانی" } as const;

function trafficGb(value: string | null | undefined) {
  // The API delivers fixed-point decimal strings with at most six fractional digits.
  const match = value?.trim().match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!match) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  return { amount, millionths: BigInt(match[1] + (match[2] ?? "").padEnd(6, "0")) };
}

export function nonnegativeGb(value: string | null | undefined) {
  return trafficGb(value)?.amount ?? null;
}

export function UsageMeter({ usedGb, capGb }: { usedGb?: string | null; capGb: string | null }) {
  const used = trafficGb(usedGb);
  const reportedCap = trafficGb(capGb);
  const cap = reportedCap && reportedCap.amount > 0 ? reportedCap : null;
  const capLabel = cap ? `${trafficNumber.format(cap.amount)} گیگ` : "نامشخص";
  const label = used ? `${trafficNumber.format(used.amount)} گیگ${cap ? ` از ${capLabel}` : ""} مصرف شده` : "مقدار مصرف در دسترس نیست.";

  if (!used || !cap) {
    return <div className="pc-usage-meter"><p className="pc-usage-caption">{label} سقف حجم: {capLabel}</p></div>;
  }

  // Compare the API quantities as integers so decimal threshold values don't round across a boundary.
  const usedTimes100 = used.millionths * BigInt(100);
  const level = usedTimes100 >= cap.millionths * BigInt(95) ? "danger"
    : usedTimes100 >= cap.millionths * BigInt(80) ? "warn" : "normal";
  const share = used.amount / cap.amount;
  const percent = trafficPercent.format(share);
  const filledPercent = Math.min(share, 1) * 100;
  const usage = used.millionths > cap.millionths ? `${label}، بیشتر از سقف` : label;

  return <div className="pc-usage-meter" data-level={level}>
    <div className="pc-usage-caption"><span>{usage}</span><bdi aria-hidden="true">{percent} · {levelLabel[level]}</bdi></div>
    <div className="pc-progress" role="progressbar" aria-label="سهم حجم مصرف‌شده" aria-valuemin={0}
      aria-valuemax={100} aria-valuenow={filledPercent} aria-valuetext={`${percent}، ${levelLabel[level]}، ${usage}`}>
      <span className="pc-progress-fill" style={{ width: `${filledPercent}%` }} />
    </div>
  </div>;
}
