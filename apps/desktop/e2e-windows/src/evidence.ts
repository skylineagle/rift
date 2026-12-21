import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { captureScreen, formatUiTree } from "./desktop.ts";
import { environment } from "./environment.ts";
import type { RiftApp } from "./riftApp.ts";

type StepRecord = { name: string; passed: boolean; error?: string; details?: unknown };

const steps: StepRecord[] = [];
const facts: Record<string, unknown> = {
  source: environment.sourceLabel,
  version: environment.sourceVersion,
  executablePath: environment.executablePath,
  platform: process.platform,
  node: process.version,
};

export const recordFact = (key: string, value: unknown) => {
  facts[key] = value;
};

export const writeDiagnostics = () =>
  writeFileSync(join(environment.artifactsDirectory, "diagnostics.json"), JSON.stringify({ ...facts, steps }, null, 2));

export const captureEvidence = (app: RiftApp, name: string) => {
  const base = join(environment.artifactsDirectory, name);
  try {
    captureScreen(`${base}.png`);
  } catch (error) {
    recordFact(`${name}-screenshot-error`, String(error));
  }
  try {
    writeFileSync(`${base}.uia.txt`, formatUiTree(app.readTree()));
  } catch (error) {
    recordFact(`${name}-uia-error`, String(error));
  }
};

export const runStep = async (app: RiftApp, name: string, body: () => Promise<unknown>) => {
  const record: StepRecord = { name, passed: false };
  steps.push(record);
  try {
    record.details = await body();
    record.passed = true;
  } catch (error) {
    record.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    captureEvidence(app, `${String(steps.length).padStart(2, "0")}-${name}`);
    writeDiagnostics();
  }
};
