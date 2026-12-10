import type { ReactNode } from "react";
import * as m from "motion/react-m";
import { ENTER_FROM, ENTER_TO, ENTER_TRANSITION } from "#/lib/motion";

/* ─────────────────────────────────────────────────────────
 * ARRIVE — fade up into place on mount, once
 *
 * `animate` is read at mount only: content that streams in
 * while a turn is live arrives with motion; the same content
 * rendered from history (thread switch, reload, paging older
 * messages) appears instantly. The blur is dropped once the
 * animation settles so no `filter` lingers on the subtree.
 * ───────────────────────────────────────────────────────── */

const SETTLED = { ...ENTER_TO, transitionEnd: { filter: "none" } };

export function Arrive({
  animate,
  className,
  children,
}: {
  animate: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <m.div className={className} initial={animate ? ENTER_FROM : false} animate={SETTLED} transition={ENTER_TRANSITION}>
      {children}
    </m.div>
  );
}
