"use client";

import { cloneElement, isValidElement, ReactElement, ReactNode, useEffect, useId, useRef, type ComponentPropsWithoutRef } from "react";

export function Button({
  children,
  label,
  onClick,
  type = "button",
  tone = "primary",
  disabled,
  className = "",
}: {
  children: ReactNode;
  label?: string;
  onClick?: () => void;
  type?: "button" | "submit";
  tone?: "primary" | "ghost" | "danger" | "soft";
  disabled?: boolean;
  className?: string;
}) {
  const tones = {
    primary: "pc-button-primary",
    ghost: "pc-button-outline",
    danger: "pc-button-danger",
    soft: "pc-button-soft",
  };
  return (
    <button
      type={type}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`pc-button ${tones[tone]} ${className}`}
    >
      {children}
    </button>
  );
}


// The browser's number control may erase Persian/Arabic digits before React sees
// them. Keep the full text and normalize only numeral glyphs and the decimal mark.
export function normalizeNumericInput(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) - (digit.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)))
    .replace(/٫/g, ".").replace(/−/g, "-");
}

type NumericRules = { min?: number | string; max?: number | string; step?: number | string; required?: boolean };
function decimalParts(value: string) {
  if (value.length > 128 || !/^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(value)) return null;
  const [whole, fraction = ""] = value.replace(/^[+-]/, "").split(".");
  return { negative: value.startsWith("-"), whole: whole || "0", fraction };
}
function scaledDecimal(value: NonNullable<ReturnType<typeof decimalParts>>, scale: number) {
  return BigInt((value.negative ? "-" : "") + value.whole + value.fraction.padEnd(scale, "0"));
}
export function numericInputError(raw: string, { min, max, step, required }: NumericRules = {}): string {
  const text = normalizeNumericInput(raw);
  if (text === "") return required ? "این مقدار ضروری است." : "";
  const actual = decimalParts(text);
  if (!actual) return "عدد معتبر بدون جداکنندهٔ هزارگان وارد کنید.";
  const lower = min === undefined ? null : decimalParts(String(min));
  const upper = max === undefined ? null : decimalParts(String(max));
  const increment = step === "any" ? null : decimalParts(String(step ?? 1));
  const base = lower ?? decimalParts("0")!;
  const scale = Math.max(actual.fraction.length, lower?.fraction.length ?? 0, upper?.fraction.length ?? 0, increment?.fraction.length ?? 0);
  const value = scaledDecimal(actual, scale);
  if (lower && value < scaledDecimal(lower, scale)) return "عدد از حداقل مجاز کمتر است.";
  if (upper && value > scaledDecimal(upper, scale)) return "عدد از حداکثر مجاز بیشتر است.";
  if (increment) {
    const width = scaledDecimal(increment, scale);
    if (width > BigInt(0) && (value - scaledDecimal(base, scale)) % width !== BigInt(0)) return "دقت عدد با مقدار مجاز سازگار نیست.";
  }
  return "";
}

export function NumericInput({ min, max, step, required, value, defaultValue, onChange, inputMode, ...rest }: Omit<ComponentPropsWithoutRef<"input">, "type">) {
  const ref = useRef<HTMLInputElement>(null);
  const rules = { min, max, step, required };
  useEffect(() => {
    if (ref.current) ref.current.setCustomValidity(numericInputError(ref.current.value, rules));
  }, [value, min, max, step, required]);
  return <input {...rest} type="text" ref={ref} dir={rest.dir ?? "ltr"} autoComplete={rest.autoComplete ?? "off"}
    inputMode={inputMode ?? (step === "1" || step === 1 ? "numeric" : "decimal")} required={required}
    value={typeof value === "string" ? normalizeNumericInput(value) : value}
    defaultValue={typeof defaultValue === "string" ? normalizeNumericInput(defaultValue) : defaultValue}
    onChange={event => {
      event.currentTarget.value = normalizeNumericInput(event.currentTarget.value);
      event.currentTarget.setCustomValidity(numericInputError(event.currentTarget.value, rules));
      onChange?.(event);
    }}/>
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const labelId = useId();
  const control = isValidElement(children) && (children.type === NumericInput || ["input", "select", "textarea"].includes(String(children.type)))
    ? children as ReactElement<{ id?: string }> : null;
  const controlId = control ? control.props.id || labelId : undefined;
  return (
    <div className="pc-field" role={control ? undefined : "group"}
      aria-labelledby={control ? undefined : labelId}>
      {control
        ? <label htmlFor={controlId} className="block pc-field-label">{label}</label>
        : <div id={labelId} className="pc-field-label">{label}</div>}
      {control ? cloneElement(control, { id: controlId }) : children}
    </div>
  );
}

export const inputClass =
  "pc-input";

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`pc-card ${className}`}>{children}</section>;
}

export function Banner({ children, tone = "error" }: { children: ReactNode; tone?: "error" | "warn" | "ok" }) {
  const tones = {
    error: "pc-tone-bad",
    warn: "pc-tone-warn",
    ok: "pc-tone-ok",
  };
  return <div role={tone === "error" ? "alert" : "status"}
    className={`pc-banner ${tones[tone]}`}>{children}</div>;
}

export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="pc-table">{children}</div>;
}

export function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "ok" | "warn" | "bad" }) {
  const tones = {
    slate: "pc-tone-slate",
    ok: "pc-tone-ok",
    warn: "pc-tone-warn",
    bad: "pc-tone-bad",
  };
  return <span className={`pc-badge ${tones[tone]}`}>{children}</span>;
}


export function Skeleton({ label = "در حال بارگیری…", lines = 4 }: { label?: string; lines?: number }) {
  return <section className="pc-card pc-skeleton" role="status" aria-busy="true" aria-label={label}>
    <span className="sr-only">{label}</span>
    {Array.from({ length: lines }, (_, index) => <div aria-hidden="true" className="pc-skeleton-line" key={index} style={{ width: index === 0 ? "38%" : ["86%", "74%", "95%"][index % 3] }} />)}
  </section>;
}
export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <section className="pc-card pc-empty" role="status">
    <svg width="86" height="72" viewBox="0 0 86 72" fill="none" aria-hidden="true"><rect x="19" y="10" width="49" height="53" rx="11" fill="var(--pc-icon-tint)" stroke="var(--pc-control-border)"/><path d="M31 26h25M31 35h18M31 44h25" stroke="var(--pc-brand)" strokeWidth="2" strokeLinecap="round" opacity=".65"/><circle cx="64" cy="55" r="12" fill="var(--pc-surface)" stroke="var(--pc-brand)"/><path d="M60 55h8" stroke="var(--pc-brand)" strokeWidth="2" strokeLinecap="round"/><path d="M7 22v9m-4-4h9m66 5v8m-4-4h8" stroke="var(--pc-brand)" strokeLinecap="round" opacity=".4"/></svg>
    <h3>{title}</h3>{description && <p className="pc-quiet">{description}</p>}{action}
  </section>;
}
