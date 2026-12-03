import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const PNG = "data:image/png;base64,iVBORw0KGgo=";

async function render(element: React.ReactElement) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve());
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function setPreference(prefersAnimatedImagesStartPaused: boolean | undefined) {
  (window as unknown as { argos?: unknown }).argos =
    prefersAnimatedImagesStartPaused === undefined
      ? undefined
      : {
          invoke: vi.fn<() => Promise<{ prefersAnimatedImagesStartPaused: boolean }>>(async () => ({
            prefersAnimatedImagesStartPaused,
          })),
        };
}

afterEach(() => {
  setPreference(undefined);
  vi.resetModules();
});

describe("isGifImage", () => {
  it("detects GIFs by MIME type, data URL and extension", async () => {
    const { isGifImage } = await import("./PausableImage");
    expect(isGifImage(PNG, "image/gif")).toBe(true);
    expect(isGifImage(GIF)).toBe(true);
    expect(isGifImage("https://example.com/a/b.GIF?x=1")).toBe(true);
    expect(isGifImage(PNG)).toBe(false);
    expect(isGifImage("https://example.com/gif/image.png")).toBe(false);
    expect(isGifImage(undefined)).toBe(false);
  });
});

describe("PausableImage", () => {
  it("renders a normal image outside the desktop app", async () => {
    setPreference(undefined);
    const { PausableImage } = await import("./PausableImage");
    const view = await render(<PausableImage src={GIF} />);
    expect(view.container.querySelector("img")).not.toBeNull();
    expect(view.container.querySelector("canvas")).toBeNull();
    await view.unmount();
  });

  it("renders a normal image when the OS lets animated images auto-play", async () => {
    setPreference(false);
    const { PausableImage } = await import("./PausableImage");
    const view = await render(<PausableImage src={GIF} />);
    expect(view.container.querySelector("img")).not.toBeNull();
    await view.unmount();
  });

  it("starts a GIF paused and plays it on the first click without bubbling it", async () => {
    setPreference(true);
    const { PausableImage } = await import("./PausableImage");
    const onParentClick = vi.fn<() => void>();
    const view = await render(
      <div onClick={onParentClick}>
        <PausableImage src={GIF} alt="cat" />
      </div>,
    );
    const canvas = view.container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute("aria-label")).toBe("cat");
    expect(view.container.textContent).toContain("GIF");
    expect(view.container.querySelector("img")).toBeNull();

    await act(async () => canvas!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onParentClick).not.toHaveBeenCalled();
    expect(view.container.querySelector("img")).not.toBeNull();
    expect(view.container.querySelector("canvas")).toBeNull();
    await view.unmount();
  });

  it("does not pause images that are not GIFs", async () => {
    setPreference(true);
    const { PausableImage } = await import("./PausableImage");
    const view = await render(<PausableImage src={PNG} mimeType="image/png" />);
    expect(view.container.querySelector("img")).not.toBeNull();
    expect(view.container.querySelector("canvas")).toBeNull();
    await view.unmount();
  });
});
