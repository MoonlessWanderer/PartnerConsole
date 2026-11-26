"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type RefObject } from "react";
import { SubscriptionFilters, subscriptionQuery } from "@/components/SubscriptionFilters";
import { ConnectionTime, pollVisiblePresence, SubscriptionConnection, UnavailableOnlineFilter,
  usePresenceExpired } from "@/components/SubscriptionPresence";
import { Badge, Banner, Skeleton } from "@/components/ui";
import { Icon, IconTile } from "@/components/Icons";
import { api } from "@/lib/api";
import { STATUS_LABEL, formatDate, formatDays, formatGb, formatInt } from "@/lib/format";
import type { SubscriptionPage, SubscriptionRow } from "@/lib/types";
import styles from "./subscriptions.module.css";

const subscriptionsPath = "/partner/subscriptions";
const pageSize = 50;
const searchDelay = 300;

type Result = { data: SubscriptionPage } | { error: string };

function readOffset(value: string | null) {
  if (!value || !/^\d+$/.test(value)) return 0;
  const offset = Number(value);
  return Number.isSafeInteger(offset) ? offset : 0;
}

function Username({row}: {row:SubscriptionRow}) {
  return <bdi className={styles.username} dir="ltr">{row.username}</bdi>;
}

function Status({row}: {row:SubscriptionRow}) {
  return <Badge tone={row.status==="active"?"ok":row.status==="expired"?"slate":"bad"}>{STATUS_LABEL[row.status]??row.status}</Badge>;
}

function SubscriptionSearch({
  search,
  pendingSearch,
}: {
  search: string;
  pendingSearch: RefObject<number | undefined>;
}) {
  const [draft, setDraft] = useState(search);
  const appliedSearch = useRef(search);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function syncFromHistory() {
      window.clearTimeout(pendingSearch.current);
      if (window.location.pathname !== subscriptionsPath) return;
      const restoredSearch = new URLSearchParams(window.location.search).get("q") ?? "";
      appliedSearch.current = restoredSearch;
      setDraft(restoredSearch);
    }

    if (appliedSearch.current !== search) syncFromHistory();
    window.addEventListener("popstate", syncFromHistory);
    window.addEventListener("pageshow", syncFromHistory);
    return () => {
      window.removeEventListener("popstate", syncFromHistory);
      window.removeEventListener("pageshow", syncFromHistory);
    };
  }, [search, pendingSearch]);

  function replaceSearch(url: URL, value: string) {
    const nextSearch = value.trim() ? value : "";
    if (url.pathname !== subscriptionsPath || url.searchParams.get("q") === (nextSearch || null)) return;

    if (nextSearch) {
      url.searchParams.set("q", nextSearch);
    } else {
      url.searchParams.delete("q");
    }
    url.searchParams.delete("offset");
    appliedSearch.current = nextSearch;
    window.history.replaceState(null, "", url);
  }

  function updateDraft(value: string) {
    setDraft(value);
    window.clearTimeout(pendingSearch.current);

    const url = new URL(window.location.href);
    if (!value) {
      replaceSearch(url, "");
      return;
    }

    const currentSearch = url.searchParams.get("q");
    pendingSearch.current = window.setTimeout(() => {
      const currentUrl = new URL(window.location.href);
      if (currentUrl.searchParams.get("q") === currentSearch) {
        replaceSearch(currentUrl, value);
      }
    }, searchDelay);
  }

  function clearSearch() {
    updateDraft("");
    input.current?.focus();
  }

  return (
    <form className={styles.searchForm} role="search" onSubmit={(event) => event.preventDefault()}>
      <div className={styles.searchControl}>
        <input
          ref={input}
          id="partner-subscriptions-search"
          name="q"
          type="search"
          dir="ltr"
          aria-label="جست‌وجوی نام کاربری"
          placeholder="جست‌وجو بر اساس نام کاربری..."
          value={draft}
          onChange={(event) => updateDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              clearSearch();
            }
          }}
        />
        <button
          className={styles.searchAction}
          type="button"
          aria-label={draft ? "پاک‌کردن جست‌وجو" : "جست‌وجوی نام کاربری"}
          onClick={clearSearch}
        >
          {draft ? (
            <span className={styles.clearIcon} aria-hidden="true">×</span>
          ) : (
            <span className={styles.searchIcon} aria-hidden="true" />
          )}
        </button>
      </div>
    </form>
  );
}

function SubscriptionResults({
  query,
  offset,
  detailQuery,
  listQuery,
  onPageChange,
  onNavigate,
}: {
  query: string;
  offset: number;
  detailQuery: string;
  listQuery: string;
  onPageChange: (offset: number) => void;
  onNavigate: () => void;
}) {
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    let initial = true;
    const params = new URLSearchParams(listQuery);
    params.set("limit", String(pageSize));
    params.set("offset",String(offset));

    function publish(result: Result) {
      if (window.location.pathname !== subscriptionsPath) return;
      const current = new URLSearchParams(window.location.search);
      if (subscriptionQuery(current).toString() === listQuery) {
        setResult(result);
      }
    }

    return pollVisiblePresence(async (current) => {
      const data = await api<SubscriptionPage>(`${subscriptionsPath}?${params}`);
      if (current()) {
        publish({ data });
        initial = false;
      }
      return data.presence != null && data.presence.status !== "unsupported";
    }, {immediate: true, onError: (error) => {
      if (initial) publish({ error: error instanceof Error ? error.message : "دریافت اشتراک‌ها ممکن نشد." });
    }});
  }, [query, offset, listQuery]);

  const data = result && "data" in result ? result.data : undefined;
  const expired = usePresenceExpired(data?.presence);
  if (result && "error" in result) {
    return <div className={styles.error}><Banner>{result.error}</Banner></div>;
  }

  const onlineFilter = new URLSearchParams(listQuery).get("presence") === "online";
  if (data && onlineFilter && (data.total == null || expired)) {
    return <div className="p-3"><UnavailableOnlineFilter path={subscriptionsPath} query={listQuery}
      presence={data.presence} expired={expired}/></div>;
  }
  const total = data?.total ?? 0;
  const hasPrevious = offset > 0;
  const hasNext = total > offset + pageSize;

  return (
    <>
      <p className={styles.count} id="partner-subscription-count" role="status">
        {data ? `${formatInt(total)} اشتراک${onlineFilter ? (data.presence?.coverage === "partial" ? " آنلاین در پوشش نود" : " آنلاین") : ""}`
          : "در حال بارگذاری اشتراک‌ها…"}
      </p>
      {onlineFilter && <ConnectionTime presence={data?.presence}/>}
      {!data&&<Skeleton label="در حال بارگذاری اشتراک‌ها…"/>}
      {data && (
        <>
          {data.items.length ? (
            <>
              <table className={styles.table} aria-labelledby="partner-subscriptions-title">
                <thead>
                  <tr>
                    <th scope="col">نام کاربری</th><th scope="col">محصول</th>
                    <th scope="col">مصرف / سقف حجم</th>
                    <th scope="col">تاریخ انقضا</th>
                    <th scope="col">روز باقی‌مانده</th>
                    <th scope="col">وضعیت</th><th scope="col">جزئیات</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={row.id}>
                      <th scope="row"><Username row={row} /></th>
                      <td>{row.product_name ?? "—"}</td>
                      <td>{row.used_gb==null?"نامشخص":formatGb(row.used_gb)} / {formatGb(row.traffic_cap_gb)}</td>
                      <td><bdi dir="ltr">{formatDate(row.expired_jalali)}</bdi></td>
                      <td>{formatDays(row.days_left)}</td>
                      <td><Status row={row}/><SubscriptionConnection presence={row.presence}
                        expired={expired && Boolean(row.presence?.valid_until)}/></td>
                      <td>
                        <Link
                          className={styles.manageLink}
                          href={`${subscriptionsPath}/${row.id}${detailQuery}`}
                          aria-label={`مدیریت ${row.username}`}
                          onNavigate={onNavigate}
                          prefetch={false}
                        >
                          جزئیات
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <ul className={styles.mobileList} role="list">
                {data.items.map((row) => (
                  <li key={row.id}>
                    <Link
                      className={styles.rowLink}
                      href={`${subscriptionsPath}/${row.id}${detailQuery}`}
                      onNavigate={onNavigate}
                      prefetch={false}
                    >
                      <IconTile name="layers"/>
                      <span className={styles.rowIdentity}>
                        <Username row={row} />
                        <span className={styles.rowProduct}>{row.product_name ?? "—"} · {formatDays(row.days_left)} مانده</span>
                      </span>
                      <span className={styles.rowMeta}><Status row={row}/></span>
                      <Icon name="left" className={styles.rowChevron}/>
                      <span className={styles.rowFacts}>
                        <span>مصرف {row.used_gb == null ? "نامشخص" : formatGb(row.used_gb)}</span>
                        <span>سقف حجم {formatGb(row.traffic_cap_gb)}</span>
                        <span>انقضا <bdi dir="ltr">{formatDate(row.expired_jalali)}</bdi></span>
                        <SubscriptionConnection presence={row.presence} expired={expired && Boolean(row.presence?.valid_until)}/>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className={styles.empty}>
              {total > 0 ? "در این صفحه اشتراکی نیست." :
                onlineFilter ? "در این محدوده اشتراک آنلاینی نیست." :
                query ? "اشتراکی با این نام کاربری پیدا نشد" : "اشتراکی ندارید."}
            </p>
          )}
          {(hasPrevious || hasNext) && (
            <nav className={styles.pagination} aria-label="صفحه‌بندی اشتراک‌ها">
              <button
                type="button"
                disabled={!hasPrevious}
                onClick={() => {
                  const lastPageOffset = Math.max(0, Math.floor((total - 1) / pageSize) * pageSize);
                  onPageChange(Math.min(Math.max(0, offset - pageSize), lastPageOffset));
                }}
              >
                صفحه قبل
              </button>
              <button type="button" disabled={!hasNext} onClick={() => onPageChange(offset + pageSize)}>
                صفحه بعد
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}

function SubscriptionList() {
  const params = useSearchParams();
  const pendingSearch = useRef<number | undefined>(undefined);
  const results = useRef<HTMLElement>(null);
  const search = params.get("q") ?? "";
  const query = search.trim();
  const offset = readOffset(params.get("offset"));

  const listParams = subscriptionQuery(new URLSearchParams(params.toString()));
  const listQuery = listParams.toString();
  const detailQuery = listQuery ? `?${new URLSearchParams({ listQuery })}` : "";

  useEffect(() => {
    function cancelSearch() {
      window.clearTimeout(pendingSearch.current);
    }
    window.addEventListener("pagehide", cancelSearch);
    return () => {
      window.removeEventListener("pagehide", cancelSearch);
      cancelSearch();
    };
  }, []);

  function cancelPendingSearch() {
    window.clearTimeout(pendingSearch.current);
  }

  function changePage(nextOffset: number) {
    const url = new URL(window.location.href);
    if (url.pathname !== subscriptionsPath) return;
    if (nextOffset) {
      url.searchParams.set("offset", String(nextOffset));
    } else {
      url.searchParams.delete("offset");
    }
    window.history.replaceState(null, "", url);
    results.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <header className={styles.listHeader}>
        <div className={styles.headerGrid}>
          <div><h1 id="partner-subscriptions-title">اشتراک‌ها</h1><p className="pc-quiet">مشاهده و مدیریت اشتراک‌ها</p></div>
          <Link
            className={styles.createAction}
            href={`${subscriptionsPath}/new`}
            onNavigate={cancelPendingSearch}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M8 3v10M3 8h10" />
            </svg>
            ساخت اشتراک
          </Link>
        </div>
      </header>

      <section ref={results} className={styles.panel} aria-labelledby="partner-subscriptions-title" tabIndex={-1}>
        <div className={styles.toolbar}><SubscriptionSearch search={search} pendingSearch={pendingSearch} /></div>
        <div className="p-3"><SubscriptionFilters role="partner" query={listQuery} onChange={next=>{
          cancelPendingSearch();const url=new URL(window.location.href);url.search=next.toString();window.history.replaceState(null,"",url);
        }}/></div>
        <SubscriptionResults
          key={listQuery}
          query={query}
          offset={offset}
          detailQuery={detailQuery}
          listQuery={listQuery}
          onPageChange={changePage}
          onNavigate={cancelPendingSearch}
        />
      </section>
    </>
  );
}

export default function PartnerSubscriptions() {
  return (
    <Suspense fallback={<p className={styles.count} role="status">در حال بارگذاری اشتراک‌ها…</p>}>
      <SubscriptionList />
    </Suspense>
  );
}
