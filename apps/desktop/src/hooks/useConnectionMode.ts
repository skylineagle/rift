import { useStore } from "@/hooks/useStore";
import type { SideName } from "@/lib/types";
import { connectionModeStore, selectConnectionMode } from "@/stores/connectionModeStore";

export const useConnectionMode = (profileName: string, side: SideName) =>
  useStore(connectionModeStore, (state) => selectConnectionMode(state, profileName, side));
