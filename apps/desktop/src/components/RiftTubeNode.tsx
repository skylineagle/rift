import { Position, type NodeProps } from "@xyflow/react";
import { useCallback, type FC } from "react";

import { RiftTubeRates } from "@/components/RiftTubeRates";
import { BaseHandle } from "@/components/ui/base-handle";
import { TUBE_INPUT, TUBE_OUTPUT, type RiftTubeFlowNode } from "@/lib/bridgeGraph";
import { attachParticleStream } from "@/lib/particleStream";

export type RiftTubeNodeProps = NodeProps<RiftTubeFlowNode>;

const HIDDEN_HANDLE = "pointer-events-none size-1 border-0 bg-transparent opacity-0";

export const RiftTubeNode: FC<RiftTubeNodeProps> = ({ data }) => {
  const { profileName } = data;
  const attach = useCallback(
    (canvas: HTMLCanvasElement | null) =>
      canvas ? attachParticleStream(canvas, profileName) : undefined,
    [profileName],
  );

  return (
    <div className="flex w-[280px] flex-col items-stretch gap-2">
      <div className="relative h-12">
        <div className="absolute inset-y-0 inset-x-3 overflow-hidden border-y border-border bg-surface-3">
          <canvas ref={attach} aria-hidden="true" className="absolute inset-0 block size-full" />
        </div>
        <div aria-hidden="true" className="absolute inset-y-0 left-0 w-6 rounded-[50%] border border-border bg-line-2" />
        <div aria-hidden="true" className="absolute inset-y-0 right-0 w-6 rounded-[50%] border border-border bg-line-2" />
        <BaseHandle id={TUBE_INPUT} type="target" position={Position.Left} className={HIDDEN_HANDLE} isConnectable={false} />
        <BaseHandle id={TUBE_OUTPUT} type="source" position={Position.Right} className={HIDDEN_HANDLE} isConnectable={false} />
      </div>
      <RiftTubeRates profileName={profileName} />
    </div>
  );
};
