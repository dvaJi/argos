#!/usr/bin/env bun
/**
 * Records a story as video, to judge motion (screenshots can't).
 *
 *   bun run storybook                                    # in another terminal
 *   bun scripts/storybook-record.ts chat-turnplayback--playback
 *   bun scripts/storybook-record.ts chat-turnplayback--playback --reduced-motion
 *
 * Writes `<out>/<story-id>[.reduced].webm` (default storybook-recordings/).
 * Also reports how many markdown blocks were mounted during playback versus
 * how many are on screen at the end: a ratio far above 1 means streamed
 * paragraphs remount on every chunk (they'd replay their fade-in).
 * Set PW_CHANNEL=msedge|chrome to use an installed browser.
 */
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

declare global {
  interface Window {
    __mdMounts: number;
  }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string", default: "http://127.0.0.1:6006" },
    out: { type: "string", default: "storybook-recordings" },
    theme: { type: "string", default: "dark" },
    seconds: { type: "string", default: "7" },
    width: { type: "string", default: "950" },
    height: { type: "string", default: "830" },
    "reduced-motion": { type: "boolean", default: false },
  },
});

const [storyId] = positionals;
if (!storyId) {
  console.error("Usage: storybook-record.ts <story-id> [--reduced-motion] [--seconds 7]");
  process.exit(1);
}
const baseUrl = values.url.replace(/\/$/, "");
const outDir = path.resolve(values.out);
await mkdir(outDir, { recursive: true });
const size = { width: Number(values.width), height: Number(values.height) };

const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const context = await browser.newContext({
  viewport: size,
  deviceScaleFactor: 1,
  reducedMotion: values["reduced-motion"] ? "reduce" : "no-preference",
  recordVideo: { dir: outDir, size },
});
const page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));

await page.addInitScript(() => {
  window.__mdMounts = 0;
  const watch = () => {
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.closest(".markdown-renderer") && node.matches("p, li")) {
            window.__mdMounts += 1;
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) {
    watch();
  } else {
    document.addEventListener("DOMContentLoaded", watch);
  }
});

await page.goto(`${baseUrl}/iframe.html?id=${storyId}&viewMode=story&globals=theme:${values.theme}`);
await page.waitForSelector("#storybook-root > *", { timeout: 15_000 });
await page.waitForTimeout(Number(values.seconds) * 1000);

const { mounts, onScreen } = await page.evaluate(() => ({
  mounts: window.__mdMounts,
  onScreen: document.querySelectorAll(".markdown-renderer p, .markdown-renderer li").length,
}));
const video = page.video()!;
await context.close();
await browser.close();

const target = path.join(outDir, `${storyId}${values["reduced-motion"] ? ".reduced" : ""}.webm`);
await rename(await video.path(), target);
console.log(`✓ ${target}`);
console.log(`  markdown blocks mounted: ${mounts}, on screen at end: ${onScreen}`);
if (errors.length > 0) {
  console.log(`✗ page errors:\n  ${errors.join("\n  ")}`);
  process.exitCode = 1;
}
