"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";
import { ShimmeringText } from "./shimmering-text";

export function MorphingText({
  text,
  shimmer = false,
  animateHeight = false,
}: {
  text: string;
  shimmer?: boolean;
  animateHeight?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const contentRef = useRef<HTMLSpanElement>(null);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!animateHeight || reducedMotion || !content) return;

    const measure = () => setHeight(content.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [animateHeight, reducedMotion]);

  const content = (
    <span
      className="morphing-text"
      ref={animateHeight ? contentRef : undefined}
    >
      <span className="sr-only">{text}</span>
      {reducedMotion ? (
        <span className="morphing-text-content" aria-hidden="true">
          {text}
        </span>
      ) : (
        <AnimatePresence
          initial={false}
          mode={animateHeight ? "popLayout" : "sync"}
        >
          <motion.span
            key={text}
            className="morphing-text-content"
            aria-hidden="true"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{
              opacity: 0,
              y: -4,
              transition: { duration: 0.15, ease: "easeOut" },
            }}
            transition={{ duration: 0.22, ease: "easeOut" }}
          >
            {shimmer ? (
              <ShimmeringText
                text={text}
                duration={0.65}
                className="morphing-text-shimmer leading-[inherit]"
              />
            ) : (
              text
            )}
          </motion.span>
        </AnimatePresence>
      )}
    </span>
  );
  return animateHeight ? (
    <motion.span
      className="morphing-text-resize"
      initial={false}
      animate={{ height: reducedMotion ? "auto" : (height ?? "auto") }}
      transition={{ duration: reducedMotion ? 0 : 0.25, ease: "easeOut" }}
    >
      {content}
    </motion.span>
  ) : (
    content
  );
}
