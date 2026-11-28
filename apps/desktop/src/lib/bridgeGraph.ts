import type { Edge, Node } from "@xyflow/react";

import { sideConnections } from "@/lib/connections";
import type { Profile, SideName } from "@/lib/types";
import type { ConnectionMode } from "@/stores/connectionModeStore";

export type ConnectionNodeData = { profileName: string; side: SideName; index: number };
export type AddConnectionNodeData = { profileName: string; side: SideName };
export type RiftTubeNodeData = { profileName: string };
export type FeederEdgeData = { profileName: string; side: SideName; connection: string };

export type ConnectionFlowNode = Node<ConnectionNodeData, "connection">;
export type AddConnectionFlowNode = Node<AddConnectionNodeData, "add">;
export type RiftTubeFlowNode = Node<RiftTubeNodeData, "tube">;
export type FeederFlowEdge = Edge<FeederEdgeData, "feeder">;
export type BridgeFlowNode = ConnectionFlowNode | AddConnectionFlowNode | RiftTubeFlowNode;

export const TUBE_ID = "tube";
export const TUBE_INPUT = "in";
export const TUBE_OUTPUT = "out";

export type NodeMeasurement = { width: number; height: number };
export type NodeMeasurements = Record<string, NodeMeasurement>;
export type ConnectionModes = Record<SideName, ConnectionMode>;

export const NODE_WIDTH = 400;
const ESTIMATED_HEIGHTS: Record<ConnectionMode, number> = { expanded: 330, compact: 60 };
const ADD_HEIGHT = 32;
const ROW_GAP = 20;
const TUBE_WIDTH = 280;
const TUBE_HEIGHT = 80;
const FEEDER_SPAN = 110;

export const connectionNodeId = (side: SideName, index: number) => `${side}:${index}`;
export const addNodeId = (side: SideName) => `${side}:add`;

const measuredOf = (measurements: NodeMeasurements, id: string) =>
  measurements[id] ? { measured: measurements[id] } : {};

const connectionHeight = (layout: Layout, side: SideName, index: number) =>
  layout.measurements[connectionNodeId(side, index)]?.height ?? ESTIMATED_HEIGHTS[layout.modes[side]];

type Layout = { measurements: NodeMeasurements; modes: ConnectionModes };

const connectionTops = (heights: Layout, side: SideName, count: number) => {
  const tops: number[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    tops.push(cursor);
    cursor += connectionHeight(heights, side, index) + ROW_GAP;
  }
  return { tops, end: cursor };
};

const columnHeight = (heights: Layout, side: SideName, count: number) =>
  connectionTops(heights, side, count).end + ADD_HEIGHT;

const columnX = (side: SideName) =>
  side === "A" ? 0 : NODE_WIDTH + FEEDER_SPAN + TUBE_WIDTH + FEEDER_SPAN;

const columnNodes = (
  profile: Profile,
  side: SideName,
  totalHeight: number,
  heights: Layout,
): BridgeFlowNode[] => {
  const connections = sideConnections(profile, side);
  const { tops, end } = connectionTops(heights, side, connections.length);
  const top = (totalHeight - columnHeight(heights, side, connections.length)) / 2;
  const x = columnX(side);
  const connectionNodes = connections.map<ConnectionFlowNode>((connection) => ({
    id: connectionNodeId(side, connection.index),
    type: "connection",
    position: { x, y: top + tops[connection.index] },
    data: { profileName: profile.name, side, index: connection.index },
    initialWidth: NODE_WIDTH,
    initialHeight: connectionHeight(heights, side, connection.index),
    ...measuredOf(heights.measurements, connectionNodeId(side, connection.index)),
    draggable: false,
  }));
  const addNode: AddConnectionFlowNode = {
    id: addNodeId(side),
    type: "add",
    position: { x, y: top + end },
    data: { profileName: profile.name, side },
    initialWidth: NODE_WIDTH,
    initialHeight: ADD_HEIGHT,
    ...measuredOf(heights.measurements, addNodeId(side)),
    draggable: false,
  };
  return [...connectionNodes, addNode];
};

const feederEdges = (profile: Profile): FeederFlowEdge[] =>
  (["A", "B"] as const).flatMap((side) =>
    sideConnections(profile, side).map<FeederFlowEdge>((connection) => ({
      id: `feeder:${side}:${connection.index}`,
      type: "feeder",
      source: side === "A" ? connectionNodeId("A", connection.index) : TUBE_ID,
      sourceHandle: side === "A" ? undefined : TUBE_OUTPUT,
      target: side === "A" ? TUBE_ID : connectionNodeId("B", connection.index),
      targetHandle: side === "A" ? TUBE_INPUT : undefined,
      data: { profileName: profile.name, side, connection: connection.name },
      selectable: false,
      focusable: false,
    })),
  );

export const buildBridgeGraph = (
  profile: Profile,
  measurements: NodeMeasurements,
  modes: ConnectionModes,
) => {
  const heights: Layout = { measurements, modes };
  const totalHeight = Math.max(
    columnHeight(heights, "A", sideConnections(profile, "A").length),
    columnHeight(heights, "B", sideConnections(profile, "B").length),
    TUBE_HEIGHT,
  );
  const tube: RiftTubeFlowNode = {
    id: TUBE_ID,
    type: "tube",
    position: { x: NODE_WIDTH + FEEDER_SPAN, y: (totalHeight - TUBE_HEIGHT) / 2 },
    data: { profileName: profile.name },
    initialWidth: TUBE_WIDTH,
    initialHeight: TUBE_HEIGHT,
    ...measuredOf(measurements, TUBE_ID),
    draggable: false,
  };
  const nodes: BridgeFlowNode[] = [
    ...columnNodes(profile, "A", totalHeight, heights),
    tube,
    ...columnNodes(profile, "B", totalHeight, heights),
  ];
  return { nodes, edges: feederEdges(profile) };
};
