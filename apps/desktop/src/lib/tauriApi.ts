import { invoke } from "@tauri-apps/api/core";

import { normalizeProfile } from "@/lib/connections";
import type {
  BridgeStatus,
  LoggingConfig,
  PayloadFormat,
  Profile,
  SideConfig,
  SerialPortInfo,
  SideName,
  Target,
  Workflow,
  WorkflowStatus,
} from "@/lib/types";

const normalizedProfiles = (profiles: Profile[]) => profiles.map(normalizeProfile);

export const listProfiles = () => invoke<Profile[]>("list_profiles").then(normalizedProfiles);

export const prepareConfigImport = (content: string, filename: string, existingNames: string[]) =>
  invoke<Profile[]>("prepare_config_import", { content, filename, existingNames }).then(normalizedProfiles);

export const importConfig = (content: string, filename: string) =>
  invoke<Profile[]>("import_config", { content, filename }).then(normalizedProfiles);

export const readConfigFile = (path: string) => invoke<string>("read_config_file", { path });

export const saveProfile = (previousName: string | null, profile: Profile) =>
  invoke<void>("save_profile", { previousName, profile: normalizeProfile(profile) });

export const renameConnection = (name: string, oldName: string, newName: string) =>
  invoke<Profile>("rename_connection", { name, oldName, newName }).then(normalizeProfile);

export const addRunningConnection = (name: string, side: SideName, config: SideConfig) =>
  invoke<void>("add_running_connection", { name, side, config });

export const removeRunningConnection = (name: string, connection: string) =>
  invoke<void>("remove_running_connection", { name, connection });

export const deleteProfile = (name: string) =>
  invoke<void>("delete_profile", { name });

export const startProfile = (name: string) =>
  invoke<void>("start_profile", { name });

export const stopProfile = (name: string) =>
  invoke<void>("stop_profile", { name });

export const restartProfile = (name: string) =>
  invoke<void>("restart_profile", { name });

export const setSideEnabled = (name: string, side: SideName, enabled: boolean) =>
  invoke<void>("set_side_enabled", { name, side, enabled });

export const setConnectionEnabled = (name: string, connection: string, enabled: boolean) =>
  invoke<void>("set_connection_enabled", { name, connection, enabled });

export const runningProfiles = () => invoke<string[]>("running_profiles");

export const bridgeStatus = () => invoke<BridgeStatus[]>("bridge_status");

export const inject = (
  name: string,
  target: Target,
  format: PayloadFormat,
  input: string,
) => invoke<void>("inject", { name, target, format, input });

export const listPorts = () => invoke<SerialPortInfo[]>("list_ports");

export const exportLog = (path: string, content: string) =>
  invoke<void>("export_log", { path, content });

export const previewPayload = (format: PayloadFormat, input: string) =>
  invoke<number[]>("preview_payload", { format, input });

export const getLoggingConfig = () => invoke<LoggingConfig>("get_logging_config");

export const saveLoggingConfig = (config: LoggingConfig) =>
  invoke<void>("save_logging_config", { config });

export const defaultLogDirectory = () => invoke<string>("default_log_directory");

export const startWorkflow = (name: string, workflow: string) =>
  invoke<void>("start_workflow", { name, workflow });

export const stopWorkflow = (name: string, workflow: string) =>
  invoke<void>("stop_workflow", { name, workflow });

export const runningWorkflows = () => invoke<WorkflowStatus[]>("running_workflows");

export const validateWorkflow = (workflow: Workflow) =>
  invoke<void>("validate_workflow", { workflow });
