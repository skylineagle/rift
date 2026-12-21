import {
  Controls,
  type FitViewOptions,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useInternalNodes,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
  type Viewport,
} from "@xyflow/react";
import { useCallback, useMemo, type FC } from "react";

import { AddConnectionNode } from "@/components/AddConnectionNode";
import { ConnectionNode } from "@/components/ConnectionNode";
import { FeederEdge } from "@/components/FeederEdge";
import { RiftTubeNode } from "@/components/RiftTubeNode";
import { SideModeSwitch } from "@/components/SideModeSwitch";
import { useConnectionMode } from "@/hooks/useConnectionMode";
import {
  TUBE_ID,
  addNodeId,
  buildBridgeGraph,
  connectionNodeId,
  type NodeMeasurements,
} from "@/lib/bridgeGraph";
import { profileConnections } from "@/lib/connections";
import type { Profile } from "@/lib/types";
import { readCamera, saveCamera } from "@/stores/cameraStore";

export type BridgeSectionProps = { profile: Profile };

const NODE_TYPES: NodeTypes = {
  connection: ConnectionNode,
  add: AddConnectionNode,
  tube: RiftTubeNode,
};

const EDGE_TYPES: EdgeTypes = { feeder: FeederEdge };

const FIT_VIEW_OPTIONS: FitViewOptions = { padding: { x: "8%", y: "6%" }, maxZoom: 0.9 };

const canvasNodeIds = (profile: Profile) => [
  ...profileConnections(profile).map((connection) => connectionNodeId(connection.side, connection.index)),
  addNodeId("A"),
  addNodeId("B"),
  TUBE_ID,
];

const parseMeasurements = (key: string): NodeMeasurements =>
  Object.fromEntries(
    key
      .split(",")
      .filter(Boolean)
      .map((entry) => {
        const [id, size] = entry.split("=");
        const [width, height] = size.split("x").map(Number);
        return [id, { width, height }];
      }),
  );

const BridgeCanvas: FC<BridgeSectionProps> = ({ profile }) => {
  const savedCamera = useMemo(() => readCamera(profile.name), [profile.name]);
  const ids = useMemo(() => canvasNodeIds(profile), [profile]);
  const measuredNodes = useInternalNodes(ids);
  const measurementsKey = measuredNodes
    .filter((node) => node.measured.width && node.measured.height)
    .map((node) => `${node.id}=${Math.round(node.measured.width ?? 0)}x${Math.round(node.measured.height ?? 0)}`)
    .join(",");
  const { fitView } = useReactFlow();
  const allMeasured = measuredNodes.length === ids.length && measuredNodes.every((node) => node.measured.width && node.measured.height);
  const fitWhenSettled = useCallback(() => {
    if (!allMeasured || readCamera(profile.name)) return;
    const frame = requestAnimationFrame(() => {
      if (!readCamera(profile.name)) void fitView(FIT_VIEW_OPTIONS);
    });
    return () => cancelAnimationFrame(frame);
  }, [allMeasured, measurementsKey, fitView, profile.name]);
  const modeA = useConnectionMode(profile.name, "A");
  const modeB = useConnectionMode(profile.name, "B");
  const graph = useMemo(
    () => buildBridgeGraph(profile, parseMeasurements(measurementsKey), { A: modeA, B: modeB }),
    [profile, measurementsKey, modeA, modeB],
  );
  return (
    <div ref={fitWhenSettled} className="size-full">
      <ReactFlow
        nodes={graph.nodes}
        edges={graph.edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        defaultViewport={savedCamera}
        onMoveEnd={(_event, camera: Viewport) => saveCamera(profile.name, camera)}
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.2}
        nodesDraggable={false}
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
        className="rounded-xl border border-border bg-card/40"
      >
        <Controls showInteractive={false} fitViewOptions={FIT_VIEW_OPTIONS} />
        <Panel position="top-left">
          <SideModeSwitch profileName={profile.name} side="A" />
        </Panel>
        <Panel position="top-right">
          <SideModeSwitch profileName={profile.name} side="B" />
        </Panel>
      </ReactFlow>
    </div>
  );
};

export const BridgeSection: FC<BridgeSectionProps> = ({ profile }) => (
  <div className="h-full min-h-[320px] px-3.5 pt-1.5 pb-3.5">
    <ReactFlowProvider key={profile.name}>
      <BridgeCanvas profile={profile} />
    </ReactFlowProvider>
  </div>
);
