import { useState, type FC } from "react";

import { Input } from "@/components/ui/input";
import { renameConnection } from "@/stores/profilesStore";

export type ConnectionNameFieldProps = { profileName: string; connection: string };

export const ConnectionNameField: FC<ConnectionNameFieldProps> = ({ profileName, connection }) => {
  const [draft, setDraft] = useState(connection);

  const commit = async () => {
    const renamed = await renameConnection(profileName, connection, draft);
    if (!renamed) setDraft(connection);
  };

  return (
    <Input
      aria-label="Connection name"
      className="h-6 min-w-0 flex-1 px-1.5 font-mono text-[11px]"
      value={draft}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
    />
  );
};
