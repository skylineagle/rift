import { connect, type Socket } from "node:net";

const RETRY_DELAY_MS = 150;
const SEND_INTERVAL_MS = 20;
const PAYLOAD_FORWARD = Buffer.alloc(512, 0x41);
const PAYLOAD_BACKWARD = Buffer.alloc(256, 0x42);

export type Totals = { atA: number; atB: number };

export class LoopbackTraffic {
  readonly totals: Totals = { atA: 0, atB: 0 };
  private running = false;
  private readonly sockets = new Set<Socket>();
  private readonly timers = new Set<NodeJS.Timeout>();

  private readonly portA: number;
  private readonly portB: number;

  constructor(portA: number, portB: number) {
    this.portA = portA;
    this.portB = portB;
  }

  start() {
    this.running = true;
    this.attach(this.portA, PAYLOAD_FORWARD, (length) => (this.totals.atA += length));
    this.attach(this.portB, PAYLOAD_BACKWARD, (length) => (this.totals.atB += length));
  }

  stop() {
    this.running = false;
    this.timers.forEach(clearInterval);
    this.timers.clear();
    this.sockets.forEach((socket) => socket.destroy());
    this.sockets.clear();
  }

  async measure(durationMs: number): Promise<Totals> {
    const before = { ...this.totals };
    await new Promise((done) => setTimeout(done, durationMs));
    return { atA: this.totals.atA - before.atA, atB: this.totals.atB - before.atB };
  }

  private attach(port: number, payload: Buffer, onReceive: (length: number) => void) {
    if (!this.running) return;
    const socket = connect({ host: "127.0.0.1", port });
    this.sockets.add(socket);
    const sender = setInterval(() => socket.writable && socket.write(payload), SEND_INTERVAL_MS);
    this.timers.add(sender);
    socket.on("data", (chunk) => onReceive(chunk.length));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearInterval(sender);
      this.timers.delete(sender);
      this.sockets.delete(socket);
      setTimeout(() => this.attach(port, payload, onReceive), RETRY_DELAY_MS);
    });
  }
}
