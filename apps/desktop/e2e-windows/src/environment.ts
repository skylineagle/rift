import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const artifactsDirectory = resolve(process.env.RIFT_E2E_ARTIFACTS ?? "artifacts");
mkdirSync(artifactsDirectory, { recursive: true });

export const environment = {
  executablePath: required("RIFT_EXE"),
  artifactsDirectory,
  debugPort: Number(process.env.RIFT_E2E_DEBUG_PORT ?? 9222),
  sourceLabel: process.env.RIFT_E2E_SOURCE ?? "unknown",
  sourceVersion: process.env.RIFT_E2E_VERSION ?? "unknown",
  portA: Number(process.env.RIFT_E2E_PORT_A ?? 19100),
  portB: Number(process.env.RIFT_E2E_PORT_B ?? 19101),
};
