import { Maximize2, Minimize2 } from "lucide-react";
import type { FC } from "react";

import { TooltipButton } from "@/components/TooltipButton";
import { useConnectionMode } from "@/hooks/useConnectionMode";
import type { SideName } from "@/lib/types";
import { setConnectionMode } from "@/stores/connectionModeStore";

export type SideModeSwitchProps = { profileName: string; side: SideName };

export const SideModeSwitch: FC<SideModeSwitchProps> = ({ profileName, side }) => {
  const mode = useConnectionMode(profileName, side);
  const compact = mode === "compact";
  const label = compact ? `Expand side ${side} cards` : `Compact side ${side} cards`;

  return (
    <TooltipButton
      variant="secondary"
      size="sm"
      tip={label}
      aria-label={label}
      aria-pressed={compact}
      className="gap-1.5 bg-card text-[11px] text-fg-2"
      onClick={() => setConnectionMode(profileName, side, compact ? "expanded" : "compact")}
    >
      {compact ? <Maximize2 /> : <Minimize2 />}
      Side {side}
    </TooltipButton>
  );
};
