import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { AnimationCurve, View } from "nitro-ui-renderer";
import type { ViewProps, ViewRef } from "nitro-ui-renderer";
import { motion } from "./theme";

const LOW = 0.5;

/** Breathes its children (fades them down and back) while `active`: something is on its way. */
export function Pulse({
  active = true,
  layout,
  children,
}: {
  active?: boolean;
  layout?: ViewProps["layout"];
  children: ReactNode;
}) {
  const ref = useRef<ViewRef>(null);
  useEffect(() => {
    if (!active) {
      return;
    }
    const fade = (opacity: number, seconds: number) => {
      const view = ref.current;
      view
        ?.animate(seconds, AnimationCurve.EaseInOut, () => {
          view.opacity = opacity;
        })
        .startAnimation();
    };
    let low = true;
    fade(LOW, motion.pulse);
    const timer = setInterval(() => {
      low = !low;
      fade(low ? LOW : 1, motion.pulse);
    }, motion.pulse * 1000);
    return () => {
      clearInterval(timer);
      fade(1, motion.fast);
    };
  }, [active]);
  return (
    <View ref={ref} layout={layout}>
      {children}
    </View>
  );
}
