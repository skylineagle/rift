import type { Endpoint, Profile, SideConfig, SideConnections, SideName } from "@/lib/types";

export type Connection = {
  side: SideName;
  index: number;
  name: string;
  config: SideConfig;
};

const RESERVED_NAMES = ["a", "b", "both"];

export const connectionList = (connections: SideConnections): SideConfig[] =>
  Array.isArray(connections) ? connections : [connections];

export const defaultConnectionName = (side: SideName, index: number) =>
  `${side.toLowerCase()}${index + 1}`;

export const sideConnections = (profile: Profile, side: SideName): Connection[] =>
  connectionList(side === "A" ? profile.a : profile.b).map((config, index) => ({
    side,
    index,
    name: config.name?.trim() || defaultConnectionName(side, index),
    config,
  }));

export const profileConnections = (profile: Profile): Connection[] => [
  ...sideConnections(profile, "A"),
  ...sideConnections(profile, "B"),
];

export const findConnection = (profile: Profile, name: string) =>
  profileConnections(profile).find((connection) => connection.name === name);

export const normalizeProfile = (profile: Profile): Profile => ({
  ...profile,
  a: connectionList(profile.a),
  b: connectionList(profile.b),
});

export const withSideConnections = (profile: Profile, side: SideName, configs: SideConfig[]): Profile =>
  side === "A" ? { ...profile, a: configs } : { ...profile, b: configs };

export const replaceConnection = (profile: Profile, connection: Connection, config: SideConfig): Profile =>
  withSideConnections(
    profile,
    connection.side,
    sideConnections(profile, connection.side).map((candidate) =>
      candidate.index === connection.index ? config : candidate.config,
    ),
  );

export const withEndpoint = (config: SideConfig, endpoint: Endpoint): SideConfig =>
  config.name ? { ...endpoint, name: config.name } : endpoint;

export const uniqueConnectionName = (profile: Profile, side: SideName) => {
  const taken = new Set(profileConnections(profile).map((connection) => connection.name));
  let index = sideConnections(profile, side).length;
  while (taken.has(defaultConnectionName(side, index))) index += 1;
  return defaultConnectionName(side, index);
};

export const addedConnection = (profile: Profile, side: SideName, endpoint: Endpoint): Profile =>
  withSideConnections(profile, side, [
    ...sideConnections(profile, side).map((connection) => connection.config),
    { ...endpoint, name: uniqueConnectionName(profile, side) },
  ]);

export const removedConnection = (profile: Profile, connection: Connection): Profile =>
  withSideConnections(
    profile,
    connection.side,
    sideConnections(profile, connection.side)
      .filter((candidate) => candidate.index !== connection.index)
      .map((candidate) => ({ ...candidate.config, name: candidate.name })),
  );

export const connectionNameError = (profile: Profile, connection: Connection, name: string) => {
  const trimmed = name.trim();
  if (!trimmed) return "Connection name cannot be empty";
  if (RESERVED_NAMES.includes(trimmed.toLowerCase())) return `“${trimmed}” is reserved`;
  const clash = profileConnections(profile).some(
    (candidate) => candidate.name === trimmed && !(candidate.side === connection.side && candidate.index === connection.index),
  );
  return clash ? "A connection with that name already exists" : null;
};

export const targetOptions = (profile: Profile) => [
  { value: "A", label: "Side A" },
  { value: "Both", label: "Both sides" },
  { value: "B", label: "Side B" },
  ...profileConnections(profile).map((connection) => ({ value: connection.name, label: connection.name })),
];
