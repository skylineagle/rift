import type { FC } from "react";

import { observeToastCode } from "@/lib/formatToastCode";

const attachObserver = (marker: HTMLSpanElement | null) =>
  marker ? observeToastCode() : undefined;

export const ToastCodeFormatter: FC = () => <span ref={attachObserver} hidden />;
