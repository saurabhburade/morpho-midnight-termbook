import type * as React from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "@/lib/utils";

function Input({
  className,
  type,
  inputMode,
  onChange,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      inputMode={inputMode}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-2xl border border-transparent bg-input/50 px-2.5 py-1 text-large transition-[color,box-shadow] duration-200 outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-body file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-body dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className,
      )}
      {...props}
      onChange={(event) => {
        // Numeric keyboards are only a hint: validate typing, paste, and drop.
        // Keep empty/partial decimals editable and preserve grouped amounts.
        if (
          (inputMode === "decimal" || inputMode === "numeric") &&
          !(inputMode === "numeric" ? /^\d*$/ : /^\d*(\.\d*)?$/).test(
            event.target.value.replaceAll(",", ""),
          )
        )
          return;
        onChange?.(event);
      }}
    />
  );
}

export { Input };
