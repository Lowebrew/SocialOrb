import "server-only";

import { cookies } from "next/headers";
import { safeTimeZone, TZ_COOKIE } from "@/lib/time";

// The signed-in viewer's IANA timezone, as reported by their browser.
export async function getViewerTimeZone(): Promise<string> {
  return safeTimeZone((await cookies()).get(TZ_COOKIE)?.value);
}
