// Signed, expiring image links. Uploaded images are private: the app's own pages
// load them with the viewer's session, and a network that has to fetch an image
// itself (Instagram) gets a link signed with a key derived from SESSION_SECRET that
// stops working after MEDIA_LINK_TTL_S. Not "server-only": the worker signs links
// through the adapters.

import { createHmac, timingSafeEqual } from "node:crypto";

export const MEDIA_LINK_TTL_S = 24 * 60 * 60; // networks may fetch asynchronously; a day is ample

function mediaKey(): Buffer {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET is not set.");
  // Domain-separated so a media signature can never double as anything else.
  return createHmac("sha256", s).update("socialtroll:media-link:v1").digest();
}

function signature(id: string, exp: number): string {
  return createHmac("sha256", mediaKey()).update(`${id}.${exp}`).digest("base64url");
}

export function signMediaPath(id: string, now = Date.now(), ttlS = MEDIA_LINK_TTL_S): string {
  const exp = Math.floor(now / 1000) + ttlS;
  return `/api/media/${id}?exp=${exp}&sig=${signature(id, exp)}`;
}

// Seconds the link stays valid, or 0 if it is missing, forged, tampered or expired.
export function verifyMediaSignature(id: string, exp: string | null, sig: string | null, now = Date.now()): number {
  if (!exp || !sig || !/^\d{1,12}$/.test(exp)) return 0;
  const remaining = Number(exp) - Math.floor(now / 1000);
  if (remaining <= 0) return 0;
  const expected = Buffer.from(signature(id, Number(exp)));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected) ? remaining : 0;
}
