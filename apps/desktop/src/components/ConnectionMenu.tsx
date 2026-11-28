import { Ellipsis, Trash2 } from "lucide-react";
import type { FC } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { removeConnection } from "@/stores/profilesStore";

export type ConnectionMenuProps = { profileName: string; connection: string };

export const ConnectionMenu: FC<ConnectionMenuProps> = ({ profileName, connection }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon" aria-label={`More actions for ${connection}`} className="size-6">
        <Ellipsis />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem variant="destructive" onSelect={() => void removeConnection(profileName, connection)}>
        <Trash2 />
        Remove connection
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);
