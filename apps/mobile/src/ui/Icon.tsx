import { Image } from "nitro-ui-renderer";
import { size as sizes } from "./theme";
import chevronLeft from "../assets/icons/chevron-left.svg";
import chevronDown from "../assets/icons/chevron-down.svg";
import chevronRight from "../assets/icons/chevron-right.svg";
import eye from "../assets/icons/eye.svg";
import pencil from "../assets/icons/pencil.svg";
import terminal from "../assets/icons/terminal.svg";
import search from "../assets/icons/search.svg";
import globe from "../assets/icons/globe.svg";
import wrench from "../assets/icons/wrench.svg";
import folder from "../assets/icons/folder.svg";
import arrowUp from "../assets/icons/arrow-up.svg";
import stop from "../assets/icons/stop.svg";
import plus from "../assets/icons/plus.svg";
import shield from "../assets/icons/shield.svg";
import message from "../assets/icons/message.svg";
import refresh from "../assets/icons/refresh.svg";
import pin from "../assets/icons/pin.svg";
import clock from "../assets/icons/clock.svg";
import gitBranch from "../assets/icons/git-branch.svg";
import file from "../assets/icons/file.svg";
import image from "../assets/icons/image.svg";
import close from "../assets/icons/close.svg";
import listChecks from "../assets/icons/list-checks.svg";
import zap from "../assets/icons/zap.svg";
import undo from "../assets/icons/undo.svg";
import more from "../assets/icons/more.svg";
import home from "../assets/icons/home.svg";
import code from "../assets/icons/code.svg";
import markdown from "../assets/icons/markdown.svg";
import html from "../assets/icons/html.svg";
import mermaid from "../assets/icons/mermaid.svg";
import react from "../assets/icons/react.svg";
import bot from "../assets/icons/bot.svg";
import box from "../assets/icons/box.svg";
import chart from "../assets/icons/chart.svg";
import gauge from "../assets/icons/gauge.svg";
import sliders from "../assets/icons/sliders.svg";
import settings from "../assets/icons/settings.svg";

// Line icons (24×24, 2px strokes), tinted at render time. Bundled SVGs become Android
// VectorDrawables, so every shape carries its own stroke attributes.
export const ICONS = {
  chevronLeft,
  chevronDown,
  chevronRight,
  eye,
  pencil,
  terminal,
  search,
  globe,
  wrench,
  folder,
  arrowUp,
  stop,
  plus,
  shield,
  message,
  refresh,
  pin,
  clock,
  gitBranch,
  file,
  image,
  close,
  listChecks,
  zap,
  undo,
  more,
  home,
  code,
  markdown,
  html,
  mermaid,
  react,
  bot,
  box,
  chart,
  gauge,
  sliders,
  settings,
};
export type IconName = keyof typeof ICONS;

const DEFAULT_SIZE = sizes.icon.md;

export function Icon({ name, size = DEFAULT_SIZE, color }: { name: IconName; size?: number; color: string }) {
  return (
    <Image
      image={ICONS[name]}
      resizeMode="contain"
      style={{ tintColor: color }}
      layout={{ width: size, height: size }}
    />
  );
}
