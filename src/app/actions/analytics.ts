"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/auth/workspace";
import { syncWorkspace } from "@/lib/core/sync";
import type { ActionResult } from "@/lib/shared/types";

// Collect current metrics from this workspace's connected accounts into the time series.
export async function refreshMetricsAction(_prev: ActionResult, _formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  const { failed } = await syncWorkspace(context.workspaceId, "metrics");
  revalidatePath("/analytics");
  return failed.length ? { error: `Refresh failed for ${failed.join(", ")}.` } : { ok: "Metrics refreshed." };
}
