import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FAST_TRANSITION } from "#/lib/motion";

/* ─────────────────────────────────────────────────────────
 * ROLLING NUMBER — odometer-style count
 *
 * Each digit place rolls on its own: going up, the new digit
 * rises from below while the old one leaves through the top
 * (reversed when counting down). Unchanged places stay still,
 * so 19 → 20 rolls both digits but 21 → 22 rolls only one.
 * ───────────────────────────────────────────────────────── */

const variants = {
  enter: (direction: number) => ({ y: `${direction * 70}%`, opacity: 0, filter: "blur(2px)" }),
  center: { y: "0%", opacity: 1, filter: "blur(0px)" },
  exit: (direction: number) => ({ y: `${direction * -70}%`, opacity: 0, filter: "blur(2px)" }),
};

export function RollingNumber({ value, className }: { value: number; className?: string }) {
  // Derived during render (not in an effect) so the first frame of a change
  // already knows its direction.
  const [tracked, setTracked] = useState({ value, direction: 1 });
  if (tracked.value !== value) {
    setTracked({ value, direction: value >= tracked.value ? 1 : -1 });
  }
  const { direction } = tracked;
  const digits = String(value).split("");

  return (
    <span className={`inline-flex tabular-nums ${className ?? ""}`}>
      <span className="sr-only">{value}</span>
      {digits.map((digit, index) => {
        // Key by place value (ones, tens…) so a place keeps its identity when
        // the number gains a digit.
        const place = digits.length - 1 - index;
        return (
          <span key={place} aria-hidden="true" className="relative inline-flex overflow-hidden">
            <AnimatePresence mode="popLayout" initial={false} custom={direction}>
              <motion.span
                key={digit}
                custom={direction}
                variants={variants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={FAST_TRANSITION}
                className="inline-block"
              >
                {digit}
              </motion.span>
            </AnimatePresence>
          </span>
        );
      })}
    </span>
  );
}

/**
 * "1 file" ⇄ "2 files": the noun's plural tail grows in or out instead of
 * snapping. Falls back to a crossfade for irregular plurals.
 */
export function CountNoun({ value, one, many }: { value: number; one: string; many: string }) {
  const plural = value !== 1;
  if (many.startsWith(one)) {
    const tail = many.slice(one.length);
    return (
      <span className="inline-flex">
        {one}
        <AnimatePresence initial={false}>
          {plural && (
            <motion.span
              key="tail"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: "auto", opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={FAST_TRANSITION}
              className="inline-block overflow-hidden whitespace-pre"
            >
              {tail}
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    );
  }
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={plural ? "many" : "one"}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={FAST_TRANSITION}
        className="inline-block"
      >
        {plural ? many : one}
      </motion.span>
    </AnimatePresence>
  );
}
