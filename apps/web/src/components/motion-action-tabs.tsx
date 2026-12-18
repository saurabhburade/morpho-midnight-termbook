"use client";

import { useId } from "react";
import { motion, useReducedMotion } from "motion/react";

export function MotionActionTabs<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  label,
  className,
  panelId,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  label: string;
  className?: string;
  panelId?: string;
}) {
  const selectedIndex = options.findIndex((option) => option.value === value);
  const indicatorId = useId();
  const reducedMotion = useReducedMotion();
  return (
    <div
      className={`position-manage-actions ${className ?? ""}`}
      role="tablist"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          id={`${panelId ?? indicatorId}-tab-${option.value}`}
          aria-controls={panelId}
          aria-selected={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            if (
              disabled ||
              !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
            )
              return;
            event.preventDefault();
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? options.length - 1
                  : (selectedIndex +
                      (event.key === "ArrowRight" ? 1 : -1) +
                      options.length) %
                    options.length;
            onChange(options[next].value);
            const tabs =
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                '[role="tab"]',
              );
            tabs?.[next]?.focus();
          }}
        >
          {option.value === value ? (
            <motion.span
              className="position-manage-tab-indicator"
              layoutId={indicatorId}
              initial={false}
              transition={{
                duration: reducedMotion ? 0 : 0.2,
                ease: [0.2, 0, 0, 1],
              }}
              aria-hidden="true"
            />
          ) : null}
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}
