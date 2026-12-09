import type { Transition } from "motion/react";

/* ─────────────────────────────────────────────────────────
 * MOTION TOKENS — one vocabulary for every animated surface
 *
 * Chat motion follows three rules:
 *   1. Things arrive, they never pop: opacity + a few px of
 *      rise + a whisper of blur, on transform/opacity/filter
 *      only (compositor-friendly).
 *   2. What sits below growing content (the status line) stays
 *      in normal flow, pinned under it; the view follows with a
 *      smooth scroll glide rather than per-line jumps.
 *   3. Text that changes in place crossfades or rolls; the
 *      row keeps its identity.
 *
 * Mobile (NitroUI, outside the bun workspace) can't import
 * this module; mirror these values there when it adopts them.
 * ───────────────────────────────────────────────────────── */

/** Fast out, long gentle settle (the curve the old Presence primitive used). */
export const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const DURATION = {
  /** Label crossfades, digit rolls, small fades. */
  fast: 0.18,
  /** Default enter for new blocks and rows. */
  base: 0.24,
  /** Expanding containers, larger reveals. */
  slow: 0.32,
} as const;

/** Vertical travel for arriving content, in px. */
export const ENTER_RISE_PX = 6;

/** Hidden state for arriving content. */
export const ENTER_FROM = { opacity: 0, y: ENTER_RISE_PX, filter: "blur(3px)" } as const;
/** Settled state for arriving content. */
export const ENTER_TO = { opacity: 1, y: 0, filter: "blur(0px)" } as const;

export const ENTER_TRANSITION: Transition = { duration: DURATION.base, ease: EASE_OUT };
export const FAST_TRANSITION: Transition = { duration: DURATION.fast, ease: EASE_OUT };
export const SLOW_TRANSITION: Transition = { duration: DURATION.slow, ease: EASE_OUT };
