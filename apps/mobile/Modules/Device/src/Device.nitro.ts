import { Android } from "nitro-core";
import type { HybridObject } from "nitro-core";

export * from "#nitro/Device";

/** A photo the user picked, re-encoded as JPEG on the phone. */
export interface PickedImage {
  /** JPEG bytes as base64 (no data: prefix). */
  base64: string;
  mimeType: string;
  name: string;
  width: number;
  height: number;
}

/** `select`: something was sent, switched or picked. `hold`: a long press took effect. */
export type Haptic = "select" | "hold";

/**
 * Phone services NitroUI doesn't cover: opening links in other apps, the clipboard, haptics,
 * the system photo picker and `argos://` links. Android only for now.
 */
@Android({ language: "kotlin", implementation: { className: "HybridDevice" } })
export declare class Device extends HybridObject {
  public constructor();
  /** Opens a URL in the app that handles it (browser, ntfy). False when no app can. */
  openUrl(url: string): boolean;
  copyText(text: string): void;
  /** A short vibration, when the phone's touch feedback is on. */
  haptic(kind: Haptic): void;
  /** The clipboard's text, or undefined when it holds none. */
  readText(): Promise<string | undefined>;
  /**
   * Opens the system photo picker. Resolves with the photo scaled so its longer side is at
   * most `maxSize` pixels, as JPEG at `quality` (1–100), or undefined when cancelled.
   */
  pickImage(maxSize: number, quality: number): Promise<PickedImage | undefined>;
  /** The `argos://` link that launched the app, once; undefined after the first read. */
  takeLaunchUrl(): string | undefined;
  /** Called with each `argos://` link opened while the app runs. */
  onLink?: (url: string) => void;
}
