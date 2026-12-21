import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Page } from "playwright-core";

import { compositeOver, contrastRatio } from "../src/color.ts";
import { environment } from "../src/environment.ts";
import { recordFact, runStep, writeDiagnostics } from "../src/evidence.ts";
import { LoopbackTraffic } from "../src/loopback.ts";
import { PROFILE_NAME, RiftApp, SINK_CONNECTION, SOURCE_CONNECTION } from "../src/riftApp.ts";
import { readMotionState, readPalette, sampleFrames, type FrameSample } from "../src/tubeProbe.ts";

const FRAME_COUNT = 45;
const MIN_UI_CONTRAST = 3;
const FLOW_SETTLE_MS = 3_500;
const MEASURE_MS = 1_500;
const MIN_BYTES_WHEN_FLOWING = 4_096;

const app = new RiftApp();
const traffic = new LoopbackTraffic(environment.portA, environment.portB);
let page: Page;

const distinct = (samples: FrameSample[], pick: (sample: FrameSample) => number) =>
  new Set(samples.map(pick)).size;

const toggle = (verb: "Play" | "Pause", connection: string) =>
  page.getByRole("button", { name: `${verb} ${connection}` }).first();

const settle = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

const sampleSettled = async (frames: number) => {
  await settle(FLOW_SETTLE_MS);
  return sampleFrames(page, frames);
};

const startBridge = async () => {
  await page.getByText(PROFILE_NAME, { exact: true }).first().click();
  await toggle("Play", SOURCE_CONNECTION).click();
  await toggle("Pause", SOURCE_CONNECTION).waitFor();
  await toggle("Play", SINK_CONNECTION).click();
  await toggle("Pause", SINK_CONNECTION).waitFor();
};

before(async () => {
  recordFact("startedAt", new Date().toISOString());
  page = await app.launch();
  await page.waitForLoadState("domcontentloaded");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  recordFact("engine", app.version);
  recordFact("motion", await readMotionState(page));
  traffic.start();
});

after(async () => {
  traffic.stop();
  writeDiagnostics();
  await app.close();
});

describe("rift tube on windows webview2", () => {
  test("start both connections and forward real loopback traffic", async () => {
    await runStep(page, "bridge-started", async () => {
      await startBridge();
      await settle(FLOW_SETTLE_MS);
      const moved = await traffic.measure(MEASURE_MS);
      assert.ok(moved.atB > MIN_BYTES_WHEN_FLOWING, `A to B bytes ${moved.atB}`);
      assert.ok(moved.atA > MIN_BYTES_WHEN_FLOWING / 2, `B to A bytes ${moved.atA}`);
      return moved;
    });
  });

  test("tube particles move across frames with motion allowed", async () => {
    await runStep(page, "tube-moving", async () => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      recordFact("motionAllowed", await readMotionState(page));
      const samples = await sampleSettled(FRAME_COUNT);
      const drawn = samples.filter((sample) => sample.opaquePixels > 0).length;
      const summary = {
        framesWithParticles: drawn,
        distinctFingerprints: distinct(samples, (sample) => sample.fingerprint),
        distinctCentroids: distinct(samples, (sample) => Math.round(sample.centroidX)),
        peakOpaquePixels: Math.max(...samples.map((sample) => sample.opaquePixels)),
      };
      assert.ok(drawn > FRAME_COUNT * 0.9, `particles drawn in ${drawn}/${FRAME_COUNT} frames`);
      assert.ok(summary.distinctFingerprints > FRAME_COUNT / 3, `fingerprints ${summary.distinctFingerprints}`);
      assert.ok(summary.distinctCentroids > 5, `centroids ${summary.distinctCentroids}`);
      return summary;
    });
  });

  test("tube and toggle keep readable contrast", async () => {
    await runStep(page, "contrast", async () => {
      const palette = await readPalette(page, `Pause ${SOURCE_CONNECTION}`);
      const ratios = {
        ab: contrastRatio(palette.ab, palette.tube),
        ba: contrastRatio(palette.ba, palette.tube),
        toggleIcon: contrastRatio(palette.buttonIcon, compositeOver(palette.buttonBackground, palette.buttonBackgroundAlpha, palette.tube)),
      };
      recordFact("palette", { palette, ratios });
      assert.ok(ratios.ab >= MIN_UI_CONTRAST, `A to B particles ${ratios.ab.toFixed(2)}`);
      assert.ok(ratios.ba >= MIN_UI_CONTRAST, `B to A particles ${ratios.ba.toFixed(2)}`);
      assert.ok(ratios.toggleIcon >= MIN_UI_CONTRAST, `toggle icon ${ratios.toggleIcon.toFixed(2)}`);
      return ratios;
    });
  });

  test("reduced motion shows static dots instead of travelling particles", async () => {
    await runStep(page, "tube-reduced-motion", async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      recordFact("motionReduced", await readMotionState(page));
      const samples = await sampleSettled(FRAME_COUNT);
      const summary = {
        framesWithDots: samples.filter((sample) => sample.opaquePixels > 0).length,
        distinctFingerprints: distinct(samples, (sample) => sample.fingerprint),
      };
      assert.ok(summary.framesWithDots > FRAME_COUNT * 0.9, `dots drawn in ${summary.framesWithDots} frames`);
      assert.ok(summary.distinctFingerprints <= 4, `dots changed ${summary.distinctFingerprints} times`);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      return summary;
    });
  });

  test("pause button stops forwarding and empties the tube", async () => {
    await runStep(page, "paused", async () => {
      await toggle("Pause", SOURCE_CONNECTION).click();
      await toggle("Play", SOURCE_CONNECTION).waitFor();
      assert.equal(await toggle("Play", SOURCE_CONNECTION).getAttribute("aria-pressed"), "false");
      await settle(FLOW_SETTLE_MS);
      const moved = await traffic.measure(MEASURE_MS);
      assert.equal(moved.atB, 0, `bytes still reaching B: ${moved.atB}`);
      const samples = await sampleFrames(page, FRAME_COUNT);
      const dirty = samples.filter((sample) => sample.opaquePixels > 0).length;
      assert.equal(dirty, 0, `${dirty} frames still show particles`);
      return moved;
    });
  });

  test("play button resumes forwarding and particles", async () => {
    await runStep(page, "resumed", async () => {
      await toggle("Play", SOURCE_CONNECTION).click();
      await toggle("Pause", SOURCE_CONNECTION).waitFor();
      assert.equal(await toggle("Pause", SOURCE_CONNECTION).getAttribute("aria-pressed"), "true");
      await settle(FLOW_SETTLE_MS);
      const moved = await traffic.measure(MEASURE_MS);
      assert.ok(moved.atB > MIN_BYTES_WHEN_FLOWING, `A to B bytes after resume ${moved.atB}`);
      const samples = await sampleFrames(page, FRAME_COUNT);
      const drawn = samples.filter((sample) => sample.opaquePixels > 0).length;
      assert.ok(drawn > FRAME_COUNT * 0.9, `particles drawn in ${drawn} frames`);
      return { moved, drawn };
    });
  });
});
