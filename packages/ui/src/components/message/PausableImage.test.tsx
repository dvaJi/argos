import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isGifImage } from "#/lib/animatedImage";

const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const PNG = "data:image/png;base64,iVBORw0KGgo=";

async function render(element: React.ReactElement) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  for (let i = 0; i < 5; i++) {
    await act(async () => await Promise.resolve());
  }
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function setPreference(prefersAnimatedImagesStartPaused: boolean | undefined) {
  const invoke =
    prefersAnimatedImagesStartPaused === undefined
      ? undefined
      : vi.fn<(route: string, input: unknown) => Promise<unknown>>(async () => ({
          prefersAnimatedImagesStartPaused,
        }));
  unsafeCoerce<{ argos?: unknown }>(window).argos = invoke ? { invoke } : undefined;
  return invoke;
}

const press = async (element: Element, key: string) => {
  await act(async () => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
};

afterEach(() => {
  setPreference(undefined);
  vi.resetModules();
});

describe("isGifImage", () => {
  it("detects GIFs by MIME type, data URL and extension", () => {
    expect(isGifImage(PNG, "image/gif")).toBe(true);
    expect(isGifImage(GIF)).toBe(true);
    expect(isGifImage("https://example.com/a/b.GIF?x=1")).toBe(true);
    expect(isGifImage(PNG)).toBe(false);
    expect(isGifImage("https://example.com/gif/image.png")).toBe(false);
    expect(isGifImage(undefined)).toBe(false);
  });

  it("detects cached chat images, which arrive without a MIME type", () => {
    // `imgcache://<name>` keeps the file name in the host, not the path.
    expect(isGifImage("imgcache://img_123_abc.gif", undefined)).toBe(true);
    expect(isGifImage("imgcache://img_123_abc.png", undefined)).toBe(false);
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

  it("is a button of its own for the keyboard when no parent button holds it", async () => {
    setPreference(true);
    const { PausableImage } = await import("./PausableImage");
    const onParentKeyDown = vi.fn<(event: unknown) => void>();
    const view = await render(
      <div onKeyDown={onParentKeyDown}>
        <PausableImage src={GIF} />
      </div>,
    );

    const control = view.container.querySelector("canvas")!.parentElement!;
    expect(control.getAttribute("role")).toBe("button");
    expect(control.getAttribute("tabindex")).toBe("0");
    expect(control.getAttribute("aria-label")).toBe("Play animated image");

    await press(control, "Enter");
    expect(view.container.querySelector("img")).not.toBeNull();
    expect(onParentKeyDown).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("lets the parent's thumbnail button play it from the keyboard, without nesting a control", async () => {
    setPreference(true);
    const { PausableImage } = await import("./PausableImage");
    const openFullImage = vi.fn<() => void>();
    const view = await render(
      <button type="button" aria-label="Open full image" onClick={openFullImage}>
        <PausableImage src={GIF} alt="cat" />
      </button>,
    );
    const button = view.container.querySelector("button")!;
    const control = view.container.querySelector("canvas")!.parentElement!;

    // Nothing interactive is nested in the button, and it says what Enter does now.
    expect(control.getAttribute("role")).toBeNull();
    expect(control.getAttribute("tabindex")).toBeNull();
    expect(view.container.querySelectorAll("button, [role=button]")).toHaveLength(1);
    expect(button.getAttribute("aria-label")).toBe("Play animated image");

    await press(button, "Enter");
    expect(openFullImage).not.toHaveBeenCalled();
    expect(view.container.querySelector("img")).not.toBeNull();
    // Playing hands the button back to the parent.
    expect(button.getAttribute("aria-label")).toBe("Open full image");
    await press(button, "Enter");
    expect(openFullImage).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(openFullImage).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it("plays on Space too, and a second new GIF starts paused again", async () => {
    setPreference(true);
    const { PausableImage } = await import("./PausableImage");
    const open = vi.fn<() => void>();
    const view = await render(
      <button type="button" aria-label="Open" onClick={open}>
        <PausableImage src="imgcache://img_1.gif" />
      </button>,
    );
    const button = view.container.querySelector("button")!;
    await press(button, " ");
    expect(open).not.toHaveBeenCalled();
    expect(view.container.querySelector("img")).not.toBeNull();
    await view.unmount();
  });

  it("reads the OS setting once per window, not once per image", async () => {
    const invoke = setPreference(true);
    const { PausableImage } = await import("./PausableImage");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <>
          {[1, 2, 3].map((n) => (
            <PausableImage key={`gif-${n}`} src={`imgcache://img_${n}.gif`} />
          ))}
          {[1, 2, 3].map((n) => (
            <PausableImage key={`png-${n}`} src={`imgcache://img_${n}.png`} />
          ))}
        </>,
      ),
    );
    for (let i = 0; i < 5; i++) {
      await act(async () => await Promise.resolve());
    }

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("system.getAnimationSettings", {});
    expect(container.querySelectorAll("canvas")).toHaveLength(3);

    // An image that scrolls in later (a page of history loads) does not ask again.
    await act(async () =>
      root.render(
        <>
          {[1, 2, 3].map((n) => (
            <PausableImage key={`gif-${n}`} src={`imgcache://img_${n}.gif`} />
          ))}
          {[1, 2, 3].map((n) => (
            <PausableImage key={`png-${n}`} src={`imgcache://img_${n}.png`} />
          ))}
          <PausableImage key="gif-4" src="imgcache://img_4.gif" />
        </>,
      ),
    );
    for (let i = 0; i < 5; i++) {
      await act(async () => await Promise.resolve());
    }
    expect(container.querySelectorAll("canvas")).toHaveLength(4);
    expect(invoke).toHaveBeenCalledTimes(1);

    // A changed System Settings value is picked up when the window is focused again.
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(invoke).toHaveBeenCalledTimes(2);

    // The last image going away removes the window listener.
    await act(async () => root.unmount());
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(invoke).toHaveBeenCalledTimes(2);
    container.remove();
  });
});
