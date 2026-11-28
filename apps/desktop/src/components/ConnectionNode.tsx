import { Position, type NodeProps } from "@xyflow/react";
import type { FC } from "react";

import { ConnectionCard } from "@/components/ConnectionCard";
import { BaseHandle } from "@/components/ui/base-handle";
import { useConnectionMode } from "@/hooks/useConnectionMode";
import { useProfile } from "@/hooks/useProfiles";
import type { ConnectionFlowNode } from "@/lib/bridgeGraph";
import { sideConnections } from "@/lib/connections";

export type ConnectionNodeProps = NodeProps<ConnectionFlowNode>;

export const ConnectionNode: FC<ConnectionNodeProps> = ({ data }) => {
  const { profileName, side, index } = data;
  const profile = useProfile(profileName);
  const mode = useConnectionMode(profileName, side);
  const connections = profile ? sideConnections(profile, side) : [];
  const connection = connections[index];

  if (!connection) return null;

  return (
    <>
      <ConnectionCard
        key={mode}
        profileName={profileName}
        connection={connection}
        removable={connections.length > 1}
        mode={mode}
      />
      <BaseHandle
        type={side === "A" ? "source" : "target"}
        position={side === "A" ? Position.Right : Position.Left}
        className={side === "A" ? "border-ab" : "border-ba"}
        isConnectable={false}
      />
    </>
  );
};
