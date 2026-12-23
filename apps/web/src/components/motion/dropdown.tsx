import { createContext, useContext, useId, useState } from "react";
import type { ReactNode } from "react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { EASE_OUT_CSS, SPRING_LAYOUT, SPRING_SWAP } from "@/lib/ease";

export const DropdownMotionContext = createContext(false);

/** Base UI owns open state and focus; this only chooses visual timing. */
export function useDropdownMotion() {
  const [instant, setInstant] = useState(false);
  return {
    instant,
    update(event: Event) {
      setInstant(
        event.type.startsWith("key") ||
          (event.type === "click" && "detail" in event && event.detail === 0),
      );
    },
  };
}

export function useDropdownSurface() {
  const instant = useContext(DropdownMotionContext);
  const reduce = useReducedMotion();
  return {
    "data-dropdown-instant": instant || reduce || undefined,
    style: { transitionTimingFunction: EASE_OUT_CSS },
  };
}

export function DropdownMotionScope({ children }: { children: ReactNode }) {
  return <LayoutGroup id={useId()}>{children}</LayoutGroup>;
}

export function DropdownHighlight({ active }: { active: boolean }) {
  const reduce = useReducedMotion();
  if (!active) return null;
  return (
    <motion.span
      aria-hidden="true"
      layoutId="dropdown-highlight"
      initial={false}
      className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-accent"
      transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
    />
  );
}

export function DropdownCheck({
  selected,
  children,
}: {
  selected: boolean;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      aria-hidden="true"
      className="flex items-center justify-center"
      initial={false}
      animate={{
        opacity: selected ? 1 : 0,
        scale: reduce || selected ? 1 : 0.7,
      }}
      transition={reduce ? { duration: 0 } : SPRING_SWAP}
    >
      {children}
    </motion.span>
  );
}
