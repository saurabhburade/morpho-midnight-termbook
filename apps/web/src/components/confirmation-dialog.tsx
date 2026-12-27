"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Dialog } from "@/components/ui/dialog";
import {
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@/components/modal-layout";
import { MorphingText } from "./morphing-text";
import { cn } from "@/lib/utils";

function ConfirmationBody({
  children,
  animateHeight,
}: {
  children: ReactNode;
  animateHeight: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!animateHeight || !content) return;
    // Layout height is unaffected by the popup's opening scale animation.
    // getBoundingClientRect would capture the scaled height and clip padding.
    const measure = () => setHeight(content.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [animateHeight]);

  return (
    <motion.div
      className="modal-body"
      initial={false}
      animate={{
        height: reducedMotion || !animateHeight ? "auto" : (height ?? "auto"),
      }}
      transition={{
        duration: reducedMotion || !animateHeight ? 0 : 0.25,
        ease: "easeOut",
      }}
    >
      <div ref={contentRef} className="flow-root">
        {children}
      </div>
    </motion.div>
  );
}

function ConfirmationStatus({ children }: { children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setHeight(content.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <motion.div
      className="review-status"
      initial={{ height: 0, opacity: 0 }}
      exit={{ height: 0, opacity: 0 }}
      animate={{ opacity: 1, height: reducedMotion ? "auto" : height }}
      transition={
        reducedMotion ? { duration: 0 } : { duration: 0.25, ease: "easeOut" }
      }
    >
      <div ref={contentRef}>{children}</div>
    </motion.div>
  );
}

export function ConfirmationDialog({
  open,
  title,
  description,
  busy,
  done,
  actionDisabled,
  onConfirm,
  onClose,
  onCloseComplete,
  successAction,
  secondaryAction,
  confirmLabel = "Confirm",
  children,
  status,
  className,
  animateBodyHeight = true,
}: {
  open: boolean;
  title: string;
  description: string;
  busy: boolean;
  done: boolean;
  actionDisabled: boolean;
  onConfirm: () => void;
  onClose: () => void;
  onCloseComplete?: () => void;
  successAction?: { label: string; onClick: () => void };
  confirmLabel?: string;
  secondaryAction?: { label: string; onClick: () => void; disabled?: boolean };
  children: ReactNode;
  status?: ReactNode;
  className?: string;
  animateBodyHeight?: boolean;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) onClose();
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onCloseComplete?.();
      }}
    >
      <ModalContent className={cn("review-dialog", className)}>
        <ModalHeader
          title={<MorphingText text={title} />}
          description={description}
          closeLabel="Close review"
          closeDisabled={busy}
        />
        <ConfirmationBody animateHeight={animateBodyHeight}>
          {children}
        </ConfirmationBody>
        <AnimatePresence initial={false}>
          {status ? (
            <ConfirmationStatus key="status">{status}</ConfirmationStatus>
          ) : null}
        </AnimatePresence>
        <ModalFooter>
          <Button
            type="button"
            size="base"
            variant="outline"
            disabled={busy || (!done && secondaryAction?.disabled)}
            onClick={
              done || busy ? onClose : (secondaryAction?.onClick ?? onClose)
            }
          >
            <MorphingText
              text={
                done || busy ? "Close" : (secondaryAction?.label ?? "Cancel")
              }
            />
          </Button>
          {done ? (
            successAction ? (
              <Button type="button" size="base" onClick={successAction.onClick}>
                <MorphingText text={successAction.label} />
              </Button>
            ) : null
          ) : (
            <Button
              type="button"
              size="base"
              aria-busy={busy}
              disabled={busy || actionDisabled}
              onClick={onConfirm}
            >
              <MorphingText text={confirmLabel} />
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Dialog>
  );
}
