#!/usr/bin/env bun
/**
 * Screenshots every story (or a filtered subset) from a running Storybook.
 *
 *   bun run storybook                      # in another terminal
 *   bun run storybook:shots                # all stories
 *   bun run storybook:shots -- chatinputbox --theme light
 *
 * Args: optional substring filters matched against story ids
 * (e.g. "chat-chatinputbox--all-cases"); `--url` (default
 * http://127.0.0.1:6006); `--out` (default storybook-screenshots/);
 * `--theme dark|light`. Set PW_CHANNEL=msedge|chrome to use an installed
 * browser instead of Playwright's bundled Chromium.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string", default: "http://127.0.0.1:6006" },
    out: { type: "string", default: "storybook-screenshots" },
    theme: { type: "string", default: "dark" },
  },
});

const baseUrl = values.url.replace(/\/$/, "");
const filters = positionals.map((value) => value.toLowerCase());

const index = await fetch(`${baseUrl}/index.json`).then((response) => {
  if (!response.ok) {
    throw new Error(`Storybook not reachable at ${baseUrl} (${response.status}). Start it with \`bun run storybook\`.`);
  }
  return response.json();
});
const stories = Object.values(index.entries).filter((entry) => entry.type === "story");
for (const story of stories) {
  if (typeof story.id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(story.id)) {
    throw new Error(`Invalid Storybook story ID: ${JSON.stringify(story.id)}`);
  }
}
const selectedStories = stories.filter(
  (entry) => filters.length === 0 || filters.some((filter) => entry.id.includes(filter)),
);
if (selectedStories.length === 0) {
  console.error("No stories matched", filters);
  process.exit(1);
}

const outDir = path.resolve(values.out);
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
let captured = 0;
try {
  for (const story of selectedStories) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: 1 });
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    try {
      const url = new URL(`${baseUrl}/iframe.html`);
      url.search = new URLSearchParams({ id: story.id, viewMode: "story", globals: `theme:${values.theme}` });
      await page.goto(url.href);
      await page.waitForSelector("#storybook-root > *", { timeout: 15_000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(outDir, `${story.id}.png`), fullPage: true });
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    } finally {
      await page.close();
    }

    if (failures.length === 0) {
      captured += 1;
      console.log(`✓ ${story.id}`);
    } else {
      process.exitCode = 1;
      console.error(`✗ ${story.id} (${failures.join("; ")})`);
    }
  }
} finally {
  await browser.close();
}
console.log(`\n${captured}/${selectedStories.length} screenshot(s) → ${outDir}`);
