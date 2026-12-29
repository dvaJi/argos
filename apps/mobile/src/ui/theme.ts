// Design tokens for Argos mobile. Every color, text style, corner radius and control size in
// the app comes from here; `theme.test.ts` fails when a screen hard-codes one instead.
// The palette follows the Argos desktop dark theme: near-black surfaces, neutral greys,
// a blue accent for primary actions and a muted red for declines.

/** Semantic colors. Name what a color is for, not what it looks like. */
export const colors = {
  // Surfaces, back to front.
  background: "#09090b",
  surface: "#141417",
  surfaceRaised: "#1d1d21",
  userBubble: "#1d1d21",
  border: "#27272c",
  // Text.
  text: "#f2f2f4",
  textMuted: "#a1a1a8",
  textFaint: "#6e6e76",
  // Actions.
  accent: "#3b82f6",
  accentText: "#ffffff",
  danger: "#f87171",
  dangerSurface: "#2b1517",
  link: "#60a5fa",
  // Inputs: dark since the nitro-ui-renderer patch (patches/) draws Android input text light.
  inputField: "#141417",
  // Code.
  codeText: "#e4e4e7",
  codeInline: "#232328",
  codeBlock: "#111114",
  // Status.
  online: "#4ade80",
  offline: "#6e6e76",
  attention: "#fbbf24",
  attentionSurface: "#2a2110",
  // Overlays: the dim layer behind a sheet (drawn at partial opacity).
  scrim: "#000000",
  /** Behind the selected tab's icon. */
  tabIndicator: "#2c2c33",
  // Diffs.
  diffAdded: "#4ade80",
  diffAddedSurface: "#0f2418",
  diffRemoved: "#f87171",
  diffRemovedSurface: "#2b1517",
};

/** Letter tiles of projects: each project keeps one of these, picked from its name. */
export const tileTones: ReadonlyArray<{ surface: string; text: string }> = [
  { surface: "#14264a", text: "#7db0ff" },
  { surface: "#2b1d47", text: "#c3a2ff" },
  { surface: "#0f2f2b", text: "#5eead4" },
  { surface: "#3a2410", text: "#fdba74" },
  { surface: "#3a1830", text: "#f9a8d4" },
  { surface: "#1c3014", text: "#a3e635" },
];

export type TextStyle = {
  fontSize: number;
  lineHeight: number;
  fontWeight?: "regular" | "medium" | "semibold" | "bold";
};

/**
 * Text styles, spread onto `Text`: `<Text {...typography.body} color={colors.text}>`.
 * Props after the spread win, so a style can take another weight (`fontWeight="semibold"`).
 */
export const typography = {
  /** Onboarding hero. */
  display: { fontSize: 44, lineHeight: 50, fontWeight: "bold" },
  /** Top-level screen titles (Chats). */
  largeTitle: { fontSize: 28, lineHeight: 34, fontWeight: "bold" },
  /** Empty states, approval titles. */
  title: { fontSize: 20, lineHeight: 26, fontWeight: "semibold" },
  /** Header titles, card titles. */
  headline: { fontSize: 18, lineHeight: 24, fontWeight: "semibold" },
  /** Messages and primary reading text. */
  body: { fontSize: 16, lineHeight: 23 },
  /** Buttons, list rows, secondary text. */
  callout: { fontSize: 15, lineHeight: 22 },
  /** Labels, details, activity rows. */
  subhead: { fontSize: 14, lineHeight: 20 },
  /** Metadata lines, hints. */
  footnote: { fontSize: 13, lineHeight: 18 },
  /** Timestamps, badges, section labels. */
  caption: { fontSize: 12, lineHeight: 16 },
  /** Code blocks. */
  code: { fontSize: 13, lineHeight: 19 },
  /** Assistant replies (markdown): body size, roomier lines. */
  prose: { fontSize: 16, lineHeight: 24 },
} satisfies Record<string, TextStyle>;

/** Markdown headings h1–h6. */
export const proseHeadings: ReadonlyArray<TextStyle> = [
  { fontSize: 24, lineHeight: 32, fontWeight: "semibold" },
  { fontSize: 21, lineHeight: 28, fontWeight: "semibold" },
  { fontSize: 18, lineHeight: 24, fontWeight: "semibold" },
  { fontSize: 17, lineHeight: 23, fontWeight: "semibold" },
  { fontSize: 16, lineHeight: 22, fontWeight: "semibold" },
  { fontSize: 16, lineHeight: 22, fontWeight: "semibold" },
];

/** Spacing scale, in points. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 40 };

/** Corner radii. `pill` rounds any height fully (buttons, chips, dots, toggles). */
export const radius = {
  hairline: 2,
  /** Chart bars. */
  bar: 3,
  sm: 10,
  md: 14,
  /** Cards and message bubbles. */
  lg: 18,
  pill: 999,
};

/** Control and icon sizes, in points. */
export const size = {
  /** Smallest comfortable touch target. */
  hitTarget: 44,
  /** Round icon buttons (header actions, send/stop). */
  iconButton: 40,
  /** Buttons inside cards (approve, decline, options). */
  control: 46,
  /** Primary screen buttons. */
  button: 52,
  /** Text fields. */
  field: 50,
  /** A multi-line text field grows between these. */
  fieldText: { min: 96, max: 240 },
  /** One-line command bar (the plain terminal). */
  composer: 54,
  /** The message composer's text grows between these. */
  composerInput: { min: 44, max: 160 },
  /** Controls under the composer's text (model, effort, mode). */
  chip: 34,
  /** A long list inside a bottom sheet scrolls within this height, less while the keyboard is up. */
  sheetList: { full: 340, typing: 150 },
  icon: { xs: 14, sm: 16, md: 20, lg: 22 },
  statusDot: 7,
  /** The icon tile that leads a list row. */
  tile: 42,
  /** The Argos mark on welcome and empty screens. */
  mark: { hero: 92, empty: 60 },
  /** A bar chart's height, and the thickness of a "how much is left" bar. */
  chart: { height: 120, meter: 8 },
  toggle: { width: 44, height: 26, knob: 20 },
};

/**
 * Motion, mirroring the desktop's `packages/ui/src/lib/motion.ts` (this app can't import it).
 * Durations in seconds. New content fades in and rises a few points; history renders still.
 */
export const motion = {
  /** A control dimming under the finger. */
  press: 0.08,
  fast: 0.18,
  base: 0.24,
  slow: 0.32,
  /** How far arriving content rises into place, in points. */
  risePx: 6,
  /** Half a breath of a waiting placeholder ("Thinking…", loading rows). */
  pulse: 0.75,
};
