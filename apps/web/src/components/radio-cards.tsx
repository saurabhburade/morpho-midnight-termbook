import { type ReactNode, useId } from "react";
import { cn } from "@/lib/utils";

export function RadioCards<Value extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: readonly { value: Value; label: string; detail?: ReactNode }[];
  value: Value;
  disabled?: boolean;
  onChange: (value: Value) => void;
}) {
  const name = useId();
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend
        data-slot="field-label"
        className="text-label font-normal text-muted-foreground"
      >
        {label}
      </legend>
      <div
        className="grid grid-cols-2 gap-2"
        role="radiogroup"
        aria-label={label}
      >
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "min-w-0 cursor-pointer rounded-lg border border-border px-2.5 py-2",
              value === option.value && "bg-muted/50",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-label font-normal">{option.label}</span>
              <input
                type="radio"
                className="size-3.5 shrink-0"
                name={name}
                aria-label={option.label}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
              />
            </div>
            {option.detail && (
              <div className="mt-0.5 break-words text-body font-semibold tabular-nums">
                {option.detail}
              </div>
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
