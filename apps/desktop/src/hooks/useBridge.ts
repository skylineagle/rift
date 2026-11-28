import { useStore } from "@/hooks/useStore";
import { isConnectionActive, overallStatus } from "@/lib/sideStatus";
import { bridgeStore, selectBridge, selectConnection } from "@/stores/bridgeStore";

export const useBridge = (name: string) =>
  useStore(bridgeStore, (state) => selectBridge(state, name));

export const useIsRunning = (name: string) =>
  useStore(bridgeStore, (state) => selectBridge(state, name).running);

export const useOverallStatus = (name: string) =>
  useStore(bridgeStore, (state) => {
    const bridge = selectBridge(state, name);
    return overallStatus(
      bridge.running,
      Object.values(bridge.connections).map((connection) => connection.status),
    );
  });

export const useConnectionRuntime = (name: string, connection: string) =>
  useStore(bridgeStore, (state) => selectConnection(selectBridge(state, name), connection));

export const useConnectionActive = (name: string, connection: string) =>
  useStore(bridgeStore, (state) => {
    const bridge = selectBridge(state, name);
    return isConnectionActive(bridge.running, selectConnection(bridge, connection));
  });
