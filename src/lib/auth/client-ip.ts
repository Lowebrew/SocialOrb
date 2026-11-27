// Client IP for the per-IP limit. X-Forwarded-For can be set by anyone, so only
// the entries appended by proxies we run are trusted: with TRUSTED_PROXY_HOPS=N
// (default 1 — the reverse proxy/tunnel the deploy guide puts in front), the
// client is the Nth entry from the right; anything further left is client-supplied
// and ignored. With 0 (app exposed directly) the header can't be told apart from
// a forged one, so no IP is used and only the per-email limit applies.
export function trustedProxyHops(): number {
  const raw = process.env.TRUSTED_PROXY_HOPS;
  if (raw === undefined || raw.trim() === "") return 1;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : 1;
}

export function clientIp(headers: Headers, hops = trustedProxyHops()): string {
  if (hops === 0) return "";
  const chain = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Fewer entries than proxies means the request skipped a proxy: use the leftmost,
  // which no client could have pushed further right.
  const ip = chain.length >= hops ? chain[chain.length - hops] : chain[0];
  return (ip ?? "").slice(0, 64);
}
