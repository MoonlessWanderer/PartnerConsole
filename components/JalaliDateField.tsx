"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Icon } from "@/components/Icons";
import { faDigits } from "@/lib/format";
import { MONTHS, WEEKDAYS, addJalaliDays, monthLength, padJalali, parseJalali, todayJalali, weekdayIndex } from "@/lib/jalali";

function handleEscape(event: KeyboardEvent, close: () => void) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  close();
}

export function useCalendarDisclosure<Key extends string>(id?: string) {
  const generatedId = useId();
  const calendarId = id ?? generatedId;
  const [open, setOpen] = useState<Key | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function close(restoreFocus = true) {
    setOpen(null);
    if (restoreFocus) trigger.current?.focus();
  }

  function triggerProps(key: Key) {
    return {
      "aria-controls": calendarId,
      "aria-expanded": open === key,
      onClick: (event: MouseEvent<HTMLButtonElement>) => {
        trigger.current = event.currentTarget;
        if (open === key) close();
        else setOpen(key);
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (open === key) handleEscape(event, close);
      },
    };
  }

  return { open, calendarId, triggerProps, close };
}

export function JalaliDateField({
  value,
  onChange,
  onEscape,
  minExclusive,
  maxExclusive,
}: {
  value: string;
  onChange: (value: string) => void;
  onEscape?: () => void;
  minExclusive?: string;
  maxExclusive?: string;
}) {
  const today = todayJalali();
  const selected = parseJalali(value);
  const opening = minExclusive ? parseJalali(addJalaliDays(minExclusive, 1)) : null;
  const initial = selected || opening || parseJalali(today)!;
  const [view, setView] = useState({ jy: initial.jy, jm: initial.jm });
  useEffect(() => {
    const parsed = parseJalali(value) || (minExclusive ? parseJalali(addJalaliDays(minExclusive, 1)) : null);
    if (parsed) setView({ jy: parsed.jy, jm: parsed.jm });
  }, [value, minExclusive]);
  const cells = useMemo(() => {
    const length = monthLength(view.jy, view.jm);
    const lead = weekdayIndex({ jy: view.jy, jm: view.jm, jd: 1 });
    const items: Array<{ day: number } | null> = Array.from({ length: lead }, () => null);
    for (let day = 1; day <= length; day += 1) items.push({ day });
    return items;
  }, [view]);

  function shift(delta: number) {
    let jm = view.jm + delta;
    let jy = view.jy;
    if (jm < 1) {
      jm = 12;
      jy -= 1;
    }
    if (jm > 12) {
      jm = 1;
      jy += 1;
    }
    if (jy >= 1 && jy <= 3177) setView({ jy, jm });
  }

  const yearNow = parseJalali(today)!.jy;
  const lowYear = Math.max(1, Math.min(yearNow - 100, view.jy, parseJalali(minExclusive || "")?.jy || yearNow));
  const highYear = Math.min(3177, Math.max(yearNow + 100, view.jy, parseJalali(maxExclusive || "")?.jy || yearNow));
  const allowed = (date: string) => !(minExclusive && date <= minExclusive) && !(maxExclusive && date >= maxExclusive);
  return (
    <div className="pc-calendar" onKeyDown={onEscape ? event => handleEscape(event, onEscape) : undefined}>
      <div className="pc-calendar-nav" dir="ltr">
        <button type="button" className="pc-tool" onClick={() => shift(-1)} aria-label="ماه قبل" disabled={view.jy === 1 && view.jm === 1}><Icon name="left" /></button>
        <div className="pc-calendar-choices" dir="rtl">
          <select aria-label="ماه" className="pc-input" value={view.jm} onChange={e => setView({ ...view, jm: Number(e.target.value) })}>{MONTHS.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}</select>
          <select aria-label="سال" className="pc-input" value={view.jy} onChange={e => setView({ ...view, jy: Number(e.target.value) })}>{Array.from({ length: highYear - lowYear + 1 }, (_, index) => lowYear + index).map(year => <option value={year} key={year}>{faDigits(year)}</option>)}</select>
        </div>
        <button type="button" className="pc-tool" onClick={() => shift(1)} aria-label="ماه بعد" disabled={view.jy === 3177 && view.jm === 12}><Icon name="right" /></button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center pc-quiet">
        {WEEKDAYS.map((day) => (
          <div key={day} className="py-1">{day}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((cell, index) => {
          if (!cell) return <div key={`e-${index}`} />;
          const iso = padJalali({ jy: view.jy, jm: view.jm, jd: cell.day });
          const disabled = !allowed(iso);
          const active = iso === value;
          return (
            <button
              key={iso}
              type="button"
              disabled={disabled}
              onClick={() => onChange(iso)}
              aria-label={faDigits(iso)} aria-pressed={active} aria-current={iso === today ? "date" : undefined}
              className="pc-calendar-day"
            >
              {faDigits(cell.day)}
            </button>
          );
        })}
      </div>
      <div className="pc-calendar-actions"><button type="button" className="pc-button pc-button-outline" disabled={!allowed(today)} onClick={() => onChange(today)}>امروز</button><button type="button" className="pc-button pc-button-outline" disabled={!allowed(addJalaliDays(today, 7))} onClick={() => onChange(addJalaliDays(today, 7))}>هفت روز بعد</button></div>
    </div>
  );
}

export function JalaliDateRange({ start, end, onChange }: { start: string; end: string; onChange: (start: string, end: string) => void }) {
  const today = todayJalali();
  return <section className="space-y-3" aria-label="بازهٔ تاریخ">
    <div className="pc-calendar-actions">
      <button className="pc-button pc-button-soft" type="button" onClick={() => onChange(today, today)}>امروز</button>
      <button className="pc-button pc-button-soft" type="button" onClick={() => onChange(addJalaliDays(today, -6), today)}>هفت روز گذشته</button>
      <button className="pc-button pc-button-soft" type="button" onClick={() => onChange(today.slice(0, 8) + "01", today)}>این ماه</button>
      <button className="pc-button pc-button-outline" type="button" onClick={() => onChange("", "")}>پاک کردن بازه</button>
    </div>
    <div className="pc-form-pair"><div><p className="pc-field-label">از تاریخ</p><JalaliDateField value={start} maxExclusive={end ? addJalaliDays(end, 1) : undefined} onChange={value => onChange(value, end)} /></div><div><p className="pc-field-label">تا تاریخ</p><JalaliDateField value={end} minExclusive={start ? addJalaliDays(start, -1) : undefined} onChange={value => onChange(start, value)} /></div></div>
  </section>;
}
