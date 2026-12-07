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
