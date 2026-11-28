import type { Viewport } from "@xyflow/react";

const STORAGE_KEY = "rift-bridge-cameras";

type Cameras = Record<string, Viewport>;

const isViewport = (value: unknown): value is Viewport =>
  typeof value === "object" &&
  value !== null &&
  "x" in value &&
  "y" in value &&
  "zoom" in value &&
  [value.x, value.y, value.zoom].every((entry) => typeof entry === "number" && Number.isFinite(entry));

const readCameras = (): Cameras => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof stored !== "object" || stored === null) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, camera]) => isViewport(camera)));
  } catch {
    return {};
  }
};

const writeCameras = (cameras: Cameras) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cameras));
  } catch {
    return;
  }
};

export const readCamera = (profileName: string): Viewport | undefined => readCameras()[profileName];

export const saveCamera = (profileName: string, camera: Viewport) =>
  writeCameras({ ...readCameras(), [profileName]: camera });

export const removeCamera = (profileName: string) => {
  const { [profileName]: removed, ...rest } = readCameras();
  if (removed) writeCameras(rest);
};

export const moveCamera = (previousName: string, nextName: string) => {
  const camera = readCameras()[previousName];
  if (!camera) return;
  removeCamera(previousName);
  saveCamera(nextName, camera);
};
