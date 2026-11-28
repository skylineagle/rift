import { BaseEdge, getBezierPath, type EdgeProps } from "@xyflow/react";
import { useCallback, type FC } from "react";

import { useConnectionActive } from "@/hooks/useBridge";
import type { FeederFlowEdge } from "@/lib/bridgeGraph";
import { attachEdgeParticles } from "@/lib/edgeParticles";

export type FeederEdgeProps = EdgeProps<FeederFlowEdge>;

const ACTIVE_STYLES = {
  A: { stroke: "var(--ab)", strokeWidth: 2, opacity: 0.55 },
  B: { stroke: "var(--ba)", strokeWidth: 2, opacity: 0.55 },
};
const DISABLED_STYLE = { stroke: "var(--fg-3)", strokeWidth: 1.5, strokeDasharray: "5 5", opacity: 0.5 };

export const FeederEdge: FC<FeederEdgeProps> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}) => {
  const profileName = data?.profileName ?? "";
  const side = data?.side ?? "A";
  const connection = data?.connection ?? "";
  const active = useConnectionActive(profileName, connection);
  const [path] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const attach = useCallback(
    (group: SVGGElement | null) =>
      group ? attachEdgeParticles(group, profileName, side, connection) : undefined,
    [profileName, side, connection],
  );

  return (
    <>
      <BaseEdge id={id} path={path} style={active ? ACTIVE_STYLES[side] : DISABLED_STYLE} />
      <g ref={attach} aria-hidden="true" pointerEvents="none">
        <path d={path} fill="none" stroke="none" />
      </g>
    </>
  );
};
