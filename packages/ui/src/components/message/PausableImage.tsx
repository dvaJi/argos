import { useEffect, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { Icon } from "@iconify/react";
import { isGifImage } from "#/lib/animatedImage";
import { usePrefersPausedAnimatedImages } from "#/stores/animationSettings";

const PLAY_LABEL = "Play animated image";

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
 *
 * From the keyboard, Enter or Space plays it while it is paused, the same way
 * the first click does. When the image sits inside a button of its parent (a
 * thumbnail that opens the full image), that button does it and is labelled
 * "Play animated image" until the image plays; its own click handler is not
 * reached. Otherwise the paused image is a button itself. A control is never
 * nested inside the parent's button.
 */
export function PausableImage({ src, mimeType, alt = "", className, onError }: PausableImageProps) {
  const prefersPaused = usePrefersPausedAnimatedImages();
  // Tracks which source the user started, so a new `src` starts paused again.
  const [playingSrc, setPlayingSrc] = useState<string | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const showPaused = prefersPaused && playingSrc !== src && isGifImage(src, mimeType);

  useEffect(() => {
    if (!showPaused || !canvas) {
      return;
    }
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) {
        return;
      }
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      // Drawing a GIF paints its first frame. A cross-origin image only taints
      // the canvas for reading, which this never does.
      canvas.getContext("2d")?.drawImage(image, 0, 0);
    };
    image.onerror = () => {
      if (!cancelled) {
        onError?.();
      }
    };
    image.src = src;
    return () => {
      cancelled = true;
    };
  }, [showPaused, src, onError, canvas]);

  // While paused inside a button of the parent, that button plays the image
  // from the keyboard. Its keydown targets the button itself, so a handler on
  // this component would never see it.
  useEffect(() => {
    if (!showPaused || !canvas) {
      return;
    }
    const host = canvas.closest("button");
    if (!host) {
      return;
    }
    const previousLabel = host.getAttribute("aria-label");
    host.setAttribute("aria-label", PLAY_LABEL);
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }
      // The default would click the button, opening the full image.
      event.preventDefault();
      event.stopPropagation();
      setPlayingSrc(src);
    };
    host.addEventListener("keydown", onKeyDown);
    return () => {
      host.removeEventListener("keydown", onKeyDown);
      if (previousLabel === null) {
        host.removeAttribute("aria-label");
      } else {
        host.setAttribute("aria-label", previousLabel);
      }
    };
  }, [showPaused, src, canvas]);

  if (!showPaused) {
    return <img src={src} alt={alt} className={className} onError={onError} />;
  }

  const play = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPlayingSrc(src);
  };
  const playFromKeyboard = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      play(event);
    }
  };
  // The parent's button is the keyboard control then; this element must not
  // add a second, nested one.
  const inHostButton = Boolean(canvas?.closest("button"));

  return (
    <span
      className="relative inline-block"
      onClickCapture={play}
      onKeyDown={playFromKeyboard}
      {...(inHostButton ? {} : { role: "button", tabIndex: 0, "aria-label": PLAY_LABEL })}
    >
      <canvas ref={setCanvas} role="img" aria-label={alt || "Paused animated image"} className={className} />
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
