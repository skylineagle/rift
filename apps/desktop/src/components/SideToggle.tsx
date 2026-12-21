import { Pause, Play } from "lucide-react";
import type { FC } from "react";

import { TooltipButton } from "@/components/TooltipButton";
import type { SideName } from "@/lib/types";
import { cn } from "@/lib/utils";
import { setConnectionEnabled } from "@/stores/profilesStore";

export type SideToggleProps = {
  profileName: string;
  side: SideName;
  connection: string;
  enabled: boolean;
  pending: boolean;
};

export const SideToggle: FC<SideToggleProps> = ({ profileName, side, connection, enabled, pending }) => (
  <TooltipButton
    variant="ghost"
    size="icon"
    aria-pressed={enabled}
    tip={enabled ? `Pause ${connection}` : `Play ${connection}`}
    disabled={pending}
    aria-busy={pending}
    className={cn(
      "size-6 flex-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
      enabled
        ? "bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-ok hover:bg-[color-mix(in_srgb,var(--ok)_24%,transparent)] hover:text-ok active:bg-[color-mix(in_srgb,var(--ok)_30%,transparent)] focus-visible:outline-ok"
        : side === "A"
          ? "bg-ab text-primary-fg hover:bg-[color-mix(in_srgb,var(--ab)_86%,var(--surface))] hover:text-primary-fg active:bg-[color-mix(in_srgb,var(--ab)_76%,var(--surface))] focus-visible:outline-ab"
          : "bg-ba text-primary-fg hover:bg-[color-mix(in_srgb,var(--ba)_86%,var(--surface))] hover:text-primary-fg active:bg-[color-mix(in_srgb,var(--ba)_76%,var(--surface))] focus-visible:outline-ba",
    )}
    onClick={() => setConnectionEnabled(profileName, connection, !enabled)}
  >
    {enabled ? <Pause className="size-3.5 fill-current" /> : <Play className="size-3.5 fill-current" />}
  </TooltipButton>
);
