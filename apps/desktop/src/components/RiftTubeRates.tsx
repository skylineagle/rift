import type { FC } from "react";

import { useBridge } from "@/hooks/useBridge";
import { formatRate } from "@/lib/format";

export type RiftTubeRatesProps = { profileName: string };

export const RiftTubeRates: FC<RiftTubeRatesProps> = ({ profileName }) => {
  const { rates } = useBridge(profileName);

  return (
    <div className="flex items-center justify-between px-3 font-mono text-[11px] tabular-nums">
      <span className="text-ab">A → B {formatRate(rates.ab)}</span>
      <span className="text-ba">B → A {formatRate(rates.ba)}</span>
    </div>
  );
};
