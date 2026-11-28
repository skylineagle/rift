import type { FC } from "react";

import { ReceiveBorder } from "@/components/ReceiveBorder";
import { SideToggle } from "@/components/SideToggle";
import { StatusPill } from "@/components/StatusPill";
import { useBridge } from "@/hooks/useBridge";
import { useStore } from "@/hooks/useStore";
import type { Connection } from "@/lib/connections";
import { endpointAddress, endpointKindMeta } from "@/lib/endpointKinds";
import { IDLE_CONNECTION, isConnectionActive } from "@/lib/sideStatus";
import { cn } from "@/lib/utils";
import { profilesStore } from "@/stores/profilesStore";

export type CompactSideCardProps = {
  profileName: string;
  connection: Connection;
  onExpand: () => void;
};

export const CompactSideCard: FC<CompactSideCardProps> = ({ profileName, connection, onExpand }) => {
  const { side, name, config: endpoint } = connection;
  const bridge = useBridge(profileName);
  const runtime = bridge.connections[name] ?? IDLE_CONNECTION;
  const enabled = isConnectionActive(bridge.running, runtime);
  const pending = useStore(profilesStore, (state) => state.pendingConnections.some((key) => key.startsWith(`${profileName}:`)));
  const edited = useStore(profilesStore, (state) => state.editedConnections.includes(`${profileName}:${name}`));
  const KindIcon = endpointKindMeta(endpoint.kind).icon;
  const mirrored = side === "B";

  return (
    <section
      aria-label={`Side ${side} ${name}${edited ? ", edited. Press Play to apply changes" : ""}`}
      className={cn(
        "side-card nodrag nopan nowheel relative flex w-[400px] min-w-0 items-center gap-1 rounded-xl border bg-surface-2",
        mirrored && "flex-row-reverse",
      )}
      data-side={side}
      data-edited={edited || undefined}
    >
      <ReceiveBorder profileName={profileName} connection={name} />
      <button
        type="button"
        aria-label={`Expand ${name}`}
        onClick={onExpand}
        className={cn(
          "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl bg-transparent p-2.5 text-left",
          mirrored && "flex-row-reverse text-right",
        )}
      >
        <span
          className={cn(
            "relative grid size-8 flex-none place-items-center rounded-lg",
            mirrored
              ? "bg-[color-mix(in_srgb,var(--ba)_14%,transparent)] text-ba"
              : "bg-[color-mix(in_srgb,var(--ab)_14%,transparent)] text-ab",
          )}
        >
          <KindIcon className="size-[18px]" />
          <sup
            className={cn(
              "absolute -top-[5px] rounded-[4px] border border-line-2 bg-surface px-[3px] py-0.5 font-mono text-[9.5px] leading-none font-bold",
              mirrored ? "-left-[5px] text-ba" : "-right-[5px] text-ab",
            )}
          >
            {side}
          </sup>
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
          <b className="truncate font-mono text-[12px] font-semibold">{name}</b>
          <span className="truncate font-mono text-[11px] text-fg-3">{endpointAddress(endpoint)}</span>
        </span>
        <StatusPill kind={endpoint.kind} status={runtime.status} />
      </button>
      <span className="flex-none p-2.5">
        <SideToggle profileName={profileName} side={side} connection={name} enabled={enabled} pending={pending} />
      </span>
    </section>
  );
};
