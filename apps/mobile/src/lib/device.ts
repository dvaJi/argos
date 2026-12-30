// The app's native Device module (Modules/Device): open links in other apps, copy text, haptics,
// pick a photo, and receive argos:// links. Android only; every call degrades gracefully elsewhere.
import { Device } from "app-device";
import type { Haptic, PickedImage } from "app-device";

/** A picked photo; `id` tells apart two picks of the same one. */
export type Photo = PickedImage & { id: number };

let instance: Device | null | undefined;

function device(): Device | null {
  if (instance === undefined) {
    try {
      instance = new Device();
    } catch (error) {
      console.warn("[device] native module unavailable", error);
      instance = null;
    }
  }
  return instance;
}

export function openUrl(url: string): boolean {
  return device()?.openUrl(url) ?? false;
}

export function copyText(text: string): boolean {
  const native = device();
  native?.copyText(text);
  return native !== null;
}

/** A short vibration; nothing where the native module is missing. */
export function haptic(kind: Haptic): void {
  device()?.haptic(kind);
}

/** The clipboard's text; null when it is empty or the native module is missing. */
export async function readClipboardText(): Promise<string | null> {
  return (await device()?.readText()) ?? null;
}

/** Longest side of a picked photo, in pixels: enough to read text, small enough to send quickly. */
const PHOTO_MAX_SIZE = 1600;
const PHOTO_QUALITY = 82;

let photosPicked = 0;

export async function pickPhoto(): Promise<Photo | null> {
  const native = device();
  if (!native) {
    throw new Error("Picking photos isn't available on this phone.");
  }
  const image = await native.pickImage(PHOTO_MAX_SIZE, PHOTO_QUALITY);
  photosPicked += 1;
  return image ? { ...image, id: photosPicked } : null;
}

/**
 * Calls `onLink` with the argos:// link that launched the app (if any) and every later one.
 * Returns a function that stops listening.
 */
export function listenForLinks(onLink: (url: string) => void): () => void {
  const native = device();
  if (!native) {
    return () => {};
  }
  const launch = native.takeLaunchUrl();
  if (launch) {
    onLink(launch);
  }
  native.onLink = onLink;
  return () => {
    native.onLink = undefined;
  };
}
