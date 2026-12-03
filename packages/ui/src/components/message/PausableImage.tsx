import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Icon } from "@iconify/react";

/** True for images that are GIFs by MIME type, data URL or file extension. */
export function isGifImage(src: string | undefined, mimeType?: string): boolean {
  if (mimeType && /^image\/gif$/i.test(mimeType)) return true;
  if (!src) return false;
  if (/^data:image\/gif[;,]/i.test(src)) return true;
  try {
    return /\.gif$/i.test(new URL(src, "http://local").pathname);
  } catch {
    return false;
  }
}

let cachedPreference: boolean | undefined;

/**
 * Whether the OS asks for animated images to start paused (macOS "Auto-play
 * animated images" turned off). Re-read when the window regains focus, so a
 * change in System Settings applies without a reload. Always false outside the
 * desktop app.
 */
export function usePrefersPausedAnimatedImages(): boolean {
  const [paused, setPaused] = useState(cachedPreference ?? false);
  useEffect(() => {
    const bridge = window.argos;
    if (!bridge) return;
    let live = true;
    const refresh = () => {
      // Desktop-only route; the web UI has no OS setting and keeps the default.
      void bridge
        .invoke("system.getAnimationSettings", {})
        .then((settings) => {
          cachedPreference = settings.prefersAnimatedImagesStartPaused === true;
          if (live) setPaused(cachedPreference);
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return paused;
}

type PausableImageProps = {
  src: string;
  mimeType?: string;
  alt?: string;
  className?: string;
  onError?: () => void;
};

/**
 * An `<img>` that honors the OS preference to start animated images paused:
 * a GIF shows its first frame with a play badge, and the first click plays it
 * (later clicks reach the parent as usual, for example to open the full image).
 */
export function PausableImage({ src, mimeType, alt = "", className, onError }: PausableImageProps) {
  const prefersPaused = usePrefersPausedAnimatedImages();
  // Tracks which source the user started, so a new `src` starts paused again.
  const [playingSrc, setPlayingSrc] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const showPaused = prefersPaused && playingSrc !== src && isGifImage(src, mimeType);

  useEffect(() => {
    if (!showPaused) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      // Drawing a GIF paints its first frame. A cross-origin image only taints
      // the canvas for reading, which this never does.
      canvas.getContext("2d")?.drawImage(image, 0, 0);
    };
    image.onerror = () => {
      if (!cancelled) onError?.();
    };
    image.src = src;
    return () => {
      cancelled = true;
    };
  }, [showPaused, src, onError]);

  if (!showPaused) {
    return <img src={src} alt={alt} className={className} onError={onError} />;
  }

  const play = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPlayingSrc(src);
  };

  return (
    <span className="relative inline-block" onClickCapture={play}>
      <canvas ref={canvasRef} role="img" aria-label={alt || "Paused animated image"} className={className} />
      <span
        className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white"
        aria-hidden="true"
      >
        <Icon icon="lucide:play" className="size-3" />
        GIF
      </span>
    </span>
  );
}
