import { Handle } from "@xyflow/react"
import type { ComponentProps, FC } from "react"

import { cn } from "@/lib/utils"

export type BaseHandleProps = ComponentProps<typeof Handle>

export const BaseHandle: FC<BaseHandleProps> = ({ className, children, ...props }) => (
  <Handle
    {...props}
    className={cn("size-[11px] rounded-full border border-border bg-background transition", className)}
  >
    {children}
  </Handle>
)
