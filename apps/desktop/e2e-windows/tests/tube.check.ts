import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { setClientAnimations, brightnessRange, measureChangedPixels, type Region } from "../src/desktop.ts";
import { captureEvidence, recordFact, runStep, writeDiagnostics } from "../src/evidence.ts";
import { Worker } from "node:worker_threads";
import type { Totals } from "../src/loopback.ts";
import { RiftApp, SINK_CONNECTION, SOURCE_CONNECTION } from "../src/riftApp.ts";

const reduced = process.env.RIFT_MOTION === "reduced";
const FRAME_COUNT = 30;
const FRAME_INTERVAL_MS = 50;
const FLOW_SETTLE_MS = 3_500;
const MEASURE_MS = 1_500;
const MIN_BYTES_WHEN_FLOWING = 4_096;
const MIN_CHANGED_PIXELS_WHEN_MOVING = 40;
const MAX_CHANGED_PIXELS_WHEN_STILL = 4;

const app = new RiftApp();
let traffic: Worker;

const measureTraffic = () => new Promise<Totals>((resolve) => {
  traffic.once("message", resolve);
  traffic.postMessage(MEASURE_MS);
});
let tubeRegion: Region;

const settle = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const measureTube = async () => {
  await settle(FLOW_SETTLE_MS);
  tubeRegion = app.tubeRegion();
  const range = brightnessRange(tubeRegion);
  const changes = measureChangedPixels(tubeRegion, FRAME_COUNT, FRAME_INTERVAL_MS);
  return { range, framesChanged: changes.filter((count) => count > 0).length, averageChanged: sum(changes) / changes.length };
};

const assertFlow = (motion: Awaited<ReturnType<typeof measureTube>>) => {
  assert.ok(motion.range >= 35, `No visible particles: ${motion.range}`);
  assert.ok(motion.framesChanged >= 20, `Only ${motion.framesChanged} frame changes`);
  assert.ok(motion.averageChanged > MIN_CHANGED_PIXELS_WHEN_MOVING, `average changed pixels ${motion.averageChanged}`);
};

before(async () => {
  recordFact("startedAt", new Date().toISOString());
  const animations = setClientAnimations();
  recordFact("clientAnimations", animations);
  assert.equal(animations.after, !reduced);
  try {
    await app.launch();
    tubeRegion = app.tubeRegion();
    recordFact("tubeRegion", tubeRegion);
    assert.ok(tubeRegion.width >= 100, `Graph rendered too small: ${tubeRegion.width}px tube interior`);
  } catch (error) {
    captureEvidence(app, "startup-failure");
    writeDiagnostics();
    app.close();
    throw error;
  }
  traffic = new Worker(new URL("../src/trafficWorker.ts", import.meta.url));
});

after(() => {
  void traffic?.terminate();
  writeDiagnostics();
  app.close();
});

describe("rift tube on windows webview2", () => {
  test("start both connections and forward real loopback traffic", async () => {
    await runStep(app, "bridge-started", async () => {
      await app.clickButton(`Play ${SOURCE_CONNECTION}`);
      await app.waitForButton(`Pause ${SOURCE_CONNECTION}`);
      await app.clickButton(`Play ${SINK_CONNECTION}`);
      await app.waitForButton(`Pause ${SINK_CONNECTION}`);
      await settle(FLOW_SETTLE_MS);
      const moved = await measureTraffic();
      assert.ok(moved.atB > MIN_BYTES_WHEN_FLOWING, `A to B bytes ${moved.atB}`);
      assert.ok(moved.atA > MIN_BYTES_WHEN_FLOWING / 2, `B to A bytes ${moved.atA}`);
      const pauseRange = brightnessRange(await app.waitForButton("Pause source"));
      assert.ok(pauseRange >= 35, `Pause icon range ${pauseRange}`);
      return { moved, pauseRange };
    });
  });

  test("tube displays traffic according to the Windows motion preference", async () => {
    await runStep(app, "tube-moving", async () => {
      const motion = await measureTube();
      assertFlow(motion);
      return motion;
    });
  });

  test("pause source stops forwarding and freezes the tube", async () => {
    await runStep(app, "paused", async () => {
      await app.clickButton(`Pause ${SOURCE_CONNECTION}`);
      await app.waitForButton(`Play ${SOURCE_CONNECTION}`);
      await settle(FLOW_SETTLE_MS);
      const moved = await measureTraffic();
      const playRange = brightnessRange(await app.waitForButton("Play source"));
      assert.ok(playRange >= 35, `Play icon range ${playRange}`);
      assert.equal(moved.atB, 0, `bytes still reaching B: ${moved.atB}`);
      const motion = await measureTube();
      assert.ok(motion.averageChanged <= MAX_CHANGED_PIXELS_WHEN_STILL, `average changed pixels ${motion.averageChanged}`);
      return { moved, motion, playRange };
    });
  });

  test("play source resumes forwarding and the traffic display", async () => {
    await runStep(app, "resumed", async () => {
      await app.clickButton(`Play ${SOURCE_CONNECTION}`);
      await app.waitForButton(`Pause ${SOURCE_CONNECTION}`);
      await settle(FLOW_SETTLE_MS);
      const moved = await measureTraffic();
      assert.ok(moved.atB > MIN_BYTES_WHEN_FLOWING, `A to B bytes after resume ${moved.atB}`);
      const motion = await measureTube();
      assertFlow(motion);
      return { moved, motion };
    });
  });
});
