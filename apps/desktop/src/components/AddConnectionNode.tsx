import type { NodeProps } from "@xyflow/react";
import { Plus } from "lucide-react";
import type { FC } from "react";

import type { AddConnectionFlowNode } from "@/lib/bridgeGraph";
import { cn } from "@/lib/utils";
import { addConnection } from "@/stores/profilesStore";

export type AddConnectionNodeProps = NodeProps<AddConnectionFlowNode>;

export const AddConnectionNode: FC<AddConnectionNodeProps> = ({ data }) => (
  <button
    type="button"
    onClick={() => void addConnection(data.profileName, data.side)}
    className={cn(
      "nodrag nopan flex h-8 w-[400px] items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-transparent text-xs text-fg-3 transition-colors duration-150 hover:bg-muted hover:text-foreground",
      data.side === "A" ? "hover:border-ab" : "hover:border-ba",
    )}
  >
    <Plus className="size-3.5" />
    Add connection
  </button>
);
