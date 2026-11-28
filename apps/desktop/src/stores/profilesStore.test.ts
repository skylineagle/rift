import { beforeEach, expect, mock, test } from "bun:test";

import type { Profile } from "@/lib/types";

const calls: string[] = [];
const saved: Profile[] = [];
let failStart = false;
let failImport = false;
let startGate: Promise<void> | undefined;

mock.module("@/lib/tauriApi", () => ({
  listProfiles: async () => [],
  importConfig: async () => { calls.push("import"); if (failImport) throw new Error("import failed"); return [{ name: "imported", a: defaultEndpoint("tcp-server"), b: defaultEndpoint("udp-server") }]; },
  bridgeStatus: async () => [],
  saveProfile: async (_previous: string | null, profile: Profile) => {
    calls.push("save");
    saved.push(profile);
  },
  startProfile: async () => {
    calls.push("start");
    await startGate;
    if (failStart) throw new Error("start failed");
  },
  stopProfile: async () => { calls.push("stop"); },
  addRunningConnection: async (_name: string, _side: string, config: { name?: string }) => { calls.push(`hot-add:${config.name}`); },
  removeRunningConnection: async (_name: string, connection: string) => { calls.push(`hot-remove:${connection}`); },
  renameConnection: async (_name: string, oldName: string, newName: string) => {
    calls.push(`rename:${oldName}:${newName}`);
    const stored = saved.at(-1);
    if (!stored) throw new Error("nothing saved");
    return {
      ...stored,
      a: connectionList(stored.a).map((config, index) => (config.name === oldName || (!config.name && `a${index + 1}` === oldName) ? { ...config, name: newName } : config)),
    };
  },
  setConnectionEnabled: async (_name: string, connection: string, enabled: boolean) => {
    calls.push(`${connection}:${enabled}`);
    if (enabled && failStart) throw new Error("resume failed");
  },
}));
mock.module("@/stores/eventStream", () => ({
  subscribeToBatches: () => () => undefined,
  subscribeToEvents: () => () => undefined,
}));
mock.module("@yusufceng1z/ding-react", () => ({ toast: { error: () => undefined, info: () => undefined } }));

const { profilesStore, setConnectionEnabled, updateEndpoint, importConfig } = await import("@/stores/profilesStore");
const { bridgeStore, IDLE_BRIDGE } = await import("@/stores/bridgeStore");
const { defaultEndpoint } = await import("@/lib/endpointKinds");
const { connectionList } = await import("@/lib/connections");
const firstConnection = (profile: Profile | undefined, side: "a" | "b") => connectionList(profile![side])[0];
const connectionOf = { A: "a1", B: "b1" } as const;

beforeEach(() => {
  calls.length = 0;
  saved.length = 0;
  failStart = false;
  failImport = false;
  startGate = undefined;
  profilesStore.setState(() => ({
    loaded: true,
    selectedName: "test",
    staleNames: [],
    editedConnections: [],
    pendingConnections: [],
    profiles: [{ name: "test", a: [defaultEndpoint("tcp-server")], b: [defaultEndpoint("udp-server")] }],
  }));
  bridgeStore.setState(() => ({ bridges: {} }));
});

test("playing either stopped side persists only that side before starting the backend", async () => {
  for (const side of ["A", "B"] as const) {
    bridgeStore.setState(() => ({ bridges: {} }));
    await setConnectionEnabled("test", connectionOf[side], true);
    const profile = saved.at(-1);
    expect(firstConnection(profile, "a").enabled).toBe(side === "A");
    expect(firstConnection(profile, "b").enabled).toBe(side === "B");
  }
  expect(calls).toEqual(["save", "start", "save", "start"]);
});

test("pausing one active side leaves the peer running", async () => {
  bridgeStore.setState(() => ({ bridges: { test: {
    ...IDLE_BRIDGE,
    running: true,
    connections: {
      a1: { status: "connected", peers: ["peer"], detail: "" },
      b1: { status: "listening", peers: [], detail: "" },
    },
  } } }));
  await setConnectionEnabled("test", "b1", false);
  expect(calls).toEqual(["b1:false", "save"]);
  expect(firstConnection(saved[0], "a").enabled).toBe(true);
  expect(firstConnection(saved[0], "b").enabled).toBe(false);
  expect(bridgeStore.getState().bridges.test.running).toBe(true);
});

test("pausing the last active side stops the empty bridge", async () => {
  bridgeStore.setState(() => ({ bridges: { test: {
    ...IDLE_BRIDGE,
    running: true,
    connections: {
      a1: { status: "listening", peers: [], detail: "" },
      b1: { status: "disabled", peers: [], detail: "" },
    },
  } } }));
  await setConnectionEnabled("test", "a1", false);
  expect(calls).toEqual(["a1:false", "save", "stop"]);
  expect(bridgeStore.getState().bridges.test.running).toBe(false);
});

test("failed startup restores stopped runtime and clears pending state", async () => {
  failStart = true;
  await setConnectionEnabled("test", "a1", true);
  expect(bridgeStore.getState().bridges.test.running).toBe(false);
  expect(profilesStore.getState().pendingConnections).toEqual([]);
});

test("resuming a paused side saves edits then starts only that side", async () => {
  bridgeStore.setState(() => ({ bridges: { test: {
    ...IDLE_BRIDGE,
    running: true,
    connections: {
      a1: { status: "connected", peers: ["peer"], detail: "" },
      b1: { status: "disabled", peers: [], detail: "" },
    },
  } } }));
  await setConnectionEnabled("test", "b1", true);
  expect(calls).toEqual(["save", "b1:true"]);
  expect(firstConnection(saved[0], "a").enabled).toBe(true);
  expect(firstConnection(saved[0], "b").enabled).toBe(true);
  expect(bridgeStore.getState().bridges.test.connections.a1.peers).toEqual(["peer"]);
});

test("overlapping lifecycle commands are serialized per profile", async () => {
  await Promise.all([
    setConnectionEnabled("test", "a1", true),
    setConnectionEnabled("test", "b1", true),
  ]);
  expect(calls).toEqual(["save", "start"]);
  expect(profilesStore.getState().pendingConnections).toEqual([]);
});

test("receive and forward events count each byte once and injection only counts successful sends", async () => {
  const { applyEvent } = await import("@/stores/bridgeStore");
  let bridge = { ...IDLE_BRIDGE, running: true };
  for (const source of ["A", "B"] as const) {
    const target = source === "A" ? "B" : "A";
    for (const origin of ["received", "forwarded"] as const) {
      bridge = applyEvent(bridge, {
        type: "data", profile: "test", timestamp: new Date().toISOString(),
        source, source_connection: connectionOf[source], target, target_connection: connectionOf[target], origin, bytes: Uint8Array.of(1, 2, 3), length: 3, delivered: true,
      });
    }
  }
  expect(bridge.counters).toEqual({ a1: { received: 3, sent: 3 }, b1: { received: 3, sent: 3 } });
  for (const delivered of [false, true]) {
    bridge = applyEvent(bridge, {
      type: "data", profile: "test", timestamp: new Date().toISOString(),
      source: "A", source_connection: "a1", target: "B", target_connection: "b1", origin: "injected", bytes: Uint8Array.of(1, 2), length: 2, delivered,
    });
  }
  expect(bridge.counters).toEqual({ a1: { received: 3, sent: 3 }, b1: { received: 3, sent: 5 } });
});

const settleEdits = async () => {
  while (profilesStore.getState().pendingConnections.length) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

const runningPair = () => bridgeStore.setState(() => ({ bridges: { test: {
  ...IDLE_BRIDGE,
  running: true,
  connections: {
    a1: { status: "listening", peers: [], detail: "" },
    b1: { status: "connected", peers: ["peer"], detail: "" },
  },
} } }));

test("editing a running endpoint pauses only that side and preserves peer runtime", async () => {
  runningPair();
  bridgeStore.setState((state) => ({ bridges: { ...state.bridges, test: { ...state.bridges.test,
    counters: { a1: { received: 12, sent: 4 }, b1: { received: 8, sent: 6 } },
    connectionRates: { a1: { received: 2, sent: 1 }, b1: { received: 3, sent: 4 } },
  } } }));
  const peer = bridgeStore.getState().bridges.test.connections.b1;
  updateEndpoint("test", "a1", { kind: "tcp-server", enabled: true, bind: "localhost:42", max_clients: null, no_delay: true });
  await settleEdits();
  expect(calls).toEqual(["a1:false", "save"]);
  expect(bridgeStore.getState().bridges.test.counters).toEqual({ a1: { received: 0, sent: 0 }, b1: { received: 8, sent: 6 } });
  expect(bridgeStore.getState().bridges.test.connectionRates).toEqual({ a1: { received: 0, sent: 0 }, b1: { received: 3, sent: 4 } });
  expect(bridgeStore.getState().bridges.test.connections.b1).toBe(peer);
  expect(profilesStore.getState().editedConnections).toEqual(["test:a1"]);
});

test("paused edits mark edited, no-op changes do nothing, and Play saves latest fields", async () => {
  const endpoint = firstConnection(profilesStore.getState().profiles[0], "a");
  updateEndpoint("test", "a1", { ...endpoint });
  expect(profilesStore.getState().editedConnections).toEqual([]);
  updateEndpoint("test", "a1", { kind: "uart", enabled: true, port: "/dev/latest", baud_rate: 9600, data_bits: 8, parity: "none", stop_bits: 1, flow_control: "none" });
  expect(calls).toEqual([]);
  expect(profilesStore.getState().editedConnections).toEqual(["test:a1"]);
  await setConnectionEnabled("test", "a1", true);
  expect(firstConnection(saved.at(-1), "a")).toMatchObject({ kind: "uart", port: "/dev/latest", baud_rate: 9600 });
  expect(profilesStore.getState().editedConnections).toEqual([]);
});

test("failed Play keeps the edited indication", async () => {
  updateEndpoint("test", "a1", defaultEndpoint("tcp-client"));
  failStart = true;
  await setConnectionEnabled("test", "a1", true);
  expect(profilesStore.getState().editedConnections).toEqual(["test:a1"]);
});

test("rapid edits during startup survive completion and pause the newly started side", async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  startGate = gate;
  const start = setConnectionEnabled("test", "a1", true);
  while (!calls.includes("start")) await new Promise((resolve) => setTimeout(resolve, 1));
  const endpoint = { kind: "tcp-client", enabled: true, address: "", reconnect_delay_ms: 1000, connect_timeout_ms: 5000, no_delay: true } as const;
  updateEndpoint("test", "a1", { ...endpoint, address: "first:1" });
  updateEndpoint("test", "a1", { ...endpoint, address: "latest:2" });
  release?.();
  await gate;
  await start;
  await settleEdits();
  expect(firstConnection(profilesStore.getState().profiles[0], "a")).toMatchObject({ address: "latest:2", enabled: false });
  expect(profilesStore.getState().editedConnections).toEqual(["test:a1"]);
  expect(calls.filter((call) => call === "a1:false")).toHaveLength(1);
});

test("failed resume keeps the marker and the peer connected", async () => {
  runningPair();
  updateEndpoint("test", "a1", defaultEndpoint("udp-client"));
  await settleEdits();
  failStart = true;
  await setConnectionEnabled("test", "a1", true);
  expect(profilesStore.getState().editedConnections).toEqual(["test:a1"]);
  expect(bridgeStore.getState().bridges.test.connections.b1.peers).toEqual(["peer"]);
  expect(bridgeStore.getState().bridges.test.connections.a1.status).toBe("disabled");
});

test("every endpoint field participates in edit detection on either paused side", () => {
  const endpoints = [
    { kind: "tcp-client", enabled: true, address: "host:1", reconnect_delay_ms: 1, connect_timeout_ms: 1, no_delay: true },
    { kind: "tcp-server", enabled: true, bind: "host:1", max_clients: 1, no_delay: true },
    { kind: "udp-client", enabled: true, remote: "host:1", bind: "local:2" },
    { kind: "udp-server", enabled: true, bind: "host:1", reply_to: "all", peer_timeout_secs: 1 },
    { kind: "uart", enabled: true, port: "/dev/port", baud_rate: 9600, data_bits: 8, parity: "none", stop_bits: 1, flow_control: "none" },
  ] satisfies import("@/lib/types").Endpoint[];
  for (const endpoint of endpoints) {
    for (const [field, value] of Object.entries(endpoint)) {
      if (field === "enabled") continue;
      for (const side of ["A", "B"] as const) {
        const property = side === "A" ? "a" : "b";
        profilesStore.setState((state) => ({
          ...state,
          editedConnections: [],
          profiles: state.profiles.map((profile) => ({ ...profile, [property]: [endpoint] })),
        }));
        const changed = typeof value === "boolean" ? !value : typeof value === "number" ? value + 1 : `${value}-edited`;
        const next = field === "kind" ? defaultEndpoint(endpoint.kind === "uart" ? "tcp-client" : "uart") : { ...endpoint, [field]: changed };
        updateEndpoint("test", connectionOf[side], next);
        expect(profilesStore.getState().editedConnections).toEqual([`test:${connectionOf[side]}`]);
      }
    }
  }
  expect(calls).toEqual([]);
});


test("import updates only after a successful batch and never starts a bridge", async () => {
  failImport = true;
  expect(await importConfig("bad", "bad.toml")).toBe(false);
  expect(profilesStore.getState().profiles.map((profile) => profile.name)).toEqual(["test"]);
  failImport = false;
  expect(await importConfig("valid", "rift.toml")).toBe(true);
  expect(profilesStore.getState().profiles.map((profile) => profile.name)).toEqual(["test", "imported"]);
  expect(calls).toEqual(["import", "import"]);
  expect(bridgeStore.getState().bridges.imported).toBeUndefined();
});

const { addConnection, removeConnection, renameConnection } = await import("@/stores/profilesStore");
const { sideConnections } = await import("@/lib/connections");

const namesOf = (side: "A" | "B") => sideConnections(profilesStore.getState().profiles[0], side).map((connection) => connection.name);

test("connections can be added, renamed and removed while the bridge is stopped", async () => {
  await addConnection("test", "A");
  expect(namesOf("A")).toEqual(["a1", "a2"]);
  expect(await renameConnection("test", "a2", "backup")).toBe(true);
  expect(namesOf("A")).toEqual(["a1", "backup"]);
  expect(await renameConnection("test", "backup", "b1")).toBe(false);
  expect(await removeConnection("test", "a1")).toBe(true);
  expect(namesOf("A")).toEqual(["backup"]);
  expect(await removeConnection("test", "backup")).toBe(false);
  expect(saved.every((profile) => Array.isArray(profile.a) && Array.isArray(profile.b))).toBe(true);
});

test("playing one connection leaves its siblings paused", async () => {
  await addConnection("test", "A");
  saved.length = 0;
  await setConnectionEnabled("test", "a2", true);
  const profile = saved.at(-1);
  expect(connectionList(profile!.a).map((config) => config.enabled)).toEqual([false, true]);
  expect(firstConnection(profile, "b").enabled).toBe(false);
});

test("renaming a connection while the bridge runs keeps its runtime state under the new name", async () => {
  await addConnection("test", "A");
  bridgeStore.setState(() => ({ bridges: { test: {
    ...IDLE_BRIDGE,
    running: true,
    connections: { a2: { status: "connected", peers: ["peer"], detail: "" } },
    counters: { a2: { received: 5, sent: 7 } },
    connectionRates: { a2: { received: 1, sent: 2 } },
  } } }));
  expect(await renameConnection("test", "a2", "modem")).toBe(true);
  const bridge = bridgeStore.getState().bridges.test;
  expect(Object.keys(bridge.connections)).toEqual(["modem"]);
  expect(bridge.connections.modem.status).toBe("connected");
  expect(bridge.counters).toEqual({ modem: { received: 5, sent: 7 } });
  expect(bridge.connectionRates).toEqual({ modem: { received: 1, sent: 2 } });
  expect(namesOf("A")).toEqual(["a1", "modem"]);
});

test("connections are added to and removed from a running bridge without a restart", async () => {
  bridgeStore.setState(() => ({ bridges: { test: {
    ...IDLE_BRIDGE,
    running: true,
    connections: { a1: { status: "connected", peers: [], detail: "" } },
  } } }));
  expect(await addConnection("test", "A")).toBe(true);
  expect(namesOf("A")).toEqual(["a1", "a2"]);
  expect(calls).toContain("hot-add:a2");
  expect(await removeConnection("test", "a2")).toBe(true);
  expect(calls).toContain("hot-remove:a2");
  expect(namesOf("A")).toEqual(["a1"]);
  expect(calls).not.toContain("start");
});
