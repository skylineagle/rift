import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";

import { environment } from "./environment.ts";

export const PROFILE_NAME = "ui-test";
export const SOURCE_CONNECTION = "source";
export const SINK_CONNECTION = "sink";

const CONNECT_TIMEOUT_MS = 30_000;
const RETRY_DELAY_MS = 500;

const profileConfig = () => `[[profile]]
name = "${PROFILE_NAME}"
a = { name = "${SOURCE_CONNECTION}", kind = "tcp-server", bind = "127.0.0.1:${environment.portA}", enabled = false }
b = { name = "${SINK_CONNECTION}", kind = "tcp-server", bind = "127.0.0.1:${environment.portB}", enabled = false }
`;

const pause = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

export class RiftApp {
  private child: ChildProcess | null = null;
  private browser: Browser | null = null;
  private readonly workDirectory = mkdtempSync(join(tmpdir(), "rift-e2e-"));

  async launch(): Promise<Page> {
    const configPath = join(this.workDirectory, "rift.toml");
    writeFileSync(configPath, profileConfig());
    this.child = spawn(environment.executablePath, [], {
      stdio: "inherit",
      env: {
        ...process.env,
        RIFT_CONFIG: configPath,
        WEBVIEW2_USER_DATA_FOLDER: join(this.workDirectory, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${environment.debugPort}`,
      },
    });
    const diagnostics = setTimeout(() => {
      spawnSync("pwsh", ["-NoProfile", "-Command", `
        Get-Process *rift*, *webview* | Format-Table Name, MainWindowTitle, Path
        Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Select-Object -First 1 -ExpandProperty CommandLine
        Add-Type -AssemblyName System.Windows.Forms
        $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
        $image = [Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
        [Drawing.Graphics]::FromImage($image).CopyFromScreen(0,0,0,0,$image.Size)
        $image.Save((Join-Path $env:RIFT_E2E_ARTIFACTS 'startup.png'))
      `], { stdio: "inherit" });
    }, 12000);
    this.browser = await this.connectWhenReady().finally(() => clearTimeout(diagnostics));
    return this.waitForPage(this.browser);
  }

  get version() {
    return this.browser?.version() ?? "not connected";
  }

  async close() {
    await this.browser?.close().catch(() => undefined);
    const pid = this.child?.pid;
    if (pid) spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
  }

  private async connectWhenReady(): Promise<Browser> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    for (;;) {
      try {
        if (this.child?.exitCode != null) throw new Error(`Rift exited with ${this.child.exitCode}`);
        return await chromium.connectOverCDP(`http://127.0.0.1:${environment.debugPort}`);
      } catch (error) {
        if (this.child?.exitCode != null || Date.now() > deadline) throw error;
        await pause(RETRY_DELAY_MS);
      }
    }
  }

  private async waitForPage(browser: Browser): Promise<Page> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    for (;;) {
      const page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().startsWith("http"));
      if (page) return page;
      if (Date.now() > deadline) throw new Error("Rift window never exposed a page over CDP");
      await pause(RETRY_DELAY_MS);
    }
  }
}
