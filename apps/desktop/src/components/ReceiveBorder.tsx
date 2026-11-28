import { useCallback, type FC } from "react";

import { attachReceiveActivity } from "@/lib/receiveActivity";

export type ReceiveBorderProps = {
  profileName: string;
  connection: string;
};

export const ReceiveBorder: FC<ReceiveBorderProps> = ({ profileName, connection }) => {
  const attach = useCallback(
    (element: HTMLDivElement | null) =>
      element ? attachReceiveActivity(element, profileName, connection) : undefined,
    [profileName, connection],
  );

  return <div ref={attach} aria-hidden="true" className="receive-border" />;
};
