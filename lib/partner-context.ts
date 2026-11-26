const listKeys = ["q", "status", "page"] as const;
type SearchParams = Pick<URLSearchParams, "get">;

export function partnerContext(params: SearchParams) {
  const context = new URLSearchParams();
  for (const key of listKeys) {
    const value = params.get(key);
    if (value) context.set(key, value);
  }
  return context;
}

export function partnerSubscriptionContext(context: SearchParams, partnerId: number, query: string, page: number) {
  const params = new URLSearchParams({from_partner: String(partnerId)});
  for (const key of listKeys) {
    const value = context.get(key);
    if (value) params.set(`partner_${key}`, value);
  }
  if (query) params.set("sub_q", query);
  if (page > 1) params.set("sub_page", String(page));
  return params;
}

export function partnerSubscriptionReturn(params: SearchParams) {
  const partnerId = params.get("from_partner");
  if (!partnerId || !/^\d+$/.test(partnerId)) return null;
  const context = new URLSearchParams({tab: "subscriptions"});
  for (const key of listKeys) {
    const value = params.get(`partner_${key}`);
    if (value) context.set(key, value);
  }
  for (const key of ["sub_q", "sub_page"]) {
    const value = params.get(key);
    if (value) context.set(key, value);
  }
  return `/admin/partners/${partnerId}?${context}`;
}
