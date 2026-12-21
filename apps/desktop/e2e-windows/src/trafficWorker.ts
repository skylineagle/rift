import { parentPort } from "node:worker_threads";

import { environment } from "./environment.ts";
import { LoopbackTraffic } from "./loopback.ts";

const traffic = new LoopbackTraffic(environment.portA, environment.portB);
traffic.start();
parentPort?.on("message", async (duration: number) => {
  parentPort?.postMessage(await traffic.measure(duration));
});
