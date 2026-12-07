import { createElement } from "react";
import { Application, ViewController, Window, processColor, renderRoot } from "nitro-ui-renderer";
import { App } from "./App";
import { colors } from "./ui/theme";

// Same as NitroUI's registerApp, except the root view is painted with the app background:
// registerApp paints it white, and every screen transition fades the incoming screen over
// it, which flashed white on each navigation in this dark-only app.
Application.registerRoot((scene) => {
  const controller = new ViewController();
  controller.view.setBackgroundColor(processColor(colors.background));
  renderRoot(createElement(App), controller);
  return new Window(scene, controller);
});
