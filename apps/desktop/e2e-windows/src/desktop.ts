import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(new URL("./desktop.ps1", import.meta.url));
const COMMAND_TIMEOUT_MS = 60_000;

export type UiElement = {
  depth: number;
  controlType: string;
  name: string;
  automationId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  enabled: boolean;
  offscreen: boolean;
};

export type Region = { x: number; y: number; width: number; height: number };

type ScriptArguments = Record<string, string | number>;

const runDesktopScript = <Result>(action: string, scriptArguments: ScriptArguments = {}): Result => {
  const flags = Object.entries(scriptArguments).flatMap(([key, value]) => [`-${key}`, String(value)]);
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT_PATH, "-Action", action, ...flags],
    { encoding: "utf8", timeout: COMMAND_TIMEOUT_MS },
  );
  if (result.status !== 0) throw new Error(`desktop ${action} failed: ${result.stderr || result.stdout || result.error?.message}`);
  return JSON.parse(result.stdout) as Result;
};

export const enableClientAnimations = () =>
  runDesktopScript<{ before: boolean; after: boolean }>("enable-animations");

export const readUiTree = (processId: number) => runDesktopScript<UiElement[]>("tree", { ProcessId: processId });

export const clickScreenPoint = (x: number, y: number) => runDesktopScript("click", { X: Math.round(x), Y: Math.round(y) });

export const captureScreen = (path: string) => runDesktopScript("screenshot", { Path: path });

export const captureRegion = (path: string, region: Region) =>
  runDesktopScript("region", { Path: path, X: region.x, Y: region.y, Width: region.width, Height: region.height });

export const measureChangedPixels = (region: Region, frames: number, intervalMs: number) =>
  runDesktopScript<number[]>("changes", {
    X: region.x,
    Y: region.y,
    Width: region.width,
    Height: region.height,
    Frames: frames,
    IntervalMs: intervalMs,
  });

export const formatUiTree = (elements: UiElement[]) =>
  elements
    .map(
      (element) =>
        `${"  ".repeat(element.depth)}${element.controlType} "${element.name}" id=${element.automationId} [${element.x},${element.y} ${element.width}x${element.height}]${element.enabled ? "" : " disabled"}${element.offscreen ? " offscreen" : ""}`,
    )
    .join("\n");

export const iconRange = ({ x, y, width, height }: Region) =>
  runDesktopScript<number>("contrast", { X: x, Y: y, Width: width, Height: height });
