import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { enableClientAnimations, measureChangedPixels, type Region } from "../src/desktop.ts";
import { environment } from "../src/environment.ts";
import { captureEvidence, recordFact, runStep, writeDiagnostics } from "../src/evidence.ts";
import { LoopbackTraffic } from "../src/loopback.ts";
import { RiftApp, SINK_CONNECTION, SOURCE_CONNECTION } from "../src/riftApp.ts";

const FRAME_COUNT = 30;
const FRAME_INTERVAL_MS = 50;
const FLOW_SETTLE_MS = 3_500;
const MEASURE_MS = 1_500;
const MIN_BYTES_WHEN_FLOWING = 4_096;
const MIN_CHANGED_PIXELS_WHEN_MOVING = 40;
const MAX_CHANGED_PIXELS_WHEN_STILL = 4;

const app = new RiftApp();
const traffic = new LoopbackTraffic(environment.portA, environment.portB);
let tubeRegion: Region;

const settle = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const measureTube = async () => {
  await settle(FLOW_SETTLE_MS);
  const changes = measureChangedPixels(tubeRegion, FRAME_COUNT, FRAME_INTERVAL_MS);
  return { framesChanged: changes.filter((count) => count > 0).length, averageChanged: sum(changes) / changes.length };
};

before(async () => {
  recordFact("startedAt", new Date().toISOString());
  recordFact("clientAnimations", enableClientAnimations());
  try {
    await app.launch();
    tubeRegion = await app.tubeRegion();
    recordFact("tubeRegion", tubeRegion);
  } catch (error) {
    captureEvidence(app, "startup-failure");
    writeDiagnostics();
    app.close();
    throw error;
  }
  traffic.start();
});

after(() => {
  traffic.stop();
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
      const moved = await traffic.measure(MEASURE_MS);
      assert.ok(moved.atB > MIN_BYTES_WHEN_FLOWING, `A to B bytes ${moved.atB}`);
      assert.ok(moved.atA > MIN_BYTES_WHEN_FLOWING / 2, `B to A bytes ${moved.atA}`);
      return moved;
    });
  });

  test("tube pixels change on screen while traffic flows", async () => {
    await runStep(app, "tube-moving", async () => {
      const motion = await measureTube();
      assert.ok(motion.averageChanged > MIN_CHANGED_PIXELS_WHEN_MOVING, `average changed pixels ${motion.averageChanged}`);
      return motion;
    });
  });

  test("pause source stops forwarding and freezes the tube", async () => {
    await runStep(app, "paused", async () => {
      await app.clickButton(`Pause ${SOURCE_CONNECTION}`);
      await app.waitForButton(`Play ${SOURCE_CONNECTION}`);
      await settle(FLOW_SETTLE_MS);
      const moved = await traffic.measure(MEASURE_MS);
      assert.equal(moved.atB, 0, `bytes still reaching B: ${moved.atB}`);
      const motion = await measureTube();
      assert.ok(motion.averageChanged <= MAX_CHANGED_PIXELS_WHEN_STILL, `average changed pixels ${motion.averageChanged}`);
      return { moved, motion };
    });
  });

  test("play source resumes forwarding and the moving tube", async () => {
    await runStep(app, "resumed", async () => {
      await app.clickButton(`Play ${SOURCE_CONNECTION}`);
      await app.waitForButton(`Pause ${SOURCE_CONNECTION}`);
      await settle(FLOW_SETTLE_MS);
      const moved = await traffic.measure(MEASURE_MS);
      assert.ok(moved.atB > MIN_BYTES_WHEN_FLOWING, `A to B bytes after resume ${moved.atB}`);
      const motion = await measureTube();
      assert.ok(motion.averageChanged > MIN_CHANGED_PIXELS_WHEN_MOVING, `average changed pixels ${motion.averageChanged}`);
      return { moved, motion };
    });
  });
});
