import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "playwright-core";

import { environment } from "./environment.ts";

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

export const captureScreenshot = (page: Page, name: string) =>
  page.screenshot({ path: join(environment.artifactsDirectory, `${name}.png`) }).catch(() => undefined);

export const runStep = async (page: Page, name: string, body: () => Promise<unknown>) => {
  const record: StepRecord = { name, passed: false };
  steps.push(record);
  try {
    record.details = await body();
    record.passed = true;
  } catch (error) {
    record.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    await captureScreenshot(page, `${String(steps.length).padStart(2, "0")}-${name}`);
    writeDiagnostics();
  }
};
