import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clickScreenPoint, readUiTree, type Region, type UiElement } from "./desktop.ts";
import { environment } from "./environment.ts";

export const PROFILE_NAME = "ui-test";
export const SOURCE_CONNECTION = "source";
export const SINK_CONNECTION = "sink";

const STARTUP_TIMEOUT_MS = 60_000;
const BUTTON_TIMEOUT_MS = 15_000;
const POLL_DELAY_MS = 500;
const TUBE_HALF_HEIGHT = 24;
const MIN_TUBE_WIDTH = 60;

const profileConfig = () => `[[profile]]
name = "${PROFILE_NAME}"
a = { name = "${SOURCE_CONNECTION}", kind = "tcp-server", bind = "127.0.0.1:${environment.portA}", enabled = false }
b = { name = "${SINK_CONNECTION}", kind = "tcp-server", bind = "127.0.0.1:${environment.portB}", enabled = false }
`;

const pause = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

const isButton = (element: UiElement) => element.controlType === "ControlType.Button";

export class RiftApp {
  private child: ChildProcess | null = null;
  private readonly workDirectory = mkdtempSync(join(tmpdir(), "rift-e2e-"));

  async launch() {
    const configPath = join(this.workDirectory, "rift.toml");
    writeFileSync(configPath, profileConfig());
    this.child = spawn(environment.executablePath, [], {
      stdio: "inherit",
      env: {
        ...process.env,
        RIFT_CONFIG: configPath,
        WEBVIEW2_USER_DATA_FOLDER: join(this.workDirectory, "webview"),
      },
    });
    await this.waitForButton(`Play ${SOURCE_CONNECTION}`, STARTUP_TIMEOUT_MS);
  }

  get processId() {
    const pid = this.child?.pid;
    if (!pid) throw new Error("Rift is not running");
    return pid;
  }

  readTree() {
    return readUiTree(this.processId);
  }

  async clickButton(name: string) {
    const button = await this.waitForButton(name);
    clickScreenPoint(button.x + button.width / 2, button.y + button.height / 2);
  }

  async waitForButton(name: string, timeoutMs = BUTTON_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.child?.exitCode != null) throw new Error(`Rift exited with ${this.child.exitCode}`);
      const button = await this.findButton(name);
      if (button) return button;
      if (Date.now() > deadline) throw new Error(`Button "${name}" never appeared`);
      await pause(POLL_DELAY_MS);
    }
  }

  async tubeRegion(): Promise<Region> {
    const source = await this.waitForConnectionButton(SOURCE_CONNECTION);
    const sink = await this.waitForConnectionButton(SINK_CONNECTION);
    const [left, right] = source.x < sink.x ? [source, sink] : [sink, source];
    const start = left.x + left.width;
    const gap = right.x - start;
    const centerY = (source.y + source.height / 2 + sink.y + sink.height / 2) / 2;
    return {
      x: gap >= MIN_TUBE_WIDTH ? start : left.x,
      y: Math.round(centerY - TUBE_HALF_HEIGHT),
      width: gap >= MIN_TUBE_WIDTH ? gap : right.x + right.width - left.x,
      height: TUBE_HALF_HEIGHT * 2,
    };
  }

  close() {
    const pid = this.child?.pid;
    if (pid) spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
  }

  private async findButton(name: string) {
    return this.readTree().find((element) => isButton(element) && element.name === name && element.width > 0);
  }

  private async waitForConnectionButton(connection: string) {
    const deadline = Date.now() + BUTTON_TIMEOUT_MS;
    for (;;) {
      const button = (await this.findButton(`Pause ${connection}`)) ?? (await this.findButton(`Play ${connection}`));
      if (button) return button;
      if (Date.now() > deadline) throw new Error(`No toggle button for ${connection}`);
      await pause(POLL_DELAY_MS);
    }
  }
}
