// Renders docs/architecture/diagram.html to docs/architecture.png (the
// diagram in README.md) with Playwright's Chromium:
//   npm i --no-save @playwright/test && npx playwright install chromium
//   node docs/architecture/render.mjs
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1800, height: 1090 },
  deviceScaleFactor: 2,
});
await page.goto(`file://${path.join(here, "diagram.html")}`);
await page.waitForLoadState("networkidle");
await page.locator("#canvas").screenshot({ path: path.join(here, "..", "architecture.png") });
await browser.close();
