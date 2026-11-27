import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { clientIp, trustedProxyHops } from "./client-ip";

const h = (xff?: string) => new Headers(xff === undefined ? {} : { "x-forwarded-for": xff });
const saved = process.env.TRUSTED_PROXY_HOPS;
afterEach(() => {
  if (saved === undefined) delete process.env.TRUSTED_PROXY_HOPS;
  else process.env.TRUSTED_PROXY_HOPS = saved;
});

test("one trusted proxy: the client is the entry the proxy appended", () => {
  assert.equal(clientIp(h("203.0.113.9"), 1), "203.0.113.9");
  // A forged header is pushed left by the proxy's append and ignored.
  assert.equal(clientIp(h("1.2.3.4, 203.0.113.9"), 1), "203.0.113.9");
  assert.equal(clientIp(h("9.9.9.9, 8.8.8.8 ,203.0.113.9"), 1), "203.0.113.9");
});

test("two trusted proxies skip the inner proxy's entry", () => {
  assert.equal(clientIp(h("1.2.3.4, 203.0.113.9, 10.0.0.2"), 2), "203.0.113.9");
  assert.equal(clientIp(h("203.0.113.9"), 2), "203.0.113.9");
});

test("no proxy: the header is untrusted and no IP is used", () => {
  assert.equal(clientIp(h("203.0.113.9"), 0), "");
  assert.equal(clientIp(h(), 1), "");
});

test("TRUSTED_PROXY_HOPS defaults to 1 and rejects nonsense", () => {
  delete process.env.TRUSTED_PROXY_HOPS;
  assert.equal(trustedProxyHops(), 1);
  process.env.TRUSTED_PROXY_HOPS = "0";
  assert.equal(trustedProxyHops(), 0);
  process.env.TRUSTED_PROXY_HOPS = "2";
  assert.equal(trustedProxyHops(), 2);
  process.env.TRUSTED_PROXY_HOPS = "lots";
  assert.equal(trustedProxyHops(), 1);
});
