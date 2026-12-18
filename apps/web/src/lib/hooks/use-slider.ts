// Adapted from https://beui.dev/components/motion/range-slider/stepped

import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";

export const SLIDER_INSET = 10;

export interface SliderOptions {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  "aria-label": string;
  formatValueText?: (value: number) => string;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function snapSliderValue(
  value: number,
  min: number,
  max: number,
  step: number,
) {
  const whole = Math.floor(Number(((max - min) / step).toFixed(6)));
  const lastWhole = Number((min + whole * step).toFixed(6));
  const nearest = clamp(
    Math.round((value - min) / step) * step + min,
    min,
    lastWhole,
  );
  // Keep the end reachable when a step does not divide the range evenly.
  const snapped =
    Math.abs(value - max) <= Math.abs(value - nearest) ? max : nearest;
  return Number(snapped.toFixed(6));
}

export function useSlider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  "aria-label": ariaLabel,
  formatValueText,
}: SliderOptions) {
  const trackRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);
  const activePointer = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const upper = Math.max(min, max);
  const stride = step > 0 ? step : 1;
  const current = clamp(value, min, upper);
  const percent = upper > min ? ((current - min) / (upper - min)) * 100 : 0;

  function commit(value: number) {
    onValueChange(
      snapSliderValue(clamp(value, min, upper), min, upper, stride),
    );
  }

  function commitFromX(clientX: number) {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= SLIDER_INSET * 2) return;
    const ratio =
      (clientX - rect.left - SLIDER_INSET) / (rect.width - SLIDER_INSET * 2);
    commit(min + ratio * (upper - min));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || activePointer.current !== null)
      return;
    activePointer.current = event.pointerId;
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The browser may have already cancelled the pointer.
    }
    sliderRef.current?.focus({ preventScroll: true });
    commitFromX(event.clientX);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!disabled && activePointer.current === event.pointerId)
      commitFromX(event.clientX);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (activePointer.current !== event.pointerId) return;
    activePointer.current = null;
    setDragging(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    const values = new Map([
      ["ArrowRight", current + stride],
      ["ArrowUp", current + stride],
      ["ArrowLeft", current - stride],
      ["ArrowDown", current - stride],
      ["PageUp", current + stride * 10],
      ["PageDown", current - stride * 10],
      ["Home", min],
      ["End", upper],
    ]);
    const next = values.get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    commit(next);
  }

  return {
    percent,
    dragging,
    min,
    max: upper,
    step: stride,
    trackProps: {
      ref: trackRef,
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onLostPointerCapture: endDrag,
    },
    sliderProps: {
      ref: sliderRef,
      role: "slider" as const,
      tabIndex: disabled ? -1 : 0,
      "aria-label": ariaLabel,
      "aria-valuemin": min,
      "aria-valuemax": upper,
      "aria-valuenow": current,
      "aria-valuetext": formatValueText?.(current),
      "aria-disabled": disabled || undefined,
      onKeyDown,
    },
  };
}
