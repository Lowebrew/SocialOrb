import { NETWORK_META } from "@/lib/adapters";
import type { Network } from "@/lib/shared/types";

export function NetChip({ network }: { network: Network }) {
  const meta = NETWORK_META[network];
  return (
    <span className="net-chip">
      <span className="dot" style={{ background: meta.color }} />
      {meta.label}
    </span>
  );
}
