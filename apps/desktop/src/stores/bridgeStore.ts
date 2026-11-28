import { createStore } from "@/lib/createStore";
import * as api from "@/lib/tauriApi";
import {
  IDLE_CONNECTION,
  nextConnectionRuntime,
  type ConnectionRuntime,
} from "@/lib/sideStatus";
import type {
  BridgeStatus,
  ConnectionStatus,
  RiftEvent,
} from "@/lib/types";
import { subscribeToBatches } from "@/stores/eventStream";

export type SideCounters = { received: number; sent: number };

export type BridgeRuntime = {
  running: boolean;
  connections: Record<string, ConnectionRuntime>;
  counters: Record<string, SideCounters>;
  rates: { ab: number; ba: number };
  connectionRates: Record<string, SideCounters>;
};

export const IDLE_COUNTERS: SideCounters = { received: 0, sent: 0 };

export const IDLE_BRIDGE: BridgeRuntime = {
  running: false,
  connections: {},
  counters: {},
  rates: { ab: 0, ba: 0 },
  connectionRates: {},
};

type BridgeState = { bridges: Record<string, BridgeRuntime> };

export const bridgeStore = createStore<BridgeState>({ bridges: {} });

export const selectBridge = (state: BridgeState, name: string) =>
  state.bridges[name] ?? IDLE_BRIDGE;

export const selectConnection = (bridge: BridgeRuntime, connection: string) =>
  bridge.connections[connection] ?? IDLE_CONNECTION;

export const selectCounters = (bridge: BridgeRuntime, connection: string) =>
  bridge.counters[connection] ?? IDLE_COUNTERS;

export const selectConnectionRates = (bridge: BridgeRuntime, connection: string) =>
  bridge.connectionRates[connection] ?? IDLE_COUNTERS;

type RateKey = string;
type RateSample = { timestamp: number; size: number; direction: RateKey };

const connectionRateKey = (direction: keyof SideCounters, connection: string): RateKey =>
  `${direction}:${connection}`;

const pausedConnections = new Map<string, Record<string, number>>();

const RATE_WINDOW_MS = 1000;
const RATE_IDLE_MS = 5000;
const rateSamples = new Map<string, RateSample[]>();
const lastActivity = new Map<string, Record<RateKey, number>>();
let rateTimer: ReturnType<typeof setTimeout> | undefined;

const updateBridge = (
  name: string,
  update: (bridge: BridgeRuntime) => BridgeRuntime,
) =>
  bridgeStore.setState((state) => {
    const current = selectBridge(state, name);
    const next = update(current);
    return next === current
      ? state
      : { bridges: { ...state.bridges, [name]: next } };
  });

const countedConnection = (event: Extract<RiftEvent, { type: "data" | "skipped" }>) =>
  event.origin === "received" ? event.source_connection : event.target_connection;

const isBeforePause = (profile: string, connection: string, timestamp: string) => {
  const boundary = pausedConnections.get(profile)?.[connection];
  return boundary !== undefined && (boundary === Infinity || Date.parse(timestamp) < boundary);
};

const addBytes = (
  counters: Record<string, SideCounters>,
  connection: string,
  direction: keyof SideCounters,
  size: number,
) => {
  if (!connection) return counters;
  const current = counters[connection] ?? IDLE_COUNTERS;
  return { ...counters, [connection]: { ...current, [direction]: current[direction] + size } };
};

export const applyEvent = (bridge: BridgeRuntime, event: RiftEvent): BridgeRuntime => {
  if (!bridge.running) return bridge;
  if (event.type === "status") {
    return {
      ...bridge,
      connections: {
        ...bridge.connections,
        [event.connection]: nextConnectionRuntime(selectConnection(bridge, event.connection), event.state),
      },
    };
  }
  if (event.type === "dropped" || event.type === "workflow") return bridge;
  const size = event.length;
  if (event.origin === "received") {
    return { ...bridge, counters: addBytes(bridge.counters, event.source_connection, "received", size) };
  }
  if (!event.delivered) return bridge;
  return { ...bridge, counters: addBytes(bridge.counters, event.target_connection, "sent", size) };
};

const recordRate = (event: RiftEvent) => {
  if (event.type !== "data" && event.type !== "skipped") return;
  if (event.origin !== "received" && !event.delivered) return;
  if (!selectBridge(bridgeStore.getState(), event.profile).running || event.length === 0) return;
  const connection = countedConnection(event);
  if (connection && isBeforePause(event.profile, connection, event.timestamp)) return;
  const received = event.origin === "received";
  const directions: RateKey[] = [
    ...(connection ? [connectionRateKey(received ? "received" : "sent", connection)] : []),
    ...(received ? [] : [event.source === "A" ? "ab" : "ba"]),
  ];
  const samples = rateSamples.get(event.profile) ?? [];
  const timestamp = performance.now();
  for (const key of directions) {
    samples.push({ timestamp, size: event.length, direction: key });
    lastActivity.set(event.profile, { ...lastActivity.get(event.profile), [key]: timestamp });
  }
  rateSamples.set(event.profile, samples);
};

subscribeToBatches((events) => {
  events.forEach(recordRate);
  bridgeStore.setState((state) => {
    let bridges = state.bridges;
    for (const event of events) {
      if (event.type === "data" || event.type === "skipped") {
        const connection = countedConnection(event);
        if (connection && isBeforePause(event.profile, connection, event.timestamp)) continue;
      }
      const current = selectBridge({ bridges }, event.profile);
      const next = applyEvent(current, event);
      if (next !== current) bridges = { ...bridges, [event.profile]: next };
    }
    return bridges === state.bridges ? state : { bridges };
  });
  if (rateSamples.size > 0 && rateTimer === undefined) {
    scheduleRates();
  }
});

const flattenRates = (bridge: BridgeRuntime): Record<RateKey, number> => ({
  ab: bridge.rates.ab,
  ba: bridge.rates.ba,
  ...Object.fromEntries(
    Object.entries(bridge.connectionRates).flatMap(([connection, rates]) => [
      [connectionRateKey("received", connection), rates.received],
      [connectionRateKey("sent", connection), rates.sent],
    ]),
  ),
});

const unflattenConnectionRates = (flat: Record<RateKey, number>) => {
  const rates: Record<string, SideCounters> = {};
  for (const [key, value] of Object.entries(flat)) {
    const separator = key.indexOf(":");
    if (separator < 0) continue;
    const direction = key.slice(0, separator) as keyof SideCounters;
    const connection = key.slice(separator + 1);
    rates[connection] = { ...(rates[connection] ?? IDLE_COUNTERS), [direction]: value };
  }
  return rates;
};

const measureRates = (name: string) => {
  const now = performance.now();
  const samples = (rateSamples.get(name) ?? []).filter(
    (sample) => now - sample.timestamp <= RATE_WINDOW_MS,
  );
  rateSamples.set(name, samples);
  const old = flattenRates(selectBridge(bridgeStore.getState(), name));
  const activity = lastActivity.get(name);
  const keys = new Set([...Object.keys(old), ...Object.keys(activity ?? {})]);
  return Object.fromEntries([...keys].map((key) => {
    const last = activity?.[key];
    const measured = samples.filter((sample) => sample.direction === key).reduce((sum, sample) => sum + sample.size, 0);
    return [key, last === undefined || now - last >= RATE_IDLE_MS ? 0 : measured || old[key] || 0];
  }));
};

const scheduleRates = () => {
  const now = performance.now();
  const deadlines = [...lastActivity.values()].flatMap((activity) =>
    Object.values(activity).filter((timestamp) => now - timestamp < RATE_IDLE_MS)
      .map((timestamp) => timestamp + RATE_IDLE_MS - now),
  );
  rateTimer = setTimeout(refreshRates, Math.min(250, ...deadlines));
};

const refreshRates = () => {
  rateTimer = undefined;
  for (const name of rateSamples.keys()) {
    const rates = measureRates(name);
    updateBridge(name, (bridge) => ({
      ...bridge,
      rates: { ab: rates.ab ?? 0, ba: rates.ba ?? 0 },
      connectionRates: unflattenConnectionRates(rates),
    }));
    if (Object.values(rates).every((rate) => rate === 0)) {
      rateSamples.delete(name);
      lastActivity.delete(name);
    }
  }
  if (rateSamples.size > 0) scheduleRates();
};

export const pauseConnection = (name: string, connection: string) => {
  pausedConnections.set(name, { ...pausedConnections.get(name), [connection]: Infinity });
  const keys = [connectionRateKey("received", connection), connectionRateKey("sent", connection)];
  rateSamples.set(name, (rateSamples.get(name) ?? []).filter((sample) => !keys.includes(sample.direction)));
  const activity = { ...lastActivity.get(name) };
  keys.forEach((key) => delete activity[key]);
  lastActivity.set(name, activity);
  updateBridge(name, (bridge) => ({ ...bridge,
    counters: { ...bridge.counters, [connection]: IDLE_COUNTERS },
    connectionRates: { ...bridge.connectionRates, [connection]: IDLE_COUNTERS },
    connections: { ...bridge.connections, [connection]: { ...IDLE_CONNECTION, status: "disabled" } },
  }));
};

const rekeyed = <Value>(
  record: Record<string, Value>,
  oldName: string,
  newName: string,
  merge: (moved: Value, existing: Value | undefined) => Value = (moved) => moved,
) => {
  if (!(oldName in record)) return record;
  const { [oldName]: moved, ...rest } = record;
  return { ...rest, [newName]: merge(moved, rest[newName]) };
};

const rekeyedDirection = (key: RateKey, oldName: string, newName: string): RateKey => {
  const separator = key.indexOf(":");
  return separator > 0 && key.slice(separator + 1) === oldName
    ? `${key.slice(0, separator)}:${newName}`
    : key;
};

const rekeyedDirections = (record: Record<RateKey, number>, oldName: string, newName: string) =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [rekeyedDirection(key, oldName, newName), value]),
  );

export const renameConnectionRuntime = (name: string, oldName: string, newName: string) => {
  const paused = pausedConnections.get(name);
  if (paused) pausedConnections.set(name, rekeyed(paused, oldName, newName));
  const activity = lastActivity.get(name);
  if (activity) lastActivity.set(name, rekeyedDirections(activity, oldName, newName));
  const samples = rateSamples.get(name);
  if (samples) {
    rateSamples.set(
      name,
      samples.map((sample) => ({
        ...sample,
        direction: rekeyedDirection(sample.direction, oldName, newName),
      })),
    );
  }
  updateBridge(name, (bridge) => ({
    ...bridge,
    connections: rekeyed(bridge.connections, oldName, newName),
    counters: rekeyed(bridge.counters, oldName, newName, (moved, existing) => ({
      received: moved.received + (existing?.received ?? 0),
      sent: moved.sent + (existing?.sent ?? 0),
    })),
    connectionRates: rekeyed(bridge.connectionRates, oldName, newName),
  }));
};

const withoutKey = <Value>(record: Record<string, Value>, key: string) => {
  const { [key]: removed, ...rest } = record;
  return removed === undefined ? record : rest;
};

export const removeConnectionRuntime = (name: string, connection: string) => {
  pausedConnections.set(name, withoutKey(pausedConnections.get(name) ?? {}, connection));
  updateBridge(name, (bridge) => ({
    ...bridge,
    connections: withoutKey(bridge.connections, connection),
    counters: withoutKey(bridge.counters, connection),
    connectionRates: withoutKey(bridge.connectionRates, connection),
  }));
};

export const resumeConnection = (name: string, connection: string) => {
  pausedConnections.set(name, { ...pausedConnections.get(name), [connection]: Date.now() });
};

export const markRunning = (name: string) =>
  updateBridge(name, (bridge) =>
    bridge.running ? bridge : { ...IDLE_BRIDGE, running: true },
  );

export const markStopped = (name: string) => {
  rateSamples.delete(name);
  lastActivity.delete(name);
  pausedConnections.delete(name);
  if (rateSamples.size === 0 && rateTimer !== undefined) {
    clearTimeout(rateTimer);
    rateTimer = undefined;
  }
  updateBridge(name, () => IDLE_BRIDGE);
};

const runtimeFromStatus = (status: ConnectionStatus): ConnectionRuntime =>
  nextConnectionRuntime(
    {
      ...IDLE_CONNECTION,
      peers:
        status.state.state === "connected" && status.peers > 0
          ? [status.state.peer]
          : [],
    },
    status.state,
  );

const hydrateBridge = (status: BridgeStatus) =>
  updateBridge(status.profile, () => ({
    ...IDLE_BRIDGE,
    running: true,
    connections: Object.fromEntries(
      [...status.a, ...status.b].map((connection) => [connection.connection, runtimeFromStatus(connection)]),
    ),
  }));

api
  .bridgeStatus()
  .then((statuses) => statuses.forEach(hydrateBridge))
  .catch(() => undefined);
