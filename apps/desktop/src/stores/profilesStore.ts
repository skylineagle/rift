import { toast } from "@yusufceng1z/ding-react";

import { createStore } from "@/lib/createStore";
import { defaultEndpoint, switchEndpointKind } from "@/lib/endpointKinds";
import { errorMessage } from "@/lib/format";
import { statusRow } from "@/lib/logRows";
import * as api from "@/lib/tauriApi";
import {
  addedConnection,
  connectionNameError,
  findConnection,
  profileConnections,
  removedConnection,
  replaceConnection,
  sideConnections,
  withEndpoint,
} from "@/lib/connections";
import type { ConnectionRuntime } from "@/lib/sideStatus";
import type { Endpoint, EndpointKind, Profile, SideConfig, SideName, Workflow } from "@/lib/types";
import {
  bridgeStore,
  markRunning,
  markStopped,
  pauseConnection,
  removeConnectionRuntime,
  renameConnectionRuntime,
  resumeConnection,
  selectConnection,
} from "@/stores/bridgeStore";
import { moveCamera, removeCamera } from "@/stores/cameraStore";
import { moveConnectionModes, removeConnectionModes } from "@/stores/connectionModeStore";
import { appendLocalRow } from "@/stores/logStore";

type ProfilesState = {
  loaded: boolean;
  profiles: Profile[];
  selectedName: string | null;
  staleNames: string[];
  pendingConnections: string[];
  editedConnections: string[];
};

export const profilesStore = createStore<ProfilesState>({
  loaded: false,
  profiles: [],
  selectedName: null,
  staleNames: [],
  pendingConnections: [],
  editedConnections: [],
});

const SAVE_DELAY_MS = 400;
const pendingSaves = new Map<string, ReturnType<typeof setTimeout>>();

const reportError = (error: unknown) => toast.error(errorMessage(error));

const findProfile = (name: string) =>
  profilesStore.getState().profiles.find((profile) => profile.name === name);

const isRunning = (name: string) =>
  bridgeStore.getState().bridges[name]?.running ?? false;

const replaceProfile = (name: string, profile: Profile) =>
  profilesStore.setState((state) => ({
    ...state,
    profiles: state.profiles.map((candidate) =>
      candidate.name === name ? profile : candidate,
    ),
  }));

const clearStale = (name: string) =>
  profilesStore.setState((state) => ({
    ...state,
    staleNames: state.staleNames.filter((candidate) => candidate !== name),
  }));

const pendingCounts = new Map<string, number>();
const actions = new Map<string, Promise<void>>();
const editPauses = new Map<string, Promise<void>>();
const revisions = new Map<string, number>();
const saves = new Map<string, Promise<void>>();

const saveProfile = (profile: Profile, previousName: string | null = null) => {
  const previous = saves.get(profile.name) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => api.saveProfile(previousName, profile));
  saves.set(profile.name, next);
  return next;
};

const persistNow = (profile: Profile, previousName: string | null = null) => {
  clearTimeout(pendingSaves.get(profile.name));
  pendingSaves.delete(profile.name);
  return saveProfile(profile, previousName);
};

const persistSoon = (name: string) => {
  clearTimeout(pendingSaves.get(name));
  pendingSaves.set(
    name,
    setTimeout(() => {
      pendingSaves.delete(name);
      const profile = findProfile(name);
      if (profile) saveProfile(profile).catch(reportError);
    }, SAVE_DELAY_MS),
  );
};

const uniqueName = (base: string) => {
  const names = new Set(profilesStore.getState().profiles.map(({ name }) => name));
  if (!names.has(base)) return base;
  let counter = 2;
  while (names.has(`${base} ${counter}`)) counter += 1;
  return `${base} ${counter}`;
};

export const loadProfiles = async () => {
  try {
    const profiles = await api.listProfiles();
    profilesStore.setState((state) => ({
      ...state,
      loaded: true,
      profiles,
      selectedName: state.selectedName ?? profiles[0]?.name ?? null,
    }));
  } catch (error) {
    profilesStore.setState((state) => ({ ...state, loaded: true }));
    reportError(error);
  }
};

loadProfiles();

export const importConfig = async (content: string, filename: string) => {
  try {
    const profiles = await api.importConfig(content, filename);
    profilesStore.setState((state) => ({ ...state, profiles: [...state.profiles, ...profiles], selectedName: state.selectedName ?? profiles[0]?.name ?? null }));
    toast.info(`Imported ${profiles.length} ${profiles.length === 1 ? "profile" : "profiles"}`);
    return true;
  } catch (error) {
    reportError(error);
    return false;
  }
};

export const selectProfile = (name: string) =>
  profilesStore.setState((state) => ({ ...state, selectedName: name }));

const connectionEnabled = (name: string, connection: string) => {
  const bridge = bridgeStore.getState().bridges[name];
  return !!bridge?.running && !["disabled", "idle"].includes(selectConnection(bridge, connection).status);
};

const withEnabledFlags = (profile: Profile, enabledByName: Record<string, boolean>): Profile =>
  profileConnections(profile).reduce(
    (current, connection) =>
      replaceConnection(current, connection, { ...connection.config, enabled: enabledByName[connection.name] ?? false }),
    profile,
  );

const markConnectionStarting = (name: string, connection: string, enabled: boolean) =>
  bridgeStore.setState((state) => {
    const bridge = state.bridges[name];
    if (!bridge) return state;
    const current = selectConnection(bridge, connection);
    const next: ConnectionRuntime = enabled
      ? current.status === "idle" || current.status === "disabled"
        ? { status: "connecting", peers: [], detail: "" }
        : current
      : { status: "disabled", peers: [], detail: "" };
    return { bridges: { ...state.bridges, [name]: { ...bridge, connections: { ...bridge.connections, [connection]: next } } } };
  });

const trackPending = (key: string) => {
  pendingCounts.set(key, (pendingCounts.get(key) ?? 0) + 1);
  profilesStore.setState((state) => ({
    ...state,
    pendingConnections: state.pendingConnections.includes(key) ? state.pendingConnections : [...state.pendingConnections, key],
  }));
};

const releasePending = (key: string) => {
  const count = (pendingCounts.get(key) ?? 1) - 1;
  if (count > 0) return pendingCounts.set(key, count);
  pendingCounts.delete(key);
  profilesStore.setState((state) => ({
    ...state,
    pendingConnections: state.pendingConnections.filter((candidate) => candidate !== key),
  }));
};

const clearEdited = (key: string) =>
  profilesStore.setState((state) => ({
    ...state,
    editedConnections: state.editedConnections.filter((candidate) => candidate !== key),
  }));

const runConnectionAction = (name: string, connection: string, enabled: boolean) => {
  const key = `${name}:${connection}`;
  const previous = actions.get(name) ?? Promise.resolve();
  trackPending(key);
  const action = previous.catch(() => undefined).then(async () => {
    const profile = findProfile(name);
    if (!profile) return;
    const revision = revisions.get(key);
    const enabledByName = Object.fromEntries(
      profileConnections(profile).map((candidate) => [
        candidate.name,
        candidate.name === connection ? enabled : connectionEnabled(name, candidate.name),
      ]),
    );
    const anyEnabled = Object.values(enabledByName).some(Boolean);
    const wasRunning = isRunning(name);
    const next = withEnabledFlags(profile, enabledByName);
    try {
      if (!enabled && wasRunning) {
        await api.setConnectionEnabled(name, connection, false);
        pauseConnection(name, connection);
      }
      await persistNow(next);
      if (enabled) {
        resumeConnection(name, connection);
        if (!wasRunning) {
          markRunning(name);
          await api.startProfile(name);
        } else {
          await api.setConnectionEnabled(name, connection, true);
        }
      }
      markConnectionStarting(name, connection, enabled);
      const latest = findProfile(name);
      if (latest) replaceProfile(name, withEnabledFlags(latest, enabledByName));
      if (enabled && revisions.get(key) === revision && !editPauses.has(key)) clearEdited(key);
      if (!enabled && !anyEnabled && wasRunning) {
        await api.stopProfile(name);
        markStopped(name);
      }
    } catch (error) {
      if (!wasRunning) markStopped(name);
      else if (enabled) pauseConnection(name, connection);
      reportError(error);
    }
  });
  actions.set(name, action);
  void action.finally(() => {
    if (actions.get(name) === action) actions.delete(name);
    releasePending(key);
  });
  return action;
};

const sameConfig = (current: SideConfig, next: SideConfig) => {
  const currentFields = Object.entries(current);
  const nextFields = Object.entries(next);
  return (
    currentFields.length === nextFields.length &&
    currentFields.every(([key, value]) => nextFields.some(([nextKey, nextValue]) => key === nextKey && value === nextValue))
  );
};

export const updateConnection = (name: string, connectionName: string, config: SideConfig) => {
  const profile = findProfile(name);
  const connection = profile && findConnection(profile, connectionName);
  if (!profile || !connection || sameConfig(connection.config, config)) return;
  const key = `${name}:${connectionName}`;
  revisions.set(key, (revisions.get(key) ?? 0) + 1);
  replaceProfile(name, replaceConnection(profile, connection, config));
  profilesStore.setState((state) => ({
    ...state,
    editedConnections: state.editedConnections.includes(key) ? state.editedConnections : [...state.editedConnections, key],
  }));
  persistSoon(name);
  if ((connectionEnabled(name, connectionName) || actions.has(name)) && !editPauses.has(key)) {
    const pause = runConnectionAction(name, connectionName, false);
    editPauses.set(key, pause);
    void pause.finally(() => editPauses.delete(key));
  }
};

export const updateEndpoint = (name: string, connectionName: string, endpoint: Endpoint) => {
  const profile = findProfile(name);
  const connection = profile && findConnection(profile, connectionName);
  if (connection) updateConnection(name, connectionName, withEndpoint(connection.config, endpoint));
};

export const setConnectionEnabled = async (name: string, connection: string, enabled: boolean) => {
  if (profilesStore.getState().pendingConnections.some((key) => key.startsWith(`${name}:`))) return;
  await runConnectionAction(name, connection, enabled);
};

export const changeEndpointKind = (name: string, connectionName: string, kind: EndpointKind) => {
  const profile = findProfile(name);
  const connection = profile && findConnection(profile, connectionName);
  if (connection) updateEndpoint(name, connectionName, switchEndpointKind(connection.config, kind));
};

const persistProfileChange = async (name: string, next: Profile) => {
  const profile = findProfile(name);
  if (!profile) return false;
  replaceProfile(name, next);
  try {
    await persistNow(next);
    return true;
  } catch (error) {
    replaceProfile(name, profile);
    reportError(error);
    return false;
  }
};

export const addConnection = async (name: string, side: SideName) => {
  const profile = findProfile(name);
  if (!profile) return false;
  const endpoint = { ...defaultEndpoint("tcp-client"), enabled: false };
  const next = addedConnection(profile, side, endpoint);
  const added = sideConnections(next, side).at(-1);
  const running = isRunning(name);
  if (running && added) {
    try {
      await api.addRunningConnection(name, side, added.config);
    } catch (error) {
      reportError(error);
      return false;
    }
  }
  const persisted = await persistProfileChange(name, next);
  if (!persisted && running && added) {
    await api.removeRunningConnection(name, added.name).catch(() => undefined);
  }
  return persisted;
};

export const removeConnection = async (name: string, connectionName: string) => {
  const profile = findProfile(name);
  const connection = profile && findConnection(profile, connectionName);
  if (!profile || !connection) return false;
  if (sideConnections(profile, connection.side).length === 1) {
    toast.info(`Side ${connection.side} needs at least one connection`);
    return false;
  }
  if (isRunning(name)) {
    try {
      await api.removeRunningConnection(name, connectionName);
    } catch (error) {
      reportError(error);
      return false;
    }
    removeConnectionRuntime(name, connectionName);
  }
  clearEdited(`${name}:${connectionName}`);
  return persistProfileChange(name, removedConnection(profile, connection));
};

export const renameConnection = async (name: string, connectionName: string, nextName: string) => {
  const profile = findProfile(name);
  const connection = profile && findConnection(profile, connectionName);
  const trimmed = nextName.trim();
  if (!profile || !connection || trimmed === connectionName) return false;
  const problem = connectionNameError(profile, connection, trimmed);
  if (problem) {
    toast.error(problem);
    return false;
  }
  try {
    if (pendingSaves.has(name)) await persistNow(profile);
    const renamed = await api.renameConnection(name, connectionName, trimmed);
    renameConnectionRuntime(name, connectionName, trimmed);
    replaceProfile(name, renamed);
    profilesStore.setState((state) => ({
      ...state,
      editedConnections: state.editedConnections.map((key) =>
        key === `${name}:${connectionName}` ? `${name}:${trimmed}` : key,
      ),
    }));
    return true;
  } catch (error) {
    reportError(error);
    return false;
  }
};

export const saveWorkflows = async (name: string, workflows: Workflow[]) => {
  const profile = findProfile(name);
  if (!profile) return false;
  const next = { ...profile, workflows };
  replaceProfile(name, next);
  try {
    await persistNow(next);
    return true;
  } catch (error) {
    const latest = findProfile(name);
    if (latest) replaceProfile(name, { ...latest, workflows: profile.workflows });
    reportError(error);
    return false;
  }
};

export const renameProfile = async (name: string, nextName: string) => {
  const trimmed = nextName.trim();
  const profile = findProfile(name);
  if (!profile || trimmed === name) return false;
  if (!trimmed) { toast.error("Profile name cannot be empty"); return false; }
  if (findProfile(trimmed)) { toast.error("A profile with that name already exists"); return false; }
  if (isRunning(name)) {
    toast.info("Stop the bridge before renaming it");
    return false;
  }
  clearTimeout(pendingSaves.get(name));
  pendingSaves.delete(name);
  try {
    await persistNow({ ...profile, name: trimmed }, name);
    moveCamera(name, trimmed);
    moveConnectionModes(name, trimmed);
    profilesStore.setState((state) => ({
      ...state,
      profiles: state.profiles.map((candidate) =>
        candidate.name === name ? { ...candidate, name: trimmed } : candidate,
      ),
      selectedName: state.selectedName === name ? trimmed : state.selectedName,
    }));
    return true;
  } catch (error) {
    reportError(error);
    return false;
  }
};

const forgetViewState = (profileName: string) => {
  removeCamera(profileName);
  removeConnectionModes(profileName);
};

export const createProfile = async () => {
  const profile: Profile = {
    name: uniqueName("Untitled bridge"),
    a: [defaultEndpoint("tcp-server")],
    b: [defaultEndpoint("uart")],
  };
  forgetViewState(profile.name);
  try {
    await persistNow(profile);
    profilesStore.setState((state) => ({
      ...state,
      profiles: [...state.profiles, profile],
      selectedName: profile.name,
    }));
  } catch (error) {
    reportError(error);
  }
};

export const duplicateProfile = async (name: string) => {
  const profile = findProfile(name);
  if (!profile) return;
  const copy: Profile = { ...structuredClone(profile), name: uniqueName(`${name} copy`) };
  forgetViewState(copy.name);
  try {
    await persistNow(copy);
    profilesStore.setState((state) => {
      const index = state.profiles.findIndex((candidate) => candidate.name === name);
      const profiles = [...state.profiles];
      profiles.splice(index + 1, 0, copy);
      return { ...state, profiles, selectedName: copy.name };
    });
    toast.info(`Duplicated as “${copy.name}”, stopped`);
  } catch (error) {
    reportError(error);
  }
};

const restoreProfile = async (profile: Profile, index: number) => {
  try {
    await persistNow(profile);
    profilesStore.setState((state) => {
      const profiles = [...state.profiles];
      profiles.splice(index, 0, profile);
      return { ...state, profiles, selectedName: profile.name };
    });
  } catch (error) {
    reportError(error);
  }
};

export const deleteProfile = async (name: string) => {
  const { profiles } = profilesStore.getState();
  const index = profiles.findIndex((candidate) => candidate.name === name);
  const profile = profiles[index];
  if (!profile) return;
  try {
    await api.deleteProfile(name);
    markStopped(name);
    clearStale(name);
    removeCamera(name);
    removeConnectionModes(name);
    profilesStore.setState((state) => {
      const remaining = state.profiles.filter((candidate) => candidate.name !== name);
      return {
        ...state,
        profiles: remaining,
        selectedName: remaining[Math.min(index, remaining.length - 1)]?.name ?? null,
      };
    });
    toast.info(`Deleted “${name}”`, {
      duration: 5000,
      action: {
        label: "Undo",
        onClick: () => {
          restoreProfile(profile, index);
          return { title: "Restored", action: null };
        },
      },
    });
  } catch (error) {
    reportError(error);
  }
};

export const restartBridge = async (name: string) => {
  clearStale(name);
  markStopped(name);
  markRunning(name);
  try {
    await api.restartProfile(name);
    appendLocalRow(name, statusRow(null, "ok", "bridge restarted"));
  } catch (error) {
    markStopped(name);
    reportError(error);
  }
};
