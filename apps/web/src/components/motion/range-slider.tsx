// Adapted from https://beui.dev/components/motion/range-slider/stepped

import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { useEffect } from "react";
import { SPRING_GLIDE } from "@/lib/ease";
import {
  SLIDER_INSET,
  type SliderOptions,
  useSlider,
} from "@/lib/hooks/use-slider";
import { cn } from "@/lib/utils";

const SPRING_BOUNCY = {
  type: "spring",
  stiffness: 500,
  damping: 14,
  mass: 0.7,
} as const;

// Slide the rounded fill as a unit so its corners stay the same size.
const fillOffset = (percent: number) =>
  percent >= 100 ? "0%" : `calc(${percent - 100}% + ${14 - 0.16 * percent}px)`;

interface RangeSliderProps extends SliderOptions {
  id: string;
  className?: string;
  /** Space visible ticks independently of the value increment. */
  tickStep?: number;
  tone?: "default" | "subtle";
}

export function RangeSlider({
  id,
  className,
  tickStep,
  tone = "default",
  ...options
}: RangeSliderProps) {
  const reduce = useReducedMotion();
  const { percent, dragging, min, max, step, trackProps, sliderProps } =
    useSlider(options);
  const target = useMotionValue(percent);
  useEffect(() => {
    target.set(percent);
  }, [percent, target]);
  const smooth = useSpring(target, SPRING_GLIDE);
  const thumbPosition = useTransform(smooth, (p) => `${p}%`);
  const fillX = useTransform(smooth, fillOffset);

  const tickInterval = tickStep ?? step;
  const steps = Math.floor(Number(((max - min) / tickInterval).toFixed(6)));
  const ticks =
    steps > 0 && steps <= 50
      ? Array.from(
          { length: steps + 1 },
          (_, i) => ((i * tickInterval) / (max - min)) * 100,
        )
      : [];

  return (
    <div
      {...trackProps}
      className={cn(
        "relative flex h-10 w-full touch-none select-none items-center overflow-hidden rounded-lg [-webkit-touch-callout:none]",
        tone === "subtle" ? "bg-muted/50" : "bg-muted",
        options.disabled ? "opacity-50" : "cursor-grab active:cursor-grabbing",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-[2px] inset-y-0 overflow-hidden rounded-lg"
      >
        <motion.div
          className={cn(
            "absolute inset-0 rounded-lg",
            tone === "subtle" ? "bg-primary/8" : "bg-primary/15",
          )}
          style={{ x: reduce ? fillOffset(percent) : fillX }}
        />
      </div>
      <div
        className="pointer-events-none absolute inset-y-0"
        style={{ insetInline: SLIDER_INSET }}
      >
        {ticks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/25"
            style={{ left: `${tick}%` }}
          />
        ))}
        <motion.div
          {...sliderProps}
          id={id}
          animate={{ scaleY: !reduce && dragging ? 1.35 : 1 }}
          transition={reduce ? { duration: 0 } : SPRING_BOUNCY}
          className="pointer-events-auto absolute top-1/2 h-3/5 w-1 rounded-full bg-primary outline-none focus-visible:w-2"
          style={{
            left: reduce ? `${percent}%` : thumbPosition,
            x: "-50%",
            y: "-50%",
          }}
        />
      </div>
    </div>
  );
}
