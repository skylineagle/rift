import { useState, type FC } from "react";

import { CompactSideCard } from "@/components/CompactSideCard";
import { SideCard } from "@/components/SideCard";
import type { Connection } from "@/lib/connections";
import type { ConnectionMode } from "@/stores/connectionModeStore";

export type ConnectionCardProps = {
  profileName: string;
  connection: Connection;
  removable: boolean;
  mode: ConnectionMode;
};

type CardOverride = { sideMode: ConnectionMode; cardMode: ConnectionMode };

export const ConnectionCard: FC<ConnectionCardProps> = ({ profileName, connection, removable, mode }) => {
  const [override, setOverride] = useState<CardOverride | null>(null);
  const cardMode = override?.sideMode === mode ? override.cardMode : mode;
  const showCard = (nextMode: ConnectionMode) => setOverride({ sideMode: mode, cardMode: nextMode });

  if (cardMode === "expanded") {
    return (
      <SideCard
        profileName={profileName}
        connection={connection}
        removable={removable}
        onCollapse={() => showCard("compact")}
      />
    );
  }
  return <CompactSideCard profileName={profileName} connection={connection} onExpand={() => showCard("expanded")} />;
};
