import type { Page } from "playwright-core";

import type { Rgb } from "./color.ts";

const TUBE_CANVAS = 'canvas[aria-hidden="true"]';

export type FrameSample = {
  opaquePixels: number;
  centroidX: number;
  fingerprint: number;
};

export type PaletteReading = {
  ab: Rgb;
  ba: Rgb;
  tube: Rgb;
  buttonBackground: Rgb;
  buttonBackgroundAlpha: number;
  buttonIcon: Rgb;
};

export const sampleFrames = (page: Page, frameCount: number) =>
  page.evaluate(
    ([selector, count]) =>
      new Promise<FrameSample[]>((resolve, reject) => {
        const canvas = document.querySelector<HTMLCanvasElement>(selector);
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return reject(new Error("tube canvas not found"));
        const samples: FrameSample[] = [];
        const capture = () => {
          const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
          let opaquePixels = 0;
          let weightedX = 0;
          let fingerprint = 0;
          for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
              const alpha = data[(y * width + x) * 4 + 3] ?? 0;
              if (alpha < 24) continue;
              opaquePixels += 1;
              weightedX += x;
              fingerprint = (fingerprint * 31 + x * 7 + y * 13 + alpha) >>> 0;
            }
          }
          samples.push({ opaquePixels, centroidX: opaquePixels ? weightedX / opaquePixels : -1, fingerprint });
          if (samples.length >= count) return resolve(samples);
          requestAnimationFrame(capture);
        };
        requestAnimationFrame(capture);
      }),
    [TUBE_CANVAS, frameCount] as const,
  );

export const readPalette = (page: Page, buttonLabel: string) =>
  page.evaluate(
    ([label]) => {
      const surface = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (!surface) throw new Error("2d context unavailable");
      const resolve = (value: string): [number, number, number] => {
        surface.clearRect(0, 0, 1, 1);
        surface.fillStyle = "#000";
        surface.fillStyle = value;
        surface.fillRect(0, 0, 1, 1);
        const [red = 0, green = 0, blue = 0] = surface.getImageData(0, 0, 1, 1).data;
        return [red, green, blue];
      };
      const alphaOf = (value: string) => {
        surface.clearRect(0, 0, 1, 1);
        surface.fillStyle = "#000";
        surface.fillStyle = value;
        surface.fillRect(0, 0, 1, 1);
        return (surface.getImageData(0, 0, 1, 1).data[3] ?? 255) / 255;
      };
      const root = getComputedStyle(document.documentElement);
      const tube = document.querySelector('canvas[aria-hidden="true"]')?.parentElement;
      const button = document.querySelector(`button[aria-label="${label}"]`);
      if (!tube || !button) throw new Error("tube or toggle button not found");
      return {
        ab: resolve(root.getPropertyValue("--ab").trim()),
        ba: resolve(root.getPropertyValue("--ba").trim()),
        tube: resolve(getComputedStyle(tube).backgroundColor),
        buttonBackground: resolve(getComputedStyle(button).backgroundColor),
        buttonBackgroundAlpha: alphaOf(getComputedStyle(button).backgroundColor),
        buttonIcon: resolve(getComputedStyle(button).color),
      };
    },
    [buttonLabel] as const,
  );

export const readMotionState = (page: Page) =>
  page.evaluate(() => ({
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    userAgent: navigator.userAgent,
    devicePixelRatio,
    viewport: `${innerWidth}x${innerHeight}`,
    colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  }));
