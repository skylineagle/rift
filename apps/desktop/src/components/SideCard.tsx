import { Minimize2 } from "lucide-react";
import type { FC } from "react";

import { ConnectionMenu } from "@/components/ConnectionMenu";
import { ConnectionNameField } from "@/components/ConnectionNameField";
import { EndpointFields } from "@/components/EndpointFields";
import { EndpointSelector } from "@/components/EndpointSelector";
import { ReceiveBorder } from "@/components/ReceiveBorder";
import { SideToggle } from "@/components/SideToggle";
import { SideTraffic } from "@/components/SideTraffic";
import { StatusPill } from "@/components/StatusPill";
import { TooltipButton } from "@/components/TooltipButton";
import { useBridge } from "@/hooks/useBridge";
import { useStore } from "@/hooks/useStore";
import type { Connection } from "@/lib/connections";
import { endpointAddress, endpointKindMeta } from "@/lib/endpointKinds";
import { IDLE_CONNECTION, isConnectionActive, sideDetail } from "@/lib/sideStatus";
import { cn } from "@/lib/utils";
import { IDLE_COUNTERS } from "@/stores/bridgeStore";
import { profilesStore, updateEndpoint } from "@/stores/profilesStore";

export type SideCardProps = {
  profileName: string;
  connection: Connection;
  removable: boolean;
  onCollapse?: () => void;
};

export const SideCard: FC<SideCardProps> = ({ profileName, connection, removable, onCollapse }) => {
  const { side, name, config: endpoint } = connection;
  const bridge = useBridge(profileName);
  const runtime = bridge.connections[name] ?? IDLE_CONNECTION;
  const enabled = isConnectionActive(bridge.running, runtime);
  const pending = useStore(profilesStore, (state) => state.pendingConnections.some((key) => key.startsWith(`${profileName}:`)));
  const edited = useStore(profilesStore, (state) => state.editedConnections.includes(`${profileName}:${name}`));
  const counters = bridge.counters[name] ?? IDLE_COUNTERS;
  const rates = bridge.connectionRates[name] ?? IDLE_COUNTERS;
  const KindIcon = endpointKindMeta(endpoint.kind).icon;
  const mirrored = side === "B";

  return (
    <section
      aria-label={`Side ${side} ${name}${edited ? ", edited. Press Play to apply changes" : ""}`}
      className="side-card nodrag nopan nowheel relative flex w-[400px] min-w-0 flex-col gap-2.5 rounded-xl border bg-surface-2 p-3"
      data-side={side}
      data-edited={edited || undefined}
    >
      <ReceiveBorder profileName={profileName} connection={name} />
      <div className={cn("flex min-w-0 items-center gap-1.5", mirrored && "flex-row-reverse")}>
        <ConnectionNameField key={name} profileName={profileName} connection={name} />
        {onCollapse && (
          <TooltipButton variant="ghost" size="icon" tip={`Collapse ${name}`} className="size-6" onClick={onCollapse}>
            <Minimize2 />
          </TooltipButton>
        )}
        {removable && <ConnectionMenu profileName={profileName} connection={name} />}
      </div>
      <header className={cn("flex min-w-0 items-center gap-2.5", mirrored && "flex-row-reverse")}>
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
        <div className={cn("flex min-w-0 flex-1 flex-col leading-[1.3]", mirrored && "text-right")}>
          <b className="truncate font-mono text-[13px] font-medium">{endpointAddress(endpoint)}</b>
        </div>
        {edited && <span className={cn("text-[11px] font-medium", mirrored ? "text-ba" : "text-ab")}>Edited</span>}
        <StatusPill kind={endpoint.kind} status={runtime.status} />
        {(endpoint.kind === "tcp-server" || endpoint.kind === "websocket-server") && runtime.status === "connected" && <span className="relative isolate shrink-0 rounded-md before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:bg-ok before:opacity-14 px-1.5 py-1 text-[10px] text-ok">● <strong className="text-[11px] font-bold">{runtime.peers.length}</strong> {runtime.peers.length === 1 ? "client" : "clients"}</span>}
        <SideToggle profileName={profileName} side={side} connection={name} enabled={enabled} pending={pending} />
      </header>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <EndpointSelector key={profileName} profileName={profileName} connection={name} kind={endpoint.kind} />
        <div
          key={endpoint.kind}
          className="grid min-h-24 animate-in grid-cols-2 content-start gap-x-2.5 gap-y-[9px] duration-150 fade-in-0"
        >
          <EndpointFields endpoint={endpoint} onChange={(next) => updateEndpoint(profileName, name, next)} />
        </div>
        <footer
          className={cn(
            "mt-auto flex min-w-0 items-center gap-2.5 border-t border-line pt-[9px] text-[11.5px]",
            mirrored && "flex-row-reverse",
          )}
        >
          <span
            data-selectable
            className={cn(
              "min-w-0 flex-1 truncate text-fg-3",
              mirrored && "text-right",
              runtime.status === "error" && "text-err",
            )}
          >
            {sideDetail(endpoint.kind, runtime, bridge.running)}
          </span>
          <SideTraffic side={side} counters={counters} rates={rates} />
        </footer>
      </div>
    </section>
  );
};
