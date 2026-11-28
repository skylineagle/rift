import { createStore } from "@/lib/createStore";
import type { SideName } from "@/lib/types";

export type ConnectionMode = "expanded" | "compact";

type ConnectionModeState = { modes: Record<string, ConnectionMode> };

const STORAGE_KEY = "rift-connection-modes";

const isConnectionMode = (value: unknown): value is ConnectionMode =>
  value === "expanded" || value === "compact";

const readModes = (): Record<string, ConnectionMode> => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof stored !== "object" || stored === null) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, mode]) => isConnectionMode(mode)));
  } catch {
    return {};
  }
};

const writeModes = (modes: Record<string, ConnectionMode>) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(modes));
  } catch {
    return;
  }
};

export const connectionModeStore = createStore<ConnectionModeState>({ modes: readModes() });

const modeKey = (profileName: string, side: SideName) => `${profileName}:${side}`;

export const selectConnectionMode = (
  state: ConnectionModeState,
  profileName: string,
  side: SideName,
): ConnectionMode => state.modes[modeKey(profileName, side)] ?? "expanded";

export const setConnectionMode = (profileName: string, side: SideName, mode: ConnectionMode) => {
  connectionModeStore.setState((state) => {
    if (selectConnectionMode(state, profileName, side) === mode) return state;
    const modes = { ...state.modes, [modeKey(profileName, side)]: mode };
    writeModes(modes);
    return { modes };
  });
};

const isProfileKey = (profileName: string) => (key: string) => key.startsWith(`${profileName}:`);

export const removeConnectionModes = (profileName: string) => {
  connectionModeStore.setState((state) => {
    const modes = Object.fromEntries(
      Object.entries(state.modes).filter(([key]) => !isProfileKey(profileName)(key)),
    );
    writeModes(modes);
    return { modes };
  });
};

export const moveConnectionModes = (previousName: string, nextName: string) => {
  connectionModeStore.setState((state) => {
    const modes = Object.fromEntries(
      Object.entries(state.modes).map(([key, mode]) =>
        isProfileKey(previousName)(key) ? [`${nextName}:${key.slice(previousName.length + 1)}`, mode] : [key, mode],
      ),
    );
    writeModes(modes);
    return { modes };
  });
};
