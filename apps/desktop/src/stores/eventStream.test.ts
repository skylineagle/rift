import { expect, mock, test } from "bun:test";

const commands: string[] = [];
let receive: (buffer: ArrayBuffer) => void = () => undefined;
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => { commands.push(command); },
  Channel: class {
    constructor(listener: typeof receive) {
      receive = listener;
    }
  },
}));
const { subscribeToBatches } = await import("@/stores/eventStream");

const emptyBatch = () => {
  const header = new TextEncoder().encode(JSON.stringify({ rows: [], skipped: [], lagged: 0 }));
  const buffer = new Uint8Array(4 + header.length);
  new DataView(buffer.buffer).setUint32(0, header.length, true);
  buffer.set(header, 4);
  return buffer.buffer;
};

test("a batch is acknowledged after its listeners ran, even when one throws", async () => {
  await Promise.resolve();
  const order: string[] = [];
  subscribeToBatches(() => {
    order.push("listener");
    throw new Error("broken listener");
  });
  expect(() => receive(emptyBatch())).toThrow("broken listener");
  expect(commands).not.toContain("acknowledge_events");
  await Promise.resolve();
  expect(order).toEqual(["listener"]);
  expect(commands).toContain("acknowledge_events");
});
