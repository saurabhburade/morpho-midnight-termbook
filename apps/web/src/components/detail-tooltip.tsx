import { useId, useState, type ReactNode } from "react";
import type { Hex } from "viem";
import { cn } from "@/lib/utils";
import { formatTokenAmount, short } from "../market";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function DetailTooltip({
  children,
  detail,
  underline = true,
}: {
  children: ReactNode;
  detail: ReactNode;
  underline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <Tooltip open={open} triggerId={id} onOpenChange={setOpen}>
      <TooltipTrigger
        type="button"
        id={id}
        aria-describedby={open ? `${id}-detail` : undefined}
        delay={150}
        closeOnClick={false}
        onClick={() => setOpen(true)}
        className={cn(
          "relative cursor-help rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 after:absolute after:inset-x-0 after:top-1/2 after:h-10 after:-translate-y-1/2",
          underline &&
            "underline decoration-muted-foreground/60 decoration-dotted underline-offset-4 hover:decoration-current",
        )}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent
        id={`${id}-detail`}
        role="tooltip"
        className="max-w-[min(24rem,calc(100vw-2rem))]"
      >
        {detail}
      </TooltipContent>
    </Tooltip>
  );
}

export function TokenAmount({
  exact,
  symbol,
}: {
  exact: string;
  symbol?: string;
}) {
  const formatted = formatTokenAmount(exact);
  const suffix = symbol ? ` ${symbol}` : "";
  const label = formatted + suffix;
  return formatted.replaceAll(",", "") === exact ? (
    label
  ) : (
    <DetailTooltip detail={exact + suffix} underline={false}>
      {label}
    </DetailTooltip>
  );
}

export function HexTooltip({ value }: { value: Hex }) {
  return (
    <DetailTooltip
      detail={
        <span className="break-all font-mono text-caption select-text">
          {value}
        </span>
      }
    >
      <span className="font-mono tabular-nums">{short(value)}</span>
    </DetailTooltip>
  );
}
