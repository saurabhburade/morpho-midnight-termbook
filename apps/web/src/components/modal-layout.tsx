"use client";

import type { ComponentProps, ReactNode } from "react";
import { X } from "lucide-react";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MotionButton } from "@/components/ui/motion-button";
import { cn } from "@/lib/utils";

/** A content-sized modal that scrolls as one surface on smaller screens. */
export function ModalContent({
  className,
  ...props
}: Omit<ComponentProps<typeof DialogContent>, "showCloseButton">) {
  return (
    <DialogContent
      {...props}
      className={cn("modal-layout", className)}
      showCloseButton={false}
    />
  );
}

export function ModalHeader({
  title,
  description,
  descriptionVisible = false,
  closeLabel = "Close dialog",
  closeDisabled = false,
}: {
  title: ReactNode;
  description: string;
  descriptionVisible?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
}) {
  return (
    <DialogHeader className="modal-header">
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription className={descriptionVisible ? undefined : "sr-only"}>
        {description}
      </DialogDescription>
      <DialogClose
        disabled={closeDisabled}
        aria-label={closeLabel}
        render={
          <MotionButton
            variant="ghost"
            size="icon-lg"
            className="modal-close"
            type="button"
          />
        }
      >
        <X aria-hidden="true" />
      </DialogClose>
    </DialogHeader>
  );
}

export function ModalBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("modal-body", className)} {...props} />;
}

export function ModalFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("modal-footer", className)} {...props} />;
}
