import { type BrowserContext, type Locator, type Page, chromium } from "playwright-core";
import type { D365Action } from "../../types/d365";
import type { D365Driver } from "./runner";

/**
 * Drives the locally installed Microsoft Edge with a dedicated persistent
 * profile, so the Dynamics 365 sign-in can be reused between runs. The window
 * is always visible; nothing is downloaded and no credentials are handled.
 */
export class EdgeDriver implements D365Driver {
  private context: BrowserContext | null = null;
  private page: Page | null = null;

  constructor(private readonly profileDir: string) {}

  async start(): Promise<void> {
    try {
      this.context = await chromium.launchPersistentContext(this.profileDir, {
        channel: "msedge",
        headless: false,
        viewport: null,
        acceptDownloads: false,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message.split(/\r?\n/)[0] : "unknown error";
      throw new Error(
        `Microsoft Edge could not be started with the test profile (${detail}). ` +
          "Check that Edge is installed and that no other Edge window is using this profile folder.",
      );
    }
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
  }

  private requirePage(): Page {
    if (!this.page) throw new Error("The browser is not running.");
    return this.page;
  }

  async signIn(baseUrl: string, origin: string, timeoutMs: number): Promise<void> {
    const page = this.requirePage();
    const deadline = Date.now() + timeoutMs;
    await page.goto(baseUrl, { timeout: timeoutMs, waitUntil: "domcontentloaded" });
    try {
      await page.waitForURL((url) => url.origin === origin, {
        timeout: Math.max(1, deadline - Date.now()),
        waitUntil: "domcontentloaded",
      });
    } catch {
      throw new Error(`Sign-in did not finish within ${Math.round(timeoutMs / 1000)} seconds.`);
    }
  }

  private locate(action: D365Action): Locator {
    const page = this.requirePage();
    const { by, role, value } = action.target;
    switch (by) {
      case "role":
        return page.getByRole(role as Parameters<Page["getByRole"]>[0], { name: value, exact: true });
      case "label":
        return page.getByLabel(value, { exact: true });
      case "text":
        return page.getByText(value, { exact: true });
      case "placeholder":
        return page.getByPlaceholder(value, { exact: true });
      case "none":
        throw new Error(`Action "${action.kind}" has no target.`);
    }
  }

  async perform(action: D365Action, url: string | null, timeoutMs: number): Promise<void> {
    const page = this.requirePage();
    switch (action.kind) {
      case "navigate":
        if (!url) throw new Error("Navigation address is missing.");
        await page.goto(url, { timeout: timeoutMs, waitUntil: "domcontentloaded" });
        return;
      case "press":
        await page.keyboard.press(action.text);
        return;
      case "click":
        await this.locate(action).click({ timeout: timeoutMs });
        return;
      case "fill":
        await this.locate(action).fill(action.text, { timeout: timeoutMs });
        return;
      case "select":
        await this.locate(action).selectOption({ label: action.text }, { timeout: timeoutMs });
        return;
      case "expectVisible":
        await this.locate(action).waitFor({ state: "visible", timeout: timeoutMs });
        return;
      case "expectText":
        await this.locate(action).filter({ hasText: action.text }).first().waitFor({ state: "visible", timeout: timeoutMs });
        return;
    }
  }

  async screenshot(filePath: string): Promise<void> {
    await this.requirePage().screenshot({ path: filePath, timeout: 10_000 });
  }

  async stop(): Promise<void> {
    const context = this.context;
    this.context = null;
    this.page = null;
    if (context) await context.close().catch(() => undefined);
  }
}
