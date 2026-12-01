"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatInt } from "@/lib/format";
import { Button, Field, inputClass } from "@/components/ui";
import { SelectOption, type NamedOption } from "@/components/ReportFilters";

const LIMIT = 20;
type ChoicePage = {items: NamedOption[]; total: number; selected: NamedOption | null};

export function FinanceOption({scope, kind, label, selected, onChange}: {
  scope: "admin" | "partner"; kind: "partner" | "product"; label: string; selected: string; onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [response, setResponse] = useState<{request: string; page?: ChoicePage; error?: string}>();
  const args = new URLSearchParams({kind, q: query, limit: String(LIMIT), offset: String(offset)});
  if (/^[1-9]\d*$/.test(selected) && Number(selected) <= 2147483647) args.set("selected_id", selected);
  const request = `/${scope}/finance/options?${args}`;
  const current = response?.request === request ? response : undefined;

  useEffect(() => {
    let alive = true;
    api<ChoicePage>(request).then(page => { if (alive) setResponse({request, page}); })
      .catch(error => { if (alive) setResponse({request, error: error.message}); });
    return () => { alive = false; };
  }, [request]);

  const options = current?.page?.items ?? [];
  const chosen = current?.page?.selected;
  const display = selected && !options.some(item => String(item.id) === selected)
    ? [chosen ?? {id:Number(selected), name:formatInt(selected)}, ...options]
    : options;

  return <div className="min-w-0 space-y-2">
    <SelectOption label={label} selected={selected} onChange={onChange} options={display}/>
    <Button tone="ghost" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      جست‌وجوی گزینه‌های {label}
    </Button>
    {open && <div className="space-y-2">
      <Field label={`عبارت جست‌وجوی ${label}`}><input className={inputClass} maxLength={120} value={draft}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); setQuery(draft.trim()); setOffset(0); }
        }}/></Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button tone="ghost" type="button" onClick={() => {setQuery(draft.trim()); setOffset(0);}}>جست‌وجو</Button>
        <Button tone="ghost" type="button" disabled={!current?.page || offset === 0} onClick={() => setOffset(value => value - LIMIT)}>قبلی</Button>
        <Button tone="ghost" type="button" disabled={!current?.page || offset + LIMIT >= current.page.total} onClick={() => setOffset(value => value + LIMIT)}>بعدی</Button>
      </div>
      <p className="pc-quiet" role="status">{current?.page ? `${formatInt(current.page.total)} گزینه` : !current?.error && "در حال دریافت گزینه‌ها…"}</p>
    </div>}
    {current?.error && <p className="pc-quiet" role="alert">{current.error}</p>}
  </div>;
}
