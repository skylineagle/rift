import type { FC } from "react";

import { SelectField } from "@/components/SelectField";
import { useSelectedProfile } from "@/hooks/useProfiles";
import { targetOptions } from "@/lib/connections";
import type { Target } from "@/lib/types";

export type TargetSelectProps = {
  value: Target;
  onValueChange: (target: Target) => void;
  ariaLabel: string;
};

export const TargetSelect: FC<TargetSelectProps> = ({ value, onValueChange, ariaLabel }) => {
  const profile = useSelectedProfile();
  const options = profile ? targetOptions(profile) : [];
  const known = options.some((option) => option.value === value);
  return (
    <SelectField
      ariaLabel={ariaLabel}
      className="w-[104px] flex-none"
      value={value}
      options={known ? options : [...options, { value, label: value }]}
      onValueChange={onValueChange}
    />
  );
};
