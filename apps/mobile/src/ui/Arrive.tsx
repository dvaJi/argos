import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AnimationCurve, View } from "nitro-ui-renderer";
import type { ViewRef } from "nitro-ui-renderer";
import { motion } from "./theme";

/**
 * Fades its children in and lifts them into place, once, when `animate` is true at mount.
 * Content already on screen (history, restored threads) mounts with `animate` false and
 * renders still. The start values are fixed at mount: the renderer diffs style per key, so
 * later renders (every streamed token) leave the native animation alone.
 */
export function Arrive({ animate, children }: { animate: boolean; children: ReactNode }) {
  const [initialStyle] = useState(() => (animate ? ARRIVING : SETTLED));
  const ref = useRef<ViewRef>(null);

  useEffect(() => {
    const view = ref.current;
    if (initialStyle === SETTLED || !view) {
      return;
    }
    // No stop on unmount: the native view goes with it, and stopping a UIKit animator
    // without finishing it would freeze the view half-faded.
    view
      .animate(motion.base, AnimationCurve.EaseOut, () => {
        view.opacity = 1;
        view.setTranslation(0, 0, 0);
      })
      .startAnimation();
  }, [initialStyle]);

  return (
    <View ref={ref} style={initialStyle}>
      {children}
    </View>
  );
}

const ARRIVING = { opacity: 0, translateY: motion.risePx };
const SETTLED = { opacity: 1, translateY: 0 };
